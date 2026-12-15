import * as path from 'node:path';
import { pathKey } from '../roots';
import type { ConfigLayer, ProjectLayer } from '../types';
import { emptyLayer, isUserConfigParent, type ScanContext } from './context';
import { addSkill } from './markdown';
import { addMemoryFile } from './memory';

const MEMORY_NAMES = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md']);

/**
 * CLAUDE.md files and skills in subfolders of the start folder. Claude Code loads them once it works
 * on files there. The caller finds the candidates, so this never walks a whole project.
 */
export async function scanNested(ctx: ScanContext, layer: ProjectLayer, shared: ConfigLayer, candidates: readonly string[]): Promise<void> {
  const key = (file: string) => pathKey(file, ctx.roots.platform);
  const seen = new Set([...layer.files, ...shared.files].map((f) => key(f.path)));
  for (const file of [...candidates].sort()) {
    const folder = ownerFolder(file);
    const relative = folder && path.relative(layer.dir, folder);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    if (seen.has(key(file)) || isUserConfigParent(folder, ctx.roots)) continue;
    seen.add(key(file));

    const found = emptyLayer();
    if (path.basename(file) === 'SKILL.md') await addSkill(ctx, found, file, 'project');
    else await addMemoryFile(ctx, found, file, path.basename(file) === 'CLAUDE.local.md' ? 'local' : 'project');
    for (const item of found.items) item.onDemand = relative.split(path.sep).join('/');
    layer.files.push(...found.files);
    layer.items.push(...found.items);
  }
}

/** The folder whose work makes Claude Code load the file. undefined when it isn't such a file. */
function ownerFolder(file: string): string | undefined {
  const dir = path.dirname(file);
  if (MEMORY_NAMES.has(path.basename(file))) return path.basename(dir) === '.claude' ? path.dirname(dir) : dir;
  const skills = path.dirname(dir);
  const claude = path.dirname(skills);
  const isSkill = path.basename(file) === 'SKILL.md' && path.basename(skills) === 'skills' && path.basename(claude) === '.claude';
  return isSkill ? path.dirname(claude) : undefined;
}
