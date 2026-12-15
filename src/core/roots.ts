import * as path from 'node:path';

export type Platform = 'win32' | 'darwin' | 'linux';

/** Every location outside the project that the core may read. Injected, so tests never see real config. */
export interface Roots {
  platform: Platform;
  home: string;
  /** `~/.claude`, or CLAUDE_CONFIG_DIR. */
  configDir: string;
  /** `~/.claude.json`. Moves into CLAUDE_CONFIG_DIR when that is set. */
  globalConfigFile: string;
  /** The system folder that holds managed-settings.json. */
  managedDir: string;
  /** Upward searches stop here (inclusive). Unset: they stop at the filesystem root. */
  walkCeiling?: string;
}

export interface RootInputs {
  platform: NodeJS.Platform;
  home: string;
  /** CLAUDE_CONFIG_DIR or the extension's own setting. Ignored unless it is an absolute path. */
  configDir?: string;
  managedDir?: string;
  walkCeiling?: string;
}

const MANAGED_DIRS: Record<Platform, string> = {
  win32: 'C:\\Program Files\\ClaudeCode',
  darwin: '/Library/Application Support/ClaudeCode',
  linux: '/etc/claude-code',
};

export function resolveRoots(input: RootInputs): Roots {
  const platform: Platform = input.platform === 'win32' || input.platform === 'darwin' ? input.platform : 'linux';
  const p = platform === 'win32' ? path.win32 : path.posix;
  const custom = input.configDir && p.isAbsolute(input.configDir) ? p.normalize(input.configDir) : undefined;
  const roots: Roots = {
    platform,
    home: input.home,
    configDir: custom ?? p.join(input.home, '.claude'),
    globalConfigFile: p.join(custom ?? input.home, '.claude.json'),
    managedDir: input.managedDir ?? MANAGED_DIRS[platform],
  };
  if (input.walkCeiling) roots.walkCeiling = input.walkCeiling;
  return roots;
}

/** Same path, allowing for slashes, trailing separators and (on Windows) case. */
export function samePath(a: string, b: string, platform: Platform): boolean {
  return pathKey(a, platform) === pathKey(b, platform);
}

/** Whether `target` is `dir` or something inside it. */
export function containsPath(dir: string, target: string, platform: Platform): boolean {
  const base = pathKey(dir, platform);
  const key = pathKey(target, platform);
  return key === base || key.startsWith(base.endsWith('/') ? base : `${base}/`);
}

export function pathKey(value: string, platform: Platform): string {
  if (platform !== 'win32') return value.length > 1 ? value.replace(/\/+$/, '') : value;
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
