import { oneLine } from '../discover/context';
import { parseFrontmatter } from '../parse/frontmatter';
import { parseJson } from '../parse/json';
import { effectiveEntries, getNode, toValue, type ValueNode } from '../parse/node';
import { maskValue } from '../redact';
import { AGENT_FORM, SETTINGS_FORM, type Field, type FieldGroup } from '../registry/formFields';
import { SERVER_GROUP, serverPrefix, TOOLS } from '../registry/tools';
import { sessions } from '../session';
import { ignoredReason, settingNote, strictRule } from '../settingRules';
import { isEditableSettings, SCOPE_LABELS, SCOPE_ORDER } from '../tree';
import type { ConfigSnapshot, Scope } from '../types';
import { removeField, setField, type FieldValue } from './frontmatterEdit';
import { EditError, removeValue, setValue } from './jsonEdit';

/** A file that can be edited in a form. */
export interface FormTarget {
  file: string;
  kind: 'agent' | 'settings';
  scope: Scope;
}

/** What the form page gets. Every text is safe to show: values that look like secrets are never in here. */
export interface FormView {
  groups: { title: string; fields: FieldView[] }[];
  /** Other things in the file, by name only. */
  other: string[];
}

export interface FieldView extends Omit<Field, 'options'> {
  options?: { value: string; label: string; about?: string; group?: string }[];
  /** As text, and empty when it isn't set. A list has one entry on each line. */
  value: string;
  /** Why it can only be changed in the file. */
  locked?: string;
  /** What other files do with the same setting. */
  note?: string;
}

/** Names to offer in the form. */
export interface KnownNames {
  servers?: readonly string[];
  skills?: readonly string[];
}

/** From the form page: the text a field had, and the new one. */
export type FormChanges = Record<string, { from: string; to: string }>;

export type FormResult = { text: string; changed: boolean; warning?: string } | { problems: Record<string, string> };

/** The files to offer a form for: those Claude Code reads and Config Studio for Claude Code can change. */
export function formFiles(snapshot: ConfigSnapshot): Map<string, FormTarget> {
  const result = new Map<string, FormTarget>();
  for (const { files, items } of [snapshot.shared, ...snapshot.projects]) {
    const agents = new Set(items.filter((i) => i.kind === 'agent' && (i.status !== 'ignored' || i.issue)).map((i) => i.origin.file));
    for (const { path: file, kind, scope, state } of files) {
      if (state !== 'ok' || scope === 'managed') continue;
      if (kind === 'settings' && isEditableSettings(file, scope)) result.set(file, { file, kind, scope });
      if (kind === 'agent' && agents.has(file)) result.set(file, { file, kind, scope });
    }
  }
  return result;
}

export function buildForm(target: FormTarget, text: string, known: KnownNames = {}, notes: ReadonlyMap<string, string> = new Map()): FormView {
  const root = readRoot(target, text);
  const groups = groupsFor(target, root).map((g) => ({
    title: g.title,
    fields: g.fields.map((field) => {
      const view = fieldView(target, field, root, known);
      const general = target.kind === 'settings' && view.value ? settingNote(field.key.split('.')) : undefined;
      const note = [notes.get(field.key), general].filter(Boolean).join(' ');
      return note ? { ...view, note } : view;
    }),
  }));
  const keys = groups.flatMap((g) => g.fields.map((f) => f.key));
  return { groups, other: otherKeys(root, keys) };
}

/** Puts the changed fields in the text. Nothing else in the file changes. */
export function applyForm(target: FormTarget, text: string, changes: FormChanges): FormResult {
  const root = readRoot(target, text);
  const fields = groupsFor(target, root).flatMap((g) => g.fields);
  const problems: Record<string, string> = {};
  const wanted: { field: Field; value: FieldValue | undefined }[] = [];
  for (const [key, { from, to }] of Object.entries(changes)) {
    const field = fields.find((f) => f.key === key);
    if (!field) throw new EditError('This field can\'t be changed here.');
    const view = fieldView(target, field, root, {});
    if (view.locked) throw new EditError(`"${field.label}" can only be changed in the file.`);
    if (view.value !== from) throw new EditError(`"${field.label}" changed in the file in the meantime. Check its value and try again.`);
    if (to === from) continue;
    const result = parseField(target, field, to, from);
    if ('problem' in result) problems[key] = result.problem;
    else wanted.push({ field, value: result.value });
  }
  if (Object.keys(problems).length) return { problems };

  let after = text;
  for (const { field, value } of wanted) {
    const keys = field.key.split('.');
    if (target.kind === 'agent') after = (value === undefined ? removeField(after, field.key) : setField(after, field.key, value)).text;
    else if (value !== undefined) after = setValue(after, keys, value).text;
    else if (getNode(root, ...keys)) after = removeValue(after, keys).text;
  }
  const bypass = target.kind === 'settings' && wanted.some((w) => w.value === 'bypassPermissions');
  return { text: after, changed: after !== text, ...(bypass ? { warning: 'With this permission mode, Claude Code stops asking for permission.' } : {}) };
}

