import * as path from 'node:path';
import type { ReadFs } from '../fs';
import type { EffectiveRule, Source } from '../merge';
import { getEntry } from '../parse/node';
import type { Roots } from '../roots';
import { sessions, type Session } from '../session';
import { location, SCOPE_LABELS } from '../tree';
import type { ConfigItem, ConfigSnapshot, Problem, Severity, SourceFile } from '../types';
import { findDuplicates } from './duplicates';
import { hookScript, type ScriptPath } from './hookScript';
import { covers, isException, noEffectReason, skippedReason } from './rules';

export interface CheckOptions {
  /** False in a folder VS Code doesn't trust: paths written in configuration files are then not looked up. */
  lookUpPaths: boolean;
}

/** Everything wrong with the configuration. Messages name things and places, never secret values. */
export async function findProblems(snapshot: ConfigSnapshot, fs: ReadFs, roots: Roots, options: CheckOptions): Promise<Problem[]> {
  const layers = [snapshot.shared, ...snapshot.projects];
  const found = [...layers.flatMap((l) => l.files).flatMap(fileProblems), ...layers.flatMap((l) => l.items).flatMap(itemProblems)];
  for (const session of sessions(snapshot)) {
    found.push(...ignoredSettings(session), ...ruleConflicts(session), ...waitingRules(session), ...findDuplicates(session));
  }
  if (options.lookUpPaths) found.push(...(await missingScripts(snapshot, fs, roots)));
  return unique(found);
}

/** User and managed files are checked once for each open folder, and can have the same problem in several. */
function unique(problems: Problem[]): Problem[] {
  const known = new Map<string, Problem>();
  for (const p of problems) {
    const key = JSON.stringify([p.file, p.range, p.code]);
    if (!known.has(key)) known.set(key, p);
  }
  return [...known.values()];
}

function fileProblems(file: SourceFile): Problem[] {
  return file.issues.map(({ code, message, range }) => {
    let severity: Severity = file.state === 'ok' ? 'warning' : 'error';
    let effect = '';
    if (file.kind === 'settings' && file.state === 'invalid') {
      effect = file.scope === 'managed' ? ' Claude Code doesn\'t start until this is fixed.' : ' Claude Code skips this whole file.';
    } else if (code === 'wrong-type') {
      effect = ' Claude Code drops the value, or uses the strictest one.';
    } else if (file.kind === 'agent' && file.state === 'invalid') {
      effect = ' Claude Code skips this agent.';
    } else if ((file.kind === 'skill' || file.kind === 'command') && file.state === 'invalid') {
      severity = 'warning';
      effect = ' Claude Code still loads it, but without any of these fields.';
    } else if (file.state === 'unreadable') severity = 'warning';
    return { file: file.path, range, severity, code, message: message + effect };
  });
}

function itemProblems(item: ConfigItem): Problem[] {
  const at = (code: string, severity: Severity, message: string): Problem => ({ file: item.origin.file, range: item.origin.range, code, severity, message });
  if (item.issue && item.reason) return [at(item.issue.code, item.issue.severity, item.reason)];
  if (item.status === 'ignored') return []; // the file itself is the problem
  if (item.kind === 'hook' && item.recognised === false) {
    return [at('unrecognised-event', 'info', 'Unrecognised hook event. Check the spelling. Event names are case-sensitive. It may also be newer than this version of Config Studio for Claude Code.')];
  }
  if (item.kind === 'permission' && item.behavior && item.raw) {
    const text = item.raw.reveal() as string;
    const skipped = skippedReason(text, item.behavior);
    if (skipped) return [at('rule-invalid', 'warning', `Claude Code skips this rule. ${skipped}`)];
    const noEffect = noEffectReason(text);
    if (noEffect) return [at('rule-no-effect', 'warning', `This rule never matches. ${noEffect}`)];
  }
  return [];
}

function ignoredSettings({ settings }: Session): Problem[] {
  return settings.flatMap((setting) =>
    setting.sources
      .filter((s) => s.state === 'ignored')
      .map((s) => ({
        file: s.file,
        range: s.range,
        severity: 'warning' as const,
        code: 'scope-ignored',
        message: `"${setting.path.join('.')}" has no effect in ${SCOPE_LABELS[s.scope]} settings. ${s.reason ?? ''}`.trim(),
      })),
  );
}

