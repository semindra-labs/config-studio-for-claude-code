import * as path from 'node:path';
import * as vscode from 'vscode';
import { findProblems } from '../core/check/problems';
import { NodeFs } from '../core/fs';
import { containsPath, pathKey, type Platform, type Roots } from '../core/roots';
import { scan } from '../core/scan';
import type { ConfigSnapshot, Problem } from '../core/types';

const DELAY_MS = 300;
const NESTED_FILES = '**/{CLAUDE.md,CLAUDE.local.md,AGENTS.md,SKILL.md}';
// A worktree is another checkout of the same project, so its files would all show up twice.
const NESTED_EXCLUDE = '{**/node_modules/**,**/.git/**,**/.claude/worktrees/**}';
const NESTED_LIMIT = 1000;
const CLAUDE_FOLDERS = ['agents', 'skills', 'commands', 'rules'];

export interface State {
  snapshot: ConfigSnapshot;
  problems: Problem[];
  platform: Platform;
  /** False until VS Code trusts the folder: hook scripts were then not looked up. */
  pathsLookedUp: boolean;
}

type Nested = { files: string[]; limited: boolean };

/** Holds the latest scan, and scans again when a configuration file changes. Scans only once someone asks. */
export class ConfigStore implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  /** A new scan is ready. Its content may be the same as before. */
  readonly onDidChange = this.changed.event;

  private current: Promise<State> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private nested = new Map<string, Nested>();
  private watchers: vscode.Disposable[] = [];
  private watched = '';
  private repoRoots: string[] = [];
  /** Every folder that holds a file from the last scan, directly or deeper. */
  private usedFolders = new Set<string>();
  private disposed = false;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly getRoots: () => Roots) {
    this.subscriptions = [
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.schedule()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.schedule()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('configStudio')) this.schedule();
      }),
      // Managed files and folders above the workspace aren't watched, so look again on return.
      vscode.window.onDidChangeWindowState((e) => {
        if (e.focused) this.schedule();
      }),
    ];
  }

  get(): Promise<State> {
    return this.current ?? this.rescan();
  }

  /** Scans again, including the search for files in subfolders. */
  async refresh(): Promise<void> {
    this.nested.clear();
    await this.rescan().catch(() => undefined); // whoever reads the store gets the error
  }

  private schedule(): void {
    // Not restarted by each event: ~/.claude.json can change often enough to postpone a scan forever.
    if (!this.current || this.timer || this.disposed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.rescan().catch(() => undefined);
    }, DELAY_MS);
  }

  /** One at a time, so an older scan never replaces a newer one. */
  private rescan(): Promise<State> {
    const previous = this.current ?? Promise.resolve();
    const next = previous.then(
      () => this.scanNow(),
      () => this.scanNow(),
    );
    this.current = next;
    const notify = () => {
      if (this.current === next && !this.disposed) this.changed.fire();
    };
    next.then(notify, notify);
    return next;
  }

  private async scanNow(): Promise<State> {
    const roots = this.getRoots();
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
    // Watching starts before reading, so a change in between isn't missed.
    this.watch(roots, folders);
    const fs = new NodeFs();
    const snapshot = await scan(fs, roots, folders.map((f) => f.uri.fsPath), (dir) => this.findNested(dir, roots));
    this.repoRoots = snapshot.projects.flatMap((p) => (p.repoRoot ? [p.repoRoot] : []));
    this.watch(roots, folders);
    this.usedFolders = foldersOf(snapshot, roots);
    const pathsLookedUp = vscode.workspace.isTrusted;
    const problems = await findProblems(snapshot, fs, roots, { lookUpPaths: pathsLookedUp });
    return { snapshot, problems, platform: roots.platform, pathsLookedUp };
  }

  private async findNested(dir: string, roots: Roots): Promise<Nested> {
    // With the home folder open, this would search everything the user has.
    if (containsPath(dir, roots.home, roots.platform)) return { files: [], limited: false };
    const key = pathKey(dir, roots.platform);
    const known = this.nested.get(key);
    if (known) return known;
    const found = await vscode.workspace.findFiles(new vscode.RelativePattern(vscode.Uri.file(dir), NESTED_FILES), NESTED_EXCLUDE, NESTED_LIMIT);
    const result = { files: found.map((uri) => uri.fsPath), limited: found.length >= NESTED_LIMIT };
    this.nested.set(key, result);
    return result;
  }

  private watch(roots: Roots, folders: readonly vscode.WorkspaceFolder[]): void {
    if (this.disposed) return;
    const dirs = folders.map((f) => f.uri.fsPath);
    const outside = [...new Set(this.repoRoots)].filter((root) => !dirs.some((d) => containsPath(d, root, roots.platform)));
    const wanted = JSON.stringify([roots.configDir, roots.globalConfigFile, dirs, outside]);
    if (wanted === this.watched) return;
    this.watched = wanted;
    vscode.Disposable.from(...this.watchers).dispose();
    this.watchers = [];

    // Named one by one: the rest of ~/.claude holds session history, which changes all the time.
    this.addWatcher(roots.configDir, `{settings.json,CLAUDE.md,${CLAUDE_FOLDERS.join(',')}}`);
    for (const name of CLAUDE_FOLDERS) this.addWatcher(path.join(roots.configDir, name), '**');
    this.addWatcher(path.dirname(roots.globalConfigFile), path.basename(roots.globalConfigFile));
    for (const dir of dirs) {
      this.addWatcher(dir, '{.mcp.json,**/CLAUDE.md,**/CLAUDE.local.md,**/AGENTS.md}', true);
      this.addWatcher(dir, '{**/.claude,**/.claude/**}', true);
      this.watchDeletedFolders(dir, roots);
    }
    for (const root of outside) this.addWatcher(path.join(root, '.claude'), '**');
  }

  /** Deleting a folder is reported as one event for the folder, with none for the files in it. */
  private watchDeletedFolders(dir: string, roots: Roots): void {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), '**'), true, true, false);
    this.watchers.push(
      watcher,
      watcher.onDidDelete((uri) => {
        if (!this.usedFolders.has(pathKey(uri.fsPath, roots.platform))) return;
        this.nested.clear();
        this.schedule();
      }),
    );
  }

  private addWatcher(dir: string, glob: string, hasNested = false): void {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dir), glob));
    const onEvent = (uri: vscode.Uri, filesChanged: boolean) => {
      if (/[\\/]\.claude[\\/]worktrees[\\/]/.test(uri.fsPath)) return;
      if (filesChanged && hasNested) this.nested.clear();
      this.schedule();
    };
    this.watchers.push(
      watcher,
      watcher.onDidChange((uri) => onEvent(uri, false)),
      watcher.onDidCreate((uri) => onEvent(uri, true)),
      watcher.onDidDelete((uri) => onEvent(uri, true)),
    );
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    vscode.Disposable.from(...this.watchers, ...this.subscriptions, this.changed).dispose();
  }
}

function foldersOf(snapshot: ConfigSnapshot, roots: Roots): Set<string> {
  const result = new Set<string>();
  for (const file of snapshot.projects.flatMap((p) => p.files)) {
    let folder = path.dirname(file.path);
    while (!result.has(pathKey(folder, roots.platform))) {
      result.add(pathKey(folder, roots.platform));
      folder = path.dirname(folder);
    }
  }
  return result;
}
