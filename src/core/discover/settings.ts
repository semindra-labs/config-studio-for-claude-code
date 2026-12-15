import * as path from 'node:path';
import { findWrongTypes } from '../check/valueTypes';
import { parseJson, type ParsedDoc } from '../parse/json';
import { effectiveEntries, getNode } from '../parse/node';
import { Sensitive } from '../redact';
import { keyScope } from '../registry/settings';
import type { ReadFs } from '../fs';
import { pathKey, samePath, type Roots } from '../roots';
import type { ConfigLayer, Scope } from '../types';
import { isUserConfigParent, jsonState, load, resolveWritten, type Loaded, type ScanContext } from './context';
import { addHooks, addMcpServers, addPermissions, addPlugins, addSetting } from './items';

export async function scanSettingsFile(ctx: ScanContext, layer: ConfigLayer, file: string, scope: Scope): Promise<void> {
  const loaded = await load(ctx, layer, { path: file, kind: 'settings', scope }, parseJson);
  if (!loaded) return;
  for (const { node, message } of findWrongTypes(loaded.doc.valid ? loaded.doc.root : undefined)) {
    loaded.file.issues.push({ code: 'wrong-type', message, range: loaded.doc.lines.range(node.start, node.end) });
    // Managed files lose only the value.
    if (scope !== 'managed') loaded.file.state = 'invalid';
  }
  loaded.file.content = new Sensitive(loaded.doc);
  for (const entry of effectiveEntries(loaded.doc.root)) {
    const { key, value } = entry;
    if (key === '$schema') continue;
    if (key === 'permissions' && value.kind === 'object') addPermissions(layer, loaded, value);
    else if (key === 'hooks' && value.kind === 'object') addHooks(layer, loaded, value, jsonState(loaded.file));
    else if (key === 'env' && value.kind === 'object') {
      for (const variable of effectiveEntries(value)) addSetting(layer, loaded, variable, ['env', variable.key]);
    } else if (key === 'enabledPlugins' && value.kind === 'object') addPlugins(layer, loaded, value);
    else if (key === 'managedMcpServers' && scope === 'managed') addMcpServers(layer, loaded, value, scope);
    else addSetting(layer, loaded, entry, [key]);
  }
}

/** `.mcp.json` and `managed-mcp.json`. */
async function scanMcpFile(ctx: ScanContext, layer: ConfigLayer, file: string, scope: Scope): Promise<void> {
  const loaded = await load(ctx, layer, { path: file, kind: 'mcp', scope }, parseJson);
  if (loaded) addMcpServers(layer, loaded, getNode(loaded.doc.root, 'mcpServers'), scope);
}

/** `~/.claude.json`. It also holds account details, so only the keys named here are ever listed. */
export async function scanGlobalConfig(ctx: ScanContext, layer: ConfigLayer): Promise<Loaded<ParsedDoc> | undefined> {
  const loaded = await load(ctx, layer, { path: ctx.roots.globalConfigFile, kind: 'globalConfig', scope: 'user' }, parseJson);
  if (!loaded) return undefined;
  addMcpServers(layer, loaded, getNode(loaded.doc.root, 'mcpServers'), 'user');
  for (const entry of effectiveEntries(loaded.doc.root)) {
    if (keyScope(entry.key) === 'globalConfig') addSetting(layer, loaded, entry, [entry.key]);
  }
  return loaded;
}

/** Servers added with `claude mcp add` for this project only. They are stored in `~/.claude.json`. */
export function addLocalMcpServers(ctx: ScanContext, layer: ConfigLayer, global: Loaded<ParsedDoc>, dirs: string[]): void {
  const wanted = new Set(dirs.map((d) => pathKey(d, ctx.roots.platform)));
  for (const project of effectiveEntries(getNode(global.doc.root, 'projects'))) {
    if (wanted.has(pathKey(project.key, ctx.roots.platform))) {
      addMcpServers(layer, global, getNode(project.value, 'mcpServers'), 'local');
    }
  }
}

/**
 * Whether the user accepted Claude Code's trust question for this folder. It is stored under the
 * repository root, or the start folder outside a repository. Trusting a parent folder doesn't count.
 */