/** Says for each setting what another file does with it. Empty when that can differ between the open folders. */
export function settingNotes(snapshot: ConfigSnapshot, { file, scope }: FormTarget): Map<string, string> {
  const result = new Map<string, string>();
  const all = sessions(snapshot);
  const own = all.filter((s) => s.layers.some((l) => l.file === file));
  const session = own.length === 1 ? own[0] : all.length === 1 ? all[0] : undefined;
  if (!session) return result;
  for (const setting of session.settings) {
    const key = setting.path.join('.');
    const here = setting.sources.find((s) => s.file === file);
    const used = setting.sources.find((s) => s.state === 'used' && s.file !== file);
    if (here?.state === 'ignored') result.set(key, `Ignored in this file. ${here.reason ?? ''}`.trim());
    if (!used || here?.state === 'ignored') continue;
    const name = SCOPE_LABELS[used.scope];
    if (setting.items) result.set(key, `Combined with the list from ${name} settings.`);
    else if (here) result.set(key, `Not in effect. ${name} settings win: ${oneLine(used.text, 60)}`);
    else {
      const stronger = SCOPE_ORDER.indexOf(used.scope) < SCOPE_ORDER.indexOf(scope) && !strictRule(key);
      result.set(key, `Set in ${name} settings: ${oneLine(used.text, 60)}${stronger ? '. A value here would have no effect.' : ''}`);
    }
  }
  return result;
}

/** Checks what the form page sent. undefined when it isn't a set of changes. */
export function readChanges(message: unknown): FormChanges | undefined {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return undefined;
  const result: FormChanges = Object.create(null) as FormChanges;
  for (const [key, change] of Object.entries(message)) {
    const { from, to } = (change ?? {}) as { from?: unknown; to?: unknown };
    if (typeof from !== 'string' || typeof to !== 'string') return undefined;
    result[key] = { from, to };
  }
  return result;
}

/** "Read, Bash(git diff, git log)" is two entries: a comma in brackets doesn't count. */
export function splitList(text: string): string[] {
  const result = [''];
  let depth = 0;
  for (const c of text) {
    if (c === '(') depth++;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (c === ',' && !depth) result.push('');
    else result[result.length - 1] += c;
  }
  return result.map((t) => t.trim()).filter(Boolean);
}

function readRoot({ kind }: FormTarget, text: string): ValueNode | undefined {
  if (kind === 'settings') {
    if (!text.trim()) return undefined;
    const doc = parseJson(text);
    if (!doc.valid || doc.root?.kind !== 'object') throw new EditError('This file is not valid JSON. Fix that first.');
    if (doc.issues.length) throw new EditError('A key appears twice in this file. Fix that first.');
    return doc.root;
  }
  const doc = parseFrontmatter(text);
  if (!doc.present) throw new EditError('This file has no block between --- lines at the top.');
  if (!doc.valid) throw new EditError('The block at the top of this file is not valid YAML. Fix that first.');
  return doc.root;
}

/** Leaves out settings and values that have no effect in this file, unless they are in it already. */
function groupsFor({ kind, scope }: FormTarget, root: ValueNode | undefined): FieldGroup[] {
  if (kind === 'agent') return AGENT_FORM;
  return SETTINGS_FORM.map(({ title, fields }) => ({
    title,
    fields: fields.flatMap((field) => {
      const keys = field.key.split('.');
      const node = getNode(root, ...keys);
      if (!node && ignoredReason(keys, scope, undefined)) return [];
      const now = node?.kind === 'scalar' ? node.value : undefined;
      return [field.options ? { ...field, options: field.options.filter((o) => o.value === now || !ignoredReason(keys, scope, o.value)) } : field];
    }),
  })).filter((g) => g.fields.length);
}

