import { oneLine } from './discover/context';
import type { EffectiveRule, EffectiveSetting, Source } from './merge';
import type { Session } from './session';
import { location, SCOPE_LABELS } from './tree';
import type { Range, Scope } from './types';

/** One line of the answer to "where does this value come from?". Every text is safe to show. */
export interface Step {
  label: string;
  /** What it sets, and what became of that. */
  description: string;
  detail?: string;
  icon?: string;
  open?: { file: string; range: Range };
  /** What became of the value at this level. Not set for the entries of a list. */
  part?: Part;
}

export type Part = 'used' | 'notUsed' | 'unset';

export interface Explanation {
  key: string;
  /** The final value, on one line. */
  result: string;
  /** How Claude Code combines this setting. */
  rule: string;
  /** Every level that can set it: what counts, then what doesn't, then the levels that don't set it. Strongest first in each part. */
  steps: Step[];
  /** Lists only: the entries that count. */
  entries: Step[];
}

const LEVELS: (Scope | 'commandLine')[] = ['managed', 'commandLine', 'local', 'project', 'user'];
const PARTS: Part[] = ['used', 'notUsed', 'unset'];
const STATES: Record<Source['state'], { text: string; icon: string }> = {
  used: { text: 'In effect', icon: 'check' },
  overridden: { text: 'Overridden', icon: 'circle-outline' },
  ignored: { text: 'Ignored', icon: 'circle-slash' },
};
const RULE_KEYS = ['permissions.deny', 'permissions.ask', 'permissions.allow'];

/** Everything that can be explained, in the order to offer it. */
export function explainableKeys(session: Session): { key: string; result: string }[] {
  const keys = [...session.settings.map((s) => s.path.join('.')), ...RULE_KEYS.filter((key) => rulesOf(session, key).length)];
  return keys.sort().flatMap((key) => {
    const found = explain(session, key);
    return found ? [{ key, result: found.result }] : [];
  });
}

export function explain(session: Session, key: string): Explanation | undefined {
  if (RULE_KEYS.includes(key)) return explainRules(session, key);
  const setting = session.settings.find((s) => s.path.join('.') === key);
  if (!setting) return undefined;
  const steps = byPart(LEVELS.flatMap((level) => levelSteps(session, level, setting.sources, (s) => ({ value: oneLine(s.text), list: setting.items !== undefined }))));
  return { key, result: setting.text === undefined ? 'not applied' : oneLine(setting.text), rule: ruleText(setting), steps, entries: (setting.items ?? []).map((i) => entry(i.text, i.sources)) };
}

function ruleText(setting: EffectiveSetting): string {
  if (setting.items) return 'A list. Values from all files are combined.';
  const stricter = setting.sources.some((s) => s.reason && s.state === 'overridden');
  return stricter ? 'A single value. For this setting, a stricter value can beat a stronger file.' : 'A single value. The strongest wins: Managed, then command line, Local, Project, User.';
}

function explainRules(session: Session, key: string): Explanation | undefined {
  const rules = rulesOf(session, key);
  if (!rules.length) return undefined;
  const files = new Map<string, Source & { count: number }>();
  for (const source of rules.flatMap((r) => r.sources)) {
    const known = files.get(source.file);
    if (!known) files.set(source.file, { ...source, count: 1 });
    else {
      known.count++;
      if (source.state === 'used') known.state = 'used';
    }
  }
  const count = rules.filter((r) => r.sources.some((s) => s.state === 'used')).length;
  const steps = byPart(LEVELS.flatMap((level) => levelSteps(session, level, [...files.values()], (s) => ({ value: plural((s as Source & { count: number }).count, 'rule'), list: true }))));
  return {
    key,
    result: plural(count, 'rule'),
    rule: 'Rules from all files are combined. Deny is checked first, then ask, then allow.',
    steps,
    entries: rules.map((r) => entry(r.text, r.sources)),
  };
}

function rulesOf(session: Session, key: string): EffectiveRule[] {
  return session.rules.filter((r) => `permissions.${r.behavior}` === key);
}

function byPart(steps: Step[]): Step[] {
  return PARTS.flatMap((part) => steps.filter((s) => s.part === part));
}

function levelSteps(session: Session, level: Scope | 'commandLine', sources: Source[], describe: (s: Source) => { value: string; list: boolean }): Step[] {
  if (level === 'commandLine') return [{ label: 'Command line', description: 'Not visible', detail: 'Options such as --settings belong to one running session', icon: 'question', part: 'unset' }];
  const own = sources.filter((s) => s.scope === level);
  const steps = own.map((s): Step => {
    const { value, list } = describe(s);
    const state = STATES[s.state];
    return {
      label: SCOPE_LABELS[level],
      description: `${value} · ${list && s.state === 'used' ? 'Included' : state.text}`,
      detail: [location(s.file, s.range), s.reason ?? s.note].filter(Boolean).join(' · '),
      icon: state.icon,
      open: { file: s.file, range: s.range },
      part: s.state === 'used' ? 'used' : 'notUsed',
    };
  });
  for (const file of session.skipped.filter((f) => f.scope === level)) {
    const first = file.issues[0];
    steps.push({
      label: SCOPE_LABELS[level],
      description: 'File skipped because of an error',
      detail: file.path,
      icon: 'error',
      part: 'notUsed',
      ...(first ? { open: { file: file.path, range: first.range } } : {}),
    });
  }
  return steps.length ? steps : [{ label: SCOPE_LABELS[level], description: 'Not set', icon: 'dash', part: 'unset' }];
}

function entry(text: string, sources: Source[]): Step {
  const used = sources.filter((s) => s.state === 'used');
  const [first] = used.length ? used : sources;
  const scopes = [...new Set((used.length ? used : sources).map((s) => SCOPE_LABELS[s.scope]))].join(', ');
  const note = sources.map((s) => s.reason ?? s.note).find(Boolean);
  return {
    label: oneLine(text),
    description: used.length ? scopes : `${scopes} · Ignored`,
    ...(note ? { detail: note } : {}),
    ...(first ? { open: { file: first.file, range: first.range } } : {}),
  };
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
