import * as path from 'node:path';
import { parseFrontmatter } from '../parse/frontmatter';
import { getNode, toValue } from '../parse/node';
import type { ConfigLayer, Scope } from '../types';
import { FILE_START, isUserConfigParent, listFiles, load, oneLine, parentsOf, type ScanContext } from './context';

/** Managed and user instructions, in the order Claude Code loads them. */
export async function scanSharedMemory(ctx: ScanContext, layer: ConfigLayer): Promise<void> {
  await addMemoryFile(ctx, layer, path.join(ctx.roots.managedDir, 'CLAUDE.md'), 'managed');
  await addMemoryFile(ctx, layer, path.join(ctx.roots.configDir, 'CLAUDE.md'), 'user');
  await addRules(ctx, layer, path.join(ctx.roots.configDir, 'rules'), 'user');
}

/** CLAUDE.md, CLAUDE.local.md, AGENTS.md and rules, from the highest parent folder down. */
export async function scanProjectMemory(ctx: ScanContext, layer: ConfigLayer, dir: string): Promise<void> {
  // Folders above the repository count too, but the filesystem root doesn't.
  const folders = parentsOf(dir, ctx.roots).filter((d) => path.dirname(d) !== d);
  for (const folder of folders.reverse()) {
    const claudeDir = path.join(folder, '.claude');
    const isProject = !isUserConfigParent(folder, ctx.roots);
    await addMemoryFile(ctx, layer, path.join(folder, 'CLAUDE.md'), 'project');
    if (isProject) await addMemoryFile(ctx, layer, path.join(claudeDir, 'CLAUDE.md'), 'project');
    await addMemoryFile(ctx, layer, path.join(folder, 'CLAUDE.local.md'), 'local');
    await addMemoryFile(ctx, layer, path.join(folder, 'AGENTS.md'), 'project');
    if (isProject) {
      await addMemoryFile(ctx, layer, path.join(claudeDir, 'AGENTS.md'), 'project');
      await addRules(ctx, layer, path.join(claudeDir, 'rules'), 'project');
    }
  }
}

export async function addMemoryFile(ctx: ScanContext, layer: ConfigLayer, file: string, scope: Scope): Promise<void> {
  if ((await ctx.fs.kind(file)) !== 'file') return;
  layer.files.push({ kind: 'memory', scope, path: file, state: 'ok', issues: [] });
  layer.items.push({ kind: 'memory', name: path.basename(file), origin: { scope, file, range: FILE_START }, status: 'unknown' });
}

async function addRules(ctx: ScanContext, layer: ConfigLayer, dir: string, scope: Scope): Promise<void> {
  for (const file of await listFiles(ctx, dir, '.md')) {
    const loaded = await load(ctx, layer, { path: file, kind: 'memory', scope }, parseFrontmatter);
    if (!loaded) continue;
    const paths = loaded.doc.valid ? getNode(loaded.doc.root, 'paths') : undefined;
    const value = paths && toValue(paths);
    const list = Array.isArray(value) ? value.map(String).join(', ') : typeof value === 'string' ? value : undefined;
    layer.items.push({
      kind: 'memory',
      name: `rules/${path.relative(dir, file).split(path.sep).join('/')}`,
      ...(list ? { detail: oneLine(`Only for ${list}`) } : {}),
      origin: { scope, file, range: FILE_START },
      status: 'unknown',
    });
  }
}