function fieldView({ kind }: FormTarget, field: Field, root: ValueNode | undefined, known: KnownNames): FieldView {
  const { options, ...rest } = field;
  const view: FieldView = { ...rest, value: '' };
  if (options) view.options = options.map((o) => ({ ...o, value: String(o.value) }));
  if (field.type === 'tools') view.options = toolOptions(known);
  if (kind === 'agent' && field.key === 'disallowedTools') view.suggestions = toolOptions(known).map((o) => o.value);
  if (kind === 'agent' && field.key === 'skills') view.suggestions = [...(known.skills ?? [])];
  const keys = field.key.split('.');
  const node = getNode(root, ...keys);
  if (!node || (node.kind === 'scalar' && node.value === null)) return view;
  const value = toValue(node);
  if (JSON.stringify(maskValue(node, keys)) !== JSON.stringify(value)) return { ...view, locked: 'This looks like it holds a secret, so it isn\'t shown. Change it in the file.' };
  const locked = { ...view, locked: 'This value is written in a way the form can\'t show. Change it in the file.' };

  switch (field.type) {
    case 'text':
    case 'long':
      if (typeof value !== 'string' || !value.trim()) return locked;
      return { ...view, value, ...(/[\r\n]/.test(value) ? { type: 'long' } : {}) };
    case 'number':
      return typeof value === 'number' ? { ...view, value: String(value) } : locked;
    case 'choice': {
      if (typeof value === 'object') return locked;
      if (options?.some((o) => o.value === value)) return { ...view, value: String(value) };
      const text = String(value);
      if (!text || view.options?.some((o) => o.value === text)) return locked;
      return { ...view, value: text, options: [...(view.options ?? []), { value: text, label: text, about: 'Config Studio for Claude Code doesn\'t know this value.' }] };
    }
    default: {
      const list = typeof value === 'string' && kind === 'agent' ? splitList(value) : value;
      if (!Array.isArray(list) || list.some((i) => typeof i !== 'string' || !i.trim() || /[\r\n]/.test(i))) return locked;
      return { ...view, value: list.join('\n') };
    }
  }
}

function toolOptions({ servers = [] }: KnownNames): NonNullable<FieldView['options']> {
  const own = servers.flatMap((server) => {
    const prefix = serverPrefix(server);
    return prefix ? [{ value: `${prefix}__*`, label: server, about: `Every tool of this MCP server: ${prefix}__*`, group: SERVER_GROUP }] : [];
  });
  return [...TOOLS.map((t) => ({ value: t.name, label: t.name, about: t.about, group: t.group })), ...own];
}

/** Skills an agent can load from the start. Those in subfolders aren't there yet at that time. */
export function skillNames(snapshot: ConfigSnapshot): string[] {
  const skills = [snapshot.shared, ...snapshot.projects].flatMap((l) => l.items).filter((i) => i.kind === 'skill' && i.status !== 'ignored' && !i.onDemand);
  return [...new Set(skills.map((i) => oneLine(i.name)))].sort();
}

function parseField({ kind }: FormTarget, field: Field, typed: string, before: string): { value: FieldValue | undefined } | { problem: string } {
  const text = typed.replace(/\r\n?/g, '\n').trim();
  if (!text) return field.required ? { problem: 'This can\'t be empty.' } : { value: undefined };
  switch (field.type) {
    case 'text':
    case 'long': {
      if (field.noSpaces && /\s/.test(text)) return { problem: 'This can\'t contain spaces.' };
      if (field.type === 'text' && text.includes('\n') && !before.includes('\n')) return { problem: 'This must be on one line.' };
      const badName = kind === 'agent' && field.key === 'name' && (text.startsWith('-') || text.includes(':') || text.length > 256);
      return badName ? { problem: 'A name can\'t start with "-", contain ":" or be longer than 256 characters.' } : { value: text };
    }
    case 'number': {
      const number = Number(text);
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(number)) return { problem: 'Enter a whole number.' };
      return number < (field.min ?? 0) ? { problem: `Enter ${field.min} or more.` } : { value: number };
    }
    case 'choice': {
      const option = field.options?.find((o) => String(o.value) === text);
      return option ? { value: option.value } : { problem: 'Choose one of the values.' };
    }
    default: {
      const lines = text.split('\n').flatMap((line) => (kind === 'agent' ? splitList(line) : line.trim() || []));
      return lines.length ? { value: [...new Set(lines)] } : { value: undefined };
    }
  }
}

function otherKeys(root: ValueNode | undefined, fields: readonly string[], above = ''): string[] {
  return effectiveEntries(root).flatMap((entry) => {
    const key = above + entry.key;
    if (fields.includes(key) || key === '$schema') return [];
    if (entry.value.kind === 'object' && fields.some((f) => f.startsWith(`${key}.`))) return otherKeys(entry.value, fields, `${key}.`);
    return [oneLine(key, 80)];
  });
}
