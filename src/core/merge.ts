import { skippedReason } from './check/rules';
import type { ParsedDoc } from './parse/json';
import { effectiveEntries, getNode, toValue, type Entry, type ObjectNode, type ValueNode } from './parse/node';
import { describeValue, maskText, maskValue, Sensitive } from './redact';
import { ignoredReason, isSeparate, isWhole, MANAGED_ONLY_LISTS, settingNote, strictRule, valueNote, WAITS_FOR_TRUST, type StrictRule } from './settingRules';
import type { Range, Scope } from './types';

/** One settings file. */
export interface SettingsLayer {
  scope: Scope;
  file: string;
  doc: ParsedDoc;
}

/** One place that sets a value, and what became of it. */
export interface Source {
  scope: Scope;
  file: string;
  range: Range;
  /** Safe to show. */
  text: string;
  state: 'used' | 'overridden' | 'ignored';
  /** Why it was ignored or overridden, when that isn't just precedence. */
  reason?: string;
  /** Something to know about a value that is used. */
  note?: string;
}

export interface ListItem {
  /** Safe to show. */
  text: string;
  sources: Source[];
}

export interface EffectiveSetting {
  path: string[];
  /** Safe to show. undefined when every file that sets it is ignored. */
  text: string | undefined;
  /** Strongest first. */
  sources: Source[];
  /** Lists only: the entries that count, in Claude Code's order. */
  items?: ListItem[];
  note?: string;
  /** The final value, for checks. Never show or log it. */
  raw: Sensitive<unknown>;
}

interface Candidate {
  layer: SettingsLayer;
  entry: Entry;
  ignored?: string;
}

/** Combines settings files the way Claude Code does. `layers` is strongest first. */
export function mergeSettings(layers: readonly SettingsLayer[], trusted?: boolean): EffectiveSetting[] {
  const result: EffectiveSetting[] = [];
  const locked = (key: string) => isManagedTrue(layers, key);

  const visit = (path: string[], found: Candidate[]): void => {
    if (isSeparate(path)) return;
    const name = path.join('.');
    const candidates = found.map((c): Candidate => {
      const ignored = c.ignored ?? ignoredReason(path, c.layer.scope, scalarOf(c.entry.value));
      return ignored ? { ...c, ignored } : c;
    });
    const live = candidates.filter((c) => !c.ignored);
    const shown = live.length ? live : candidates;
    const kind = shown[0]!.entry.value.kind;
    const mergeable = !isWhole(path) && shown.every((c) => c.entry.value.kind === kind);

    if (kind === 'object' && mergeable) {
      const objects = candidates.filter((c) => c.entry.value.kind === 'object');
      const keys = new Set(objects.flatMap((c) => (c.entry.value as ObjectNode).entries.map((e) => e.key)));
      for (const key of keys) {
        visit([...path, key], objects.flatMap((c) => {
          const entry = effectiveEntries(c.entry.value).find((e) => e.key === key);
          return entry ? [{ ...c, entry }] : [];
        }));
      }
      if (keys.size) return;
    }

    if (kind === 'array' && mergeable) {
      const lock = MANAGED_ONLY_LISTS[name];
      const alone =
        lock && locked(lock)
          ? `${lock} is on, so only the managed list counts.`
          : name === 'availableModels' && live.some((c) => c.layer.scope === 'managed')
            ? 'A managed list applies alone.'
            : undefined;
      result.push(mergeList(path, alone ? candidates.map((c) => (c.layer.scope === 'managed' || c.ignored ? c : { ...c, ignored: alone })) : candidates, trusted));
      return;
    }
    result.push(pickOne(path, candidates, trusted));
  };

  for (const [key, found] of topLevel(layers)) visit([key], found);
  return result;
}

function topLevel(layers: readonly SettingsLayer[]): Map<string, Candidate[]> {
  const result = new Map<string, Candidate[]>();
  for (const layer of layers) {
    for (const entry of effectiveEntries(layer.doc.root)) {
      const list = result.get(entry.key) ?? [];
      list.push({ layer, entry });
      result.set(entry.key, list);
    }
  }
  return result;
}

function pickOne(path: string[], candidates: Candidate[], trusted: boolean | undefined): EffectiveSetting {
  const rule = strictRule(path.join('.'));
  const live = candidates.filter((c) => !c.ignored);
  const { winner, reason } = rule ? pickStrict(rule, live) : { winner: live[0], reason: undefined };
  const sources = candidates.map((c): Source => {
    const source = sourceOf(c, path, c === winner ? 'used' : 'overridden', trusted);
    if (c === winner || c.ignored) return source;
    const looser = rule?.onlyStricter?.includes(c.layer.scope) ? 'From this file, it counts only when it is stricter.' : reason;
    return looser ? { ...source, reason: looser } : source;
  });
  return finish(path, winner && describeValue(winner.entry.value, path), sources, winner && toValue(winner.entry.value));
}

