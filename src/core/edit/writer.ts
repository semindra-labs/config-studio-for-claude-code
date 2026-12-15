import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import { NodeFs } from '../fs';
import { EditError } from './jsonEdit';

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

const EDITABLE = new Set(['settings.json', 'settings.local.json']);
const KEPT = 20;
const BOM = '\ufeff';

/**
 * The only code that changes a Claude Code file. It writes settings files and nothing else, saves a copy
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
        if (typeof file === 'string' && typeof time === 'string' && typeof text === 'string' && EDITABLE.has(path.basename(file))) result.push({ file, time, text });
      } catch {
        // A damaged copy isn't offered.
      }
    }
    return result.reverse();
  }

  private check(file: string): void {
    if (!path.isAbsolute(file) || !EDITABLE.has(path.basename(file))) throw new EditError('Config Studio only changes settings files.');
  }

  private async unchanged({ file, before }: FileChange): Promise<void> {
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
    let mode = 0o600;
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
      await rename(temporary, target);
    } catch {
      await unlink(temporary).catch(() => undefined);
      throw new EditError('The file could not be written. It was not changed.');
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
