import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import { NodeFs } from '../fs';
import { newScript } from './create';
import { EditError } from './jsonEdit';

/** What Config Studio for Claude Code changes. `script`: only made when it doesn't exist yet, never changed. */
export type Editable = 'json' | 'markdown' | 'script';

export function editable(file: string): Editable | undefined {
  if (!path.isAbsolute(file)) return undefined;
  if (JSON_FILES.has(path.basename(file))) return 'json';
  if (MARKDOWN.test(file)) return 'markdown';
  return newScript(file) === undefined ? undefined : 'script';
}

export interface FileChange {
  file: string;
  /** undefined when the file doesn't exist yet. */
  before: string | undefined;
  after: string;
}

export interface Backup {
  /** The file it is a copy of. */
  file: string;
  time: string;
  text: string;
}

/** Agents, skills, commands and rules: Markdown files in the folders where Claude Code looks for them. */
const MARKDOWN = /[\\/](?:(?:agents|commands|rules)[\\/](?:.+[\\/])?[^\\/]+\.md|skills[\\/][^\\/]+[\\/]SKILL\.md)$/i;
const JSON_FILES = new Set(['settings.json', 'settings.local.json', '.mcp.json']);
const KEPT = 20;
const BOM = '\ufeff';

/**
 * The only code that changes a file. It writes the files named by `editable` and nothing else, saves a copy
 * first, and stops when the file isn't what the user saw in the preview.
 */
export class ConfigWriter {
  constructor(private readonly backupDir: string) {}

  /** The text to edit. undefined when there is no file yet. */
  async read(file: string): Promise<string | undefined> {
    this.check(file);
    const found = await new NodeFs().readText(file);
    if (found.ok) return found.text;
    if (found.reason !== 'missing') throw new EditError('This file can\'t be read, so it can\'t be changed.');
    if (await exists(file)) throw new EditError('This is a link to a file that doesn\'t exist.');
    return undefined;
  }

  /** Checks and backs up every file before changing the first one. */
  async apply(changes: readonly FileChange[]): Promise<void> {
    for (const change of changes) await this.unchanged(change);
    for (const { file, before } of changes) if (before !== undefined) await this.backUp(file, before);
    for (const [done, change] of changes.entries()) {
      try {
        await this.unchanged(change);
        await this.write(change);
      } catch (e) {
        if (!done || !(e instanceof EditError)) throw e;
        throw new EditError(`${e.message} Already changed: ${changes.slice(0, done).map((c) => c.file).join(', ')}.`);
      }
    }
  }

  /** Newest first. */
  async backups(): Promise<Backup[]> {
    const result: Backup[] = [];
    for (const name of await this.backupNames()) {
      try {
        const { file, time, text } = JSON.parse(await readFile(path.join(this.backupDir, name), 'utf8')) as Partial<Backup>;
        if (typeof file === 'string' && typeof time === 'string' && typeof text === 'string' && ['json', 'markdown'].includes(editable(file) ?? '')) result.push({ file, time, text });
      } catch {
        // A damaged copy isn't offered.
      }
    }
    return result.reverse();
  }

  private check(file: string): void {
    if (!editable(file)) throw new EditError('Config Studio for Claude Code doesn\'t change this kind of file.');
  }

  private async unchanged({ file, before }: FileChange): Promise<void> {
    if (before !== undefined && editable(file) === 'script') throw new EditError('This script already exists, so it was not changed.');
    if ((await this.read(file)) !== before) throw new EditError('The file changed in the meantime, so nothing more was written. Try again.');
  }

  private async backUp(file: string, text: string): Promise<void> {
    await mkdir(this.backupDir, { recursive: true, mode: 0o700 });
    const time = new Date().toISOString();
    const suffix = `-${hash(file)}.json`;
    const backup: Backup = { file, time, text };
    await writeNew(path.join(this.backupDir, `${time.replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}${suffix}`), JSON.stringify(backup), 0o600);
    const own = (await this.backupNames()).filter((n) => n.endsWith(suffix));
    for (const name of own.slice(0, -KEPT)) await unlink(path.join(this.backupDir, name)).catch(() => undefined);
  }

  private async backupNames(): Promise<string[]> {
    const names = await readdir(this.backupDir).catch(() => [] as string[]);
    return names.filter((n) => n.endsWith('.json')).sort();
  }

  /** Writes a new file next to it and swaps them, so a crash can't leave half a file. */
  private async write({ file, before, after }: FileChange): Promise<void> {
    let target = file;
    // A script is started directly on macOS and Linux. Other project files get the usual rights, so a team can share them.
    const kind = editable(file);
    let mode = kind === 'script' ? 0o755 : /^settings/.test(path.basename(file)) ? 0o600 : 0o644;
    let start = '';
    if (before === undefined) await mkdir(path.dirname(file), { recursive: true });
    else {
      // Through a link, such as into a dotfiles folder, the real file is replaced and the link stays.
      target = (await new NodeFs().realPath(file)) ?? file;
      mode = (await stat(target)).mode & 0o777;
      if ((await readFile(target, 'utf8')).startsWith(BOM)) start = BOM;
    }
    const temporary = `${target}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await writeNew(temporary, start + after, mode);
      await swap(temporary, target);
    } catch {
      await unlink(temporary).catch(() => undefined);
      throw new EditError('The file could not be written. It was not changed.');
    }
  }
}

/** On Windows a virus scanner or indexer can hold a file for a moment, and the rename then fails. */
async function swap(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (attempt === 6 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise((resolve) => setTimeout(resolve, attempt * 50));
    }
  }
}

async function writeNew(file: string, text: string, mode: number): Promise<void> {
  const handle = await open(file, 'wx', mode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function exists(file: string): Promise<boolean> {
  return lstat(file).then(
    () => true,
    () => false,
  );
}

function hash(file: string): string {
  return createHash('sha256').update(process.platform === 'win32' ? file.toLowerCase() : file).digest('hex').slice(0, 12);
}
