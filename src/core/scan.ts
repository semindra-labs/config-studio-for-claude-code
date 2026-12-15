import * as path from 'node:path';
import { emptyLayer, findRepoRoot, isUserConfigParent, parentsOf, type ScanContext } from './discover/context';
import { scanAgents, scanCommands, scanSkills } from './discover/markdown';
import { scanProjectMemory, scanSharedMemory } from './discover/memory';
import { scanNested } from './discover/nested';
import { addLocalMcpServers, readTrust, scanGlobalConfig, scanManagedSettings, scanProjectSettings, scanSettingsFile } from './discover/settings';
import type { ReadFs } from './fs';
import type { Roots } from './roots';
import type { ConfigLayer, ConfigSnapshot, ItemKind, ProjectLayer, Scope } from './types';

/** CLAUDE.md, CLAUDE.local.md, AGENTS.md and SKILL.md files below a project folder. Others are skipped. */
export type FindNested = (dir: string) => Promise<{ files: readonly string[]; limited: boolean }>;

/**
 * Finds all configuration. Each project folder is treated as the start folder of its own session.
 * Files in subfolders are listed only when `findNested` is given.
 */
export async function scan(fs: ReadFs, roots: Roots, projectDirs: readonly string[], findNested?: FindNested): Promise<ConfigSnapshot> {
  const ctx: ScanContext = { fs, roots };
  const shared = emptyLayer();
  await scanManagedSettings(ctx, shared);
  await scanSettingsFile(ctx, shared, path.join(roots.configDir, 'settings.json'), 'user');
  const global = await scanGlobalConfig(ctx, shared);
  await scanClaudeFolder(ctx, shared, path.join(roots.managedDir, '.claude'), 'managed');
  await scanClaudeFolder(ctx, shared, roots.configDir, 'user');
  await scanSharedMemory(ctx, shared);

  const projects: ProjectLayer[] = [];
  for (const dir of projectDirs) {
    const layer: ProjectLayer = { dir, ...emptyLayer() };
    const repoRoot = await findRepoRoot(ctx, dir);
    if (repoRoot) layer.repoRoot = repoRoot;
    await scanProjectSettings(ctx, layer, dir, repoRoot);
    if (global) {
      addLocalMcpServers(ctx, layer, global, repoRoot ? [dir, repoRoot] : [dir]);
      const trusted = await readTrust(ctx, global, dir, repoRoot);
      if (trusted !== undefined) layer.trusted = trusted;
    }
    // Closest folder first: when two agents share a name, the closest one wins.
    for (const folder of repoRoot ? parentsOf(dir, roots, repoRoot) : [dir]) {
      if (!isUserConfigParent(folder, roots)) await scanClaudeFolder(ctx, layer, path.join(folder, '.claude'), 'project');
    }
    await scanProjectMemory(ctx, layer, dir);
    if (findNested) {
      const nested = await findNested(dir);
      await scanNested(ctx, layer, shared, nested.files);
      if (nested.limited) layer.nestedLimited = true;
    }
    projects.push(layer);
  }
  return { shared, projects };
}

async function scanClaudeFolder(ctx: ScanContext, layer: ConfigLayer, claudeDir: string, scope: Scope): Promise<void> {
  await scanAgents(ctx, layer, path.join(claudeDir, 'agents'), scope);
  await scanSkills(ctx, layer, path.join(claudeDir, 'skills'), scope);
  await scanCommands(ctx, layer, path.join(claudeDir, 'commands'), scope);
}

export const KIND_LABELS: Record<ItemKind, string> = {
  setting: 'Settings',
  permission: 'Permission rules',
  hook: 'Hooks',
  mcpServer: 'MCP servers',
  agent: 'Agents',
  skill: 'Skills',
  command: 'Commands',
  memory: 'CLAUDE.md and rules',
  plugin: 'Plugins',
};

/** Counts, paths and our own error text only, so it is safe to print. */
export function summarise(snapshot: ConfigSnapshot): string {
  const sections: { title: string; layer: ConfigLayer }[] = [
    { title: 'User and managed', layer: snapshot.shared },
    ...snapshot.projects.map((p) => ({ title: `Project: ${p.dir}`, layer: p })),
  ];
  const lines: string[] = [];
  for (const { title, layer } of sections) {
    lines.push(title);
    for (const [kind, label] of Object.entries(KIND_LABELS)) {
      const items = layer.items.filter((i) => i.kind === kind);
      const ignored = items.filter((i) => i.status === 'ignored').length;
      lines.push(`  ${label.padEnd(20)} ${items.length}${ignored ? ` (${ignored} not loaded by Claude Code)` : ''}`);
    }
    const bad = layer.files.filter((f) => f.state !== 'ok');
    lines.push(`  ${'Files found'.padEnd(20)} ${layer.files.length}${bad.length ? ` (${bad.length} with errors)` : ''}`);
    for (const file of bad) {
      const first = file.issues[0];
      lines.push(`    ${file.path}:${(first?.range.start.line ?? 0) + 1}  ${first?.message ?? ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