export async function readTrust(ctx: ScanContext, global: Loaded<ParsedDoc>, dir: string, repoRoot?: string): Promise<boolean | undefined> {
  const { platform, home } = ctx.roots;
  const folder = repoRoot ? await mainCheckout(ctx, repoRoot) : dir;
  // In the home folder, trust lasts for one session and isn't saved.
  if (global.file.state !== 'ok' || samePath(folder, home, platform)) return undefined;
  const entry = effectiveEntries(getNode(global.doc.root, 'projects')).filter((p) => pathKey(p.key, platform) === pathKey(folder, platform));
  return entry.some((p) => {
    const accepted = getNode(p.value, 'hasTrustDialogAccepted');
    return accepted?.kind === 'scalar' && accepted.value === true;
  });
}

export async function scanManagedSettings(ctx: ScanContext, layer: ConfigLayer): Promise<void> {
  const dir = ctx.roots.managedDir;
  await scanSettingsFile(ctx, layer, path.join(dir, 'managed-settings.json'), 'managed');
  const dropIns = path.join(dir, 'managed-settings.d');
  for (const entry of await ctx.fs.readDir(dropIns)) {
    if (entry.kind === 'file' && entry.name.endsWith('.json') && !entry.name.startsWith('.')) {
      await scanSettingsFile(ctx, layer, path.join(dropIns, entry.name), 'managed');
    }
  }
  await scanMcpFile(ctx, layer, path.join(dir, 'managed-mcp.json'), 'managed');
}

export async function scanProjectSettings(ctx: ScanContext, layer: ConfigLayer, dir: string, repoRoot?: string): Promise<void> {
  // In the home folder, .claude/settings.json is the user file and is already listed.
  if (!isUserConfigParent(dir, ctx.roots)) {
    await scanSettingsFile(ctx, layer, path.join(dir, '.claude', 'settings.json'), 'project');
  }
  for (const folder of await localSettingsFolders(ctx, dir, repoRoot)) {
    await scanSettingsFile(ctx, layer, path.join(folder, '.claude', 'settings.local.json'), 'local');
  }
  await scanMcpFile(ctx, layer, path.join(dir, '.mcp.json'), 'project');
}

/** The settings file to write to. undefined when the folder has none of its own, as in the home folder. */
export async function settingsFileFor(fs: ReadFs, roots: Roots, scope: 'project' | 'local', dir: string, repoRoot?: string): Promise<string | undefined> {
  if (scope === 'project') return isUserConfigParent(dir, roots) ? undefined : path.join(dir, '.claude', 'settings.json');
  const [folder] = await localSettingsFolders({ fs, roots }, dir, repoRoot);
  return folder && path.join(folder, '.claude', 'settings.local.json');
}

/**
 * Where settings.local.json is read from, strongest first. On macOS and Linux that is the repository
 * root, then the start folder for files left by older versions. On Windows it is the start folder.
 */
async function localSettingsFolders(ctx: ScanContext, dir: string, repoRoot?: string): Promise<string[]> {
  const { platform, home } = ctx.roots;
  if (platform === 'win32' || !repoRoot) return [dir];
  const root = await mainCheckout(ctx, repoRoot);
  if (samePath(root, home, platform) || samePath(root, dir, platform)) return [dir];
  for (const owned of [root, path.join(root, '.git'), path.join(root, '.claude')]) {
    if ((await ctx.fs.kind(owned)) !== 'missing' && !(await ctx.fs.isOwned(owned))) return [dir];
  }
  return [root, dir];
}

/** For a git worktree, the checkout it was made from. Read from git's own files; git is never run. */
async function mainCheckout(ctx: ScanContext, repoRoot: string): Promise<string> {
  const gitFile = path.join(repoRoot, '.git');
  if ((await ctx.fs.kind(gitFile)) !== 'file') return repoRoot;
  const pointer = await ctx.fs.readText(gitFile);
  const written = pointer.ok ? /^gitdir:\s*(.+?)\s*$/m.exec(pointer.text)?.[1] : undefined;
  const gitDir = written && resolveWritten(repoRoot, written);
  if (!gitDir) return repoRoot;
  const common = await ctx.fs.readText(path.join(gitDir, 'commondir'));
  const commonDir = common.ok ? resolveWritten(gitDir, common.text.trim()) : undefined;
  return commonDir && path.basename(commonDir) === '.git' ? path.dirname(commonDir) : repoRoot;
}