function pickStrict(rule: StrictRule, live: Candidate[]): { winner: Candidate | undefined; reason?: string } {
  const level = (c: Candidate) => rule.order.indexOf(scalarOf(c.entry.value));
  const normal = live.find((c) => !rule.onlyStricter?.includes(c.layer.scope));
  let winner = normal;
  for (const c of live) {
    // Without another value to compare with, the loosest one is the same as not setting it.
    if (rule.from.includes(c.layer.scope) && level(c) > (winner ? level(winner) : 0)) winner = c;
  }
  return winner === normal ? { winner } : { winner, reason: 'A stricter value in another file applies instead.' };
}

function mergeList(path: string[], candidates: Candidate[], trusted: boolean | undefined): EffectiveSetting {
  const live = candidates.filter((c) => !c.ignored);
  const items: ListItem[] = [];
  const raw: unknown[] = [];
  const known = new Map<unknown, ListItem>();
  // Claude Code starts with the weakest file, and drops repeats of plain values only.
  for (const c of [...live].reverse()) {
    if (c.entry.value.kind !== 'array') continue;
    const safe = maskValue(c.entry.value, path) as unknown[];
    c.entry.value.items.forEach((node, n) => {
      const text = typeof safe[n] === 'string' ? (safe[n] as string) : JSON.stringify(safe[n]);
      const source: Source = { ...sourceOf(c, path, 'used', trusted), text, range: c.layer.doc.lines.range(node.start, node.end) };
      const value = toValue(node);
      const existing = node.kind === 'scalar' ? known.get(value) : undefined;
      if (existing) {
        existing.sources.unshift(source);
        return;
      }
      const item = { text, sources: [source] };
      items.push(item);
      raw.push(value);
      if (node.kind === 'scalar') known.set(value, item);
    });
  }
  const text = live.length ? (items.length ? `${items.length} value${items.length === 1 ? '' : 's'}` : 'empty list') : undefined;
  return { ...finish(path, text, candidates.map((c) => sourceOf(c, path, 'used', trusted)), raw), items };
}

function sourceOf(c: Candidate, path: string[], state: 'used' | 'overridden', trusted: boolean | undefined): Source {
  const { layer, entry } = c;
  const source: Source = {
    scope: layer.scope,
    file: layer.file,
    range: layer.doc.lines.range(entry.keyStart, entry.keyEnd),
    text: describeValue(entry.value, path),
    state: c.ignored ? 'ignored' : state,
  };
  if (c.ignored) return { ...source, reason: c.ignored };
  const note = state === 'used' ? valueNote(path, layer.scope, scalarOf(entry.value), trusted) : undefined;
  return note ? { ...source, note } : source;
}

function finish(path: string[], text: string | undefined, sources: Source[], raw: unknown): EffectiveSetting {
  const note = settingNote(path);
  return { path, text, sources, ...(note ? { note } : {}), raw: new Sensitive(raw) };
}

export type Behavior = 'deny' | 'ask' | 'allow';

export interface EffectiveRule {
  behavior: Behavior;
  /** Safe to show. */
  text: string;
  /** Strongest first. The rule counts if any of them is used. */
  sources: Source[];
  raw: Sensitive<string>;
}

/** Permission rules from all files together. Which file a rule is in doesn't matter, only deny, ask or allow. */
export function mergeRules(layers: readonly SettingsLayer[], trusted?: boolean): EffectiveRule[] {
  const managedOnly = isManagedTrue(layers, 'allowManagedPermissionRulesOnly');
  const result: EffectiveRule[] = [];
  for (const behavior of ['deny', 'ask', 'allow'] as const) {
    const known = new Map<string, EffectiveRule>();
    for (const layer of layers) {
      const list = getNode(layer.doc.root, 'permissions', behavior);
      if (list?.kind !== 'array') continue;
      for (const node of list.items) {
        if (node.kind !== 'scalar' || typeof node.value !== 'string') continue;
        const locked = managedOnly && layer.scope !== 'managed';
        const skipped = skippedReason(node.value, behavior);
        const ignored = locked || skipped !== undefined;
        const source: Source = {
          scope: layer.scope,
          file: layer.file,
          range: layer.doc.lines.range(node.start, node.end),
          text: maskText(node.value),
          state: ignored ? 'ignored' : 'used',
          ...(ignored ? { reason: skipped ?? 'allowManagedPermissionRulesOnly is on, so only managed rules count.' } : {}),
          ...(!ignored && behavior === 'allow' && layer.scope === 'project' && trusted === false ? { note: WAITS_FOR_TRUST } : {}),
        };
        const rule = known.get(node.value);
        if (rule) rule.sources.push(source);
        else {
          const added = { behavior, text: source.text, sources: [source], raw: new Sensitive(node.value) };
          known.set(node.value, added);
          result.push(added);
        }
      }
    }
  }
  return result;
}

/** The strongest managed file that sets the key decides. */
function isManagedTrue(layers: readonly SettingsLayer[], key: string): boolean {
  for (const layer of layers) {
    const node = layer.scope === 'managed' ? getNode(layer.doc.root, ...key.split('.')) : undefined;
    if (node) return scalarOf(node) === true;
  }
  return false;
}

function scalarOf(node: ValueNode): unknown {
  return node.kind === 'scalar' ? node.value : undefined;
}
