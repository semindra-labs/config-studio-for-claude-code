import type { Stats } from 'node:fs';
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import * as path from 'node:path';

export interface DirEntry {
  name: string;
  kind: 'file' | 'dir';
}

export type ReadResult = { ok: true; text: string } | { ok: false; reason: 'missing' | 'network' | 'tooLarge' | 'denied' };

/**
 * The only way the core touches the disk. It has no write method on purpose: v1 must never change
 * a Claude Code file. A later version adds writing as a separate module.
 */
export interface ReadFs {
  readText(file: string): Promise<ReadResult>;
  /** Files and folders, with links resolved. Empty when the folder is missing. Sorted by name. */
  readDir(dir: string): Promise<DirEntry[]>;
  kind(target: string): Promise<'file' | 'dir' | 'missing'>;
  /** The path with links resolved, for spotting link loops. */
  realPath(target: string): Promise<string | undefined>;
  /** Whether the current user owns the path. Always true on Windows. */
  isOwned(target: string): Promise<boolean>;
}

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_LINKS = 40;

/**
 * Paths whose lookup can contact another machine. On Windows even checking whether
 * \\server\share\x exists sends the user's credentials to that server.
 */
export function isNetworkPath(value: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') {
    const v = value.replace(/\//g, '\\');
    if (!v.startsWith('\\\\')) return false;
    if (/^\\\\\?\\[a-z]:(\\|$)/i.test(v)) return false;
    return !/^\\\\wsl(\$|\.localhost)(\\|$)/i.test(v);
  }
  return /^\/+(net|Network)(\/|$)/.test(value);
}

/** Reads the real disk. Make one per scan: it remembers link lookups. */
export class NodeFs implements ReadFs {
  private readonly stats = new Map<string, Promise<Stats | undefined>>();

  async readText(file: string): Promise<ReadResult> {
    const real = await this.resolve(file);
    if (real === 'network') return { ok: false, reason: 'network' };
    if (!real) return { ok: false, reason: 'missing' };
    const info = await this.lstat(real);
    if (!info?.isFile()) return { ok: false, reason: 'missing' };
    if (info.size > MAX_BYTES) return { ok: false, reason: 'tooLarge' };
    try {
      const text = await readFile(real, 'utf8');
      // VS Code strips the byte order mark too, so positions still line up.
      return { ok: true, text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text };
    } catch (e) {
      return { ok: false, reason: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'denied' };
    }
  }

  async readDir(dir: string): Promise<DirEntry[]> {
    const real = await this.resolve(dir);
    if (!real || real === 'network') return [];
    let entries;
    try {
      entries = await readdir(real, { withFileTypes: true });
    } catch {
      return [];
    }
    const result: DirEntry[] = [];
    for (const entry of entries) {
      if (entry.isFile()) result.push({ name: entry.name, kind: 'file' });
      else if (entry.isDirectory()) result.push({ name: entry.name, kind: 'dir' });
      else if (entry.isSymbolicLink()) {
        const kind = await this.kind(path.join(real, entry.name));
        if (kind !== 'missing') result.push({ name: entry.name, kind });
      }
    }
    return result.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  async kind(target: string): Promise<'file' | 'dir' | 'missing'> {
    const real = await this.resolve(target);
    if (!real || real === 'network') return 'missing';
    const info = await this.lstat(real);
    return info?.isFile() ? 'file' : info?.isDirectory() ? 'dir' : 'missing';
  }

  async realPath(target: string): Promise<string | undefined> {
    const real = await this.resolve(target);
    return real === 'network' ? undefined : real;
  }

  async isOwned(target: string): Promise<boolean> {
    if (!process.getuid) return true;
    return (await this.lstat(target))?.uid === process.getuid();
  }

  /**
   * Follows links one step at a time, so a link to a network path is spotted before anything opens it.
   * A path that is already on the network (the user opened it there) is left alone.
   */
  private async resolve(target: string): Promise<string | 'network' | undefined> {
    let current = path.resolve(target);
    if (isNetworkPath(current)) return current;
    for (let hops = 0; hops <= MAX_LINKS; hops++) {
      const next = await this.followFirstLink(current);
      if (next === undefined) return undefined;
      if (next === current) return current;
      if (isNetworkPath(next)) return 'network';
      current = next;
    }
    return undefined;
  }

  /** The same path if it has no links, or the path after following its first link. */
  private async followFirstLink(full: string): Promise<string | undefined> {
    const root = path.parse(full).root;
    const parts = full.slice(root.length).split(path.sep).filter(Boolean);
    let prefix = root;
    for (let i = 0; i < parts.length; i++) {
      const here = path.join(prefix, parts[i]!);
      const info = await this.lstat(here);
      if (!info) return undefined;
      if (info.isSymbolicLink()) {
        try {
          const link = await readlink(here);
          if (isNetworkPath(link)) return link;
          return path.join(path.resolve(prefix, link), ...parts.slice(i + 1));
        } catch {
          return undefined;
        }
      }
      prefix = here;
    }
    return full;
  }

  private lstat(target: string): Promise<Stats | undefined> {
    let known = this.stats.get(target);
    if (!known) {
      known = lstat(target).catch(() => undefined);
      this.stats.set(target, known);
    }
    return known;
  }
}
