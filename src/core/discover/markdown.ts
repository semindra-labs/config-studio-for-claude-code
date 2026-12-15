import * as path from 'node:path';
import { parseFrontmatter, type Frontmatter } from '../parse/frontmatter';
import { getEntry, getNode, toValue } from '../parse/node';
import { maskText, Sensitive } from '../redact';
import type { ConfigItem, ConfigLayer, Range, Scope, Severity } from '../types';
import { FILE_START, listFiles, load, oneLine, type Loaded, type LoadState, type ScanContext } from './context';
import { addHooks } from './items';

export async function scanAgents(ctx: ScanContext, layer: ConfigLayer, dir: string, scope: Scope): Promise<void> {
  for (const file of await listFiles(ctx, dir, '.md')) {
    const loaded = await load(ctx, layer, { path: file, kind: 'agent', scope }, parseFrontmatter);
    if (!loaded) continue;
    const name = fieldText(loaded.doc, 'name');
    const state = agentState(loaded.doc, name);
    layer.items.push(markdownItem('agent', name ?? path.basename(file, path.extname(file)), loaded, state));
    addFrontmatterHooks(layer, loaded, state);
  }
}

/** Claude Code's own rules for skipping an agent file. */
function agentState(doc: Frontmatter, name: string | undefined): LoadState {
  const ignored = (reason: string, code?: string, severity: Severity = 'error'): LoadState => ({ status: 'ignored', reason, ...(code ? { issue: { code, severity } } : {}) });
  if (!doc.present) return ignored('It has no frontmatter starting on its first line, so Claude Code treats it as documentation.');
  if (!doc.valid) return ignored('Its frontmatter is not valid YAML.');
  if (!name) return ignored('It has no "name", so Claude Code treats it as documentation.', 'missing-field', 'info');
  if (name.startsWith('-') || name.includes(':') || name.length > 256) {
    return ignored('Its name is not allowed. A name can\'t start with "-", contain ":" or be longer than 256 characters.', 'invalid-name');
  }
  if (!fieldText(doc, 'description')) return ignored('It has no "description", which is required.', 'missing-field');
  return { status: 'unknown' };
}

export async function scanSkills(ctx: ScanContext, layer: ConfigLayer, dir: string, scope: Scope): Promise<void> {
  for (const entry of await ctx.fs.readDir(dir)) {
    if (entry.kind === 'dir') await addSkill(ctx, layer, path.join(dir, entry.name, 'SKILL.md'), scope);
  }
}

export async function addSkill(ctx: ScanContext, layer: ConfigLayer, file: string, scope: Scope): Promise<void> {
  const loaded = await load(ctx, layer, { path: file, kind: 'skill', scope }, parseFrontmatter);
  if (!loaded) return;
  const folder = path.basename(path.dirname(file));
  // A skill still loads when its YAML is broken, just without its fields.
  const name = loaded.doc.valid ? fieldText(loaded.doc, 'name') : undefined;
  const reserved = folder.toLowerCase() === 'synced' || /^anthropic-skills(:|$)/.test(folder);
  const state: LoadState = reserved ? { status: 'ignored', reason: 'This folder name is reserved by Claude Code.' } : { status: 'unknown' };
  const item = markdownItem('skill', name ?? folder, loaded, state);
  item.names = [...new Set(name ? [folder, name] : [folder])];
  layer.items.push(item);
  addFrontmatterHooks(layer, loaded, state);
}

export async function scanCommands(ctx: ScanContext, layer: ConfigLayer, dir: string, scope: Scope): Promise<void> {
  for (const file of await listFiles(ctx, dir, '.md')) {
    const loaded = await load(ctx, layer, { path: file, kind: 'command', scope }, parseFrontmatter);
    if (!loaded) continue;
    // frontend/component.md is /frontend:component
    const name = path.relative(dir, file).slice(0, -'.md'.length).split(path.sep).join(':');
    layer.items.push(markdownItem('command', name, loaded, { status: 'unknown' }));
    addFrontmatterHooks(layer, loaded, { status: 'unknown' });
  }
}

function markdownItem(kind: ConfigItem['kind'], name: string, { file, doc }: Loaded<Frontmatter>, state: LoadState): ConfigItem {
  const item: ConfigItem = { kind, name, origin: { scope: file.scope, file: file.path, range: nameRange(doc) }, ...state };
  const description = doc.valid ? fieldText(doc, 'description') : undefined;
  if (description) item.detail = oneLine(maskText(description));
  if (doc.root) item.raw = new Sensitive(toValue(doc.root));
  return item;
}

function addFrontmatterHooks(layer: ConfigLayer, loaded: Loaded<Frontmatter>, state: LoadState): void {
  const hooks = loaded.doc.valid ? getNode(loaded.doc.root, 'hooks') : undefined;
  if (hooks) addHooks(layer, loaded, hooks, state);
}

function nameRange(doc: Frontmatter): Range {
  const entry = getEntry(doc.root, 'name');
  return entry ? doc.lines.range(entry.keyStart, entry.keyEnd) : FILE_START;
}

/** YAML reads `name: 123` as a number, so numbers count as text here. */
function fieldText(doc: Frontmatter, field: string): string | undefined {
  const node = getNode(doc.root, field);
  if (node?.kind !== 'scalar' || node.value === null) return undefined;
  return String(node.value).trim() || undefined;
}
