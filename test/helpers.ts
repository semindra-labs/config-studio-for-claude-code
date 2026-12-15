import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { NodeFs, type DirEntry, type ReadFs, type ReadResult } from '../src/core/fs';
import { resolveRoots, type Platform, type Roots } from '../src/core/roots';
import type { ConfigItem, ConfigLayer, ItemKind } from '../src/core/types';

/** `npm test` runs from the repository root. */
export const REPO = process.cwd();

export function tempDir(): { dir: string; remove: () => void } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'config-studio-')));
  return { dir, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** A fresh, real copy of test/fixtures in a temp folder. */
export function fixtureDir(): { dir: string; remove: () => void } {
  const temp = tempDir();
  const { expandFixtures } = require(path.join(REPO, 'scripts', 'fixtures.js')) as { expandFixtures: (target: string) => void };
  expandFixtures(temp.dir);
  return temp;
}

/** Writes files given as { 'relative/path': content }. */
export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

export function testRoots(dir: string, platform: Platform = process.platform as Platform): Roots {
  const roots = resolveRoots({ platform: process.platform, home: path.join(dir, 'home'), managedDir: path.join(dir, 'managed'), walkCeiling: dir });
  return { ...roots, platform };
}

/** Fails the test if the core asks for anything outside the folder, so real config is never read. */
export class GuardedFs implements ReadFs {
  private readonly inner = new NodeFs();
  readonly asked = new Set<string>();

  constructor(private readonly dir: string) {}

  private check(target: string): string {
    const relative = path.relative(this.dir, path.resolve(target));
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Read outside the test folder: ${target}`);
    this.asked.add(target);
    return target;
  }

  readText(file: string): Promise<ReadResult> {
    return this.inner.readText(this.check(file));
  }
  readDir(dir: string): Promise<DirEntry[]> {
    return this.inner.readDir(this.check(dir));
  }
  kind(target: string): Promise<'file' | 'dir' | 'missing'> {
    return this.inner.kind(this.check(target));
  }
  realPath(target: string): Promise<string | undefined> {
    return this.inner.realPath(this.check(target));
  }
  isOwned(target: string): Promise<boolean> {
    return this.inner.isOwned(this.check(target));
  }
}

export function ofKind(layer: ConfigLayer, kind: ItemKind): ConfigItem[] {
  return layer.items.filter((i) => i.kind === kind);
}

export function names(items: ConfigItem[]): string[] {
  return items.map((i) => i.name);
}

export function find(layer: ConfigLayer, kind: ItemKind, name: string): ConfigItem {
  const item = layer.items.find((i) => i.kind === kind && i.name === name);
  if (!item) throw new Error(`No ${kind} called ${name}. Found: ${names(ofKind(layer, kind)).join(', ')}`);
  return item;
}