/** Allow rules that a deny or ask rule always beats. */
function ruleConflicts({ rules }: Session): Problem[] {
  const used = (rule: EffectiveRule) => rule.sources.filter((s) => s.state === 'used');
  const blockers = rules.filter((r) => r.behavior !== 'allow' && used(r).length);
  // An exception can make room for an allow rule, and working out where is guesswork.
  const hasException = blockers.some((r) => isException(r.raw.reveal()));
  const find = (allow: EffectiveRule, source: Source): { rule: EffectiveRule; by: Source } | undefined => {
    const text = allow.raw.reveal();
    if (hasException && /^(Read|Edit)\(/.test(text)) return undefined;
    // Deny rules come first in the list, as in Claude Code.
    for (const rule of blockers) {
      const by = used(rule).find((s) => covers({ text: rule.raw.reveal(), scope: s.scope }, { text, scope: source.scope }));
      if (by) return { rule, by };
    }
    return undefined;
  };
  return rules
    .filter((r) => r.behavior === 'allow')
    .flatMap((allow) =>
      used(allow).flatMap((source) => {
        const found = find(allow, source);
        if (!found) return [];
        const { rule, by } = found;
        const where = `${rule.behavior} rule ${rule.text} in ${SCOPE_LABELS[by.scope]} settings`;
        return [{
          file: source.file,
          range: source.range,
          severity: 'warning' as const,
          code: 'rule-conflict',
          message: rule.behavior === 'deny' ? `This allow rule never applies. The ${where} blocks it.` : `Claude Code still asks. The ${where} is checked before this allow rule.`,
          related: { file: by.file, range: by.range, message: `The ${rule.behavior} rule` },
        }];
      }),
    );
}

/** Only says what is known for this user. Whether teammates trust the folder isn't visible. */
function waitingRules({ project, layers, rules }: Session): Problem[] {
  if (project?.trusted !== false) return [];
  return layers.filter((l) => l.scope === 'project').flatMap((layer) => {
    const count = rules.filter((r) => r.behavior === 'allow' && r.sources.some((s) => s.file === layer.file && s.state === 'used')).length;
    const permissions = getEntry(layer.doc.root, 'permissions');
    const entry = getEntry(permissions?.value, 'allow');
    if (!count || !entry) return [];
    return [{
      file: layer.file,
      range: layer.doc.lines.range(entry.keyStart, entry.keyEnd),
      severity: 'info' as const,
      code: 'needs-trust',
      message: count === 1 ? 'This allow rule applies once you trust this folder in Claude Code.' : `These ${count} allow rules apply once you trust this folder in Claude Code.`,
    }];
  });
}

async function missingScripts(snapshot: ConfigSnapshot, fs: ReadFs, roots: Roots): Promise<Problem[]> {
  const result: Problem[] = [];
  const check = async (item: ConfigItem, dirs: string[]): Promise<void> => {
    if (item.kind !== 'hook' || item.status === 'ignored' || !item.raw) return;
    let missing: ScriptPath | undefined;
    let project: string | undefined;
    for (const dir of dirs.length ? dirs : [undefined]) {
      const script = hookScript(item.raw.reveal(), dir, roots.home, roots.platform);
      // A user hook can be meant for one of the open projects only.
      if (!script || (await fs.kind(script.file)) !== 'missing') return;
      if (!missing) [missing, project] = [script, dir];
    }
    if (!missing) return;
    const own = item.origin.scope === 'project' || item.origin.scope === 'local';
    const message = missing.relative
      ? `Hook script not found from the project folder: ${path.basename(missing.file)}. Claude Code looks from the session's current folder, which can change. Start the path with \${CLAUDE_PROJECT_DIR} to avoid that.`
      : `Hook script not found: ${path.basename(missing.file)}${missing.inProject && !own ? ', in the open project' : ''}.`;
    result.push({
      file: item.origin.file,
      range: item.at ?? item.origin.range,
      severity: missing.relative || (missing.inProject && !own) ? 'warning' : 'error',
      code: 'hook-script',
      message,
      script: { file: missing.file, ...(project ? { project } : {}) },
    });
  };
  const dirs = snapshot.projects.map((p) => p.dir);
  for (const item of snapshot.shared.items) await check(item, dirs);
  for (const project of snapshot.projects) for (const item of project.items) await check(item, [project.dir]);
  return result;
}

/** What to fix, worst first. Notes are left out: they need no action. */
export function needsAttention(problems: readonly Problem[]): Problem[] {
  return (['error', 'warning'] as const).flatMap((severity) => problems.filter((p) => p.severity === severity));
}

/** One line for each problem, for a tooltip. */
export function problemLine(problem: Problem): string {
  return `${problem.severity === 'info' ? 'Note' : problem.severity === 'error' ? 'Error' : 'Warning'}: ${problem.message}${problem.related ? ` (${location(problem.related.file, problem.related.range)})` : ''}`;
}
