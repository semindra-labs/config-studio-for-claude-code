import { oneLine } from './discover/context';
import { plural } from './ladder';
import type { Source } from './merge';
import { getEntry } from './parse/node';
import { sessions, type Session } from './session';
import { isEditableSettings, SCOPE_LABELS, SCOPE_ORDER } from './tree';
import type { ConfigSnapshot, Problem, Range, Scope } from './types';

/** A short line above a place in a file. The text is safe to show. */
export interface Lens {
  range: Range;
  title: string;
  /** The setting to explain when it is clicked. */
  key?: string;
  /** What to open when it is clicked, if it isn't about a setting. */
  open?: { file: string; range: Range };
  /** Set on a value that hides one in another file and can be removed. */
  override?: true;
}

/** What became of the values in each settings file, and of agents and skills with the same name. */
export function buildLenses(snapshot: ConfigSnapshot, problems: readonly Problem[]): Map<string, Lens[]> {
  const result = new Map<string, Lens[]>();
  const add = (file: string, lens: Lens) => result.set(file, [...(result.get(file) ?? []), lens]);

  for (const p of problems) {
    if (p.code === 'duplicate-name' && p.related) add(p.file, { range: p.range, title: p.message, open: p.related });
  }
  for (const session of sessions(snapshot)) {
    const shared = new Set(session.shared.files.map((f) => f.path));
    // With several folders open, a user value can win in one and lose in another.
    const unclear = (file: string) => snapshot.projects.length > 1 && shared.has(file);
    for (const [file, lens] of [...settingLenses(session), ...ruleLenses(session)]) if (!unclear(file)) add(file, lens);
    for (const file of session.skipped) {
      if (unclear(file.path) || file.scope === 'managed' || !file.issues[0]) continue;
      add(file.path, { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, title: 'Nothing in this file counts until its errors are fixed', open: { file: file.path, range: file.issues[0].range } });
    }
  }
  return result;
}

function settingLenses({ settings }: Session): [string, Lens][] {
  return settings.flatMap((setting) => {
    const key = setting.path.join('.');
    const used = setting.sources.filter((s) => s.state === 'used');
    return setting.sources.flatMap((source): [string, Lens][] => {
      const title = settingTitle(source, used, setting);
      const override = title !== undefined && source.state === 'used' && !setting.items && isEditableSettings(source.file, source.scope);
      return title ? [[source.file, { range: source.range, title, key, ...(override ? { override: true as const } : {}) }]] : [];
    });
  });
}

function settingTitle(source: Source, used: Source[], setting: Session['settings'][number]): string | undefined {
  const name = (s: Source) => (s.file !== source.file && s.scope === source.scope ? `another ${SCOPE_LABELS[s.scope]} file` : SCOPE_LABELS[s.scope]);
  if (source.state === 'ignored') return `Ignored in ${SCOPE_LABELS[source.scope]} settings`;
  if (setting.items) {
    const counts = new Map<string, number>();
    for (const s of setting.items.flatMap((i) => i.sources)) if (s.file !== source.file) counts.set(name(s), (counts.get(name(s)) ?? 0) + 1);
    return combined(counts, 'value');
  }
  if (source.state === 'overridden') return used[0] && `Overridden by ${name(used[0])}: ${oneLine(used[0].text, 60)}`;
  const others = setting.sources.filter((s) => s.state === 'overridden').map(name);
  return others.length ? `In effect. Overrides ${[...new Set(others)].join(', ')}` : undefined;
}

function ruleLenses({ layers, rules }: Session): [string, Lens][] {
  return layers.flatMap((layer) =>
    (['deny', 'ask', 'allow'] as const).flatMap((behavior): [string, Lens][] => {
      const entry = getEntry(getEntry(layer.doc.root, 'permissions')?.value, behavior);
      if (!entry) return [];
      const others = rules.filter((r) => r.behavior === behavior).flatMap((r) => r.sources).filter((s) => s.state === 'used' && s.file !== layer.file);
      const counts = new Map<string, number>();
      for (const scope of SCOPE_ORDER as Scope[]) {
        const count = others.filter((s) => s.scope === scope).length;
        if (count) counts.set(scope === layer.scope ? `another ${SCOPE_LABELS[scope]} file` : SCOPE_LABELS[scope], count);
      }
      const title = combined(counts, 'rule');
      return title ? [[layer.file, { range: layer.doc.lines.range(entry.keyStart, entry.keyEnd), title, key: `permissions.${behavior}` }]] : [];
    }),
  );
}

function combined(counts: Map<string, number>, noun: string): string | undefined {
  if (!counts.size) return undefined;
  return `Combined with ${[...counts].map(([where, count], n) => `${n ? count : plural(count, noun)} from ${where}`).join(' and ')}`;
}
