import type { ParsedDoc } from './parse/json';
import type { Sensitive } from './redact';

/** Zero-based, like VS Code. */
export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export type Scope = 'managed' | 'local' | 'project' | 'user';

export interface Origin {
  scope: Scope;
  file: string;
  range: Range;
}

export type ItemKind = 'setting' | 'permission' | 'hook' | 'mcpServer' | 'agent' | 'skill' | 'command' | 'memory' | 'plugin';

/**
 * `unknown`: found, but not compared with other scopes yet, or the docs don't settle it.
 * `ignored`: Claude Code doesn't load it, for the given reason.
 */
export type ItemStatus = 'active' | 'overridden' | 'ignored' | 'unknown';

export type Severity = 'error' | 'warning' | 'info';

/** Something wrong with the configuration. Every text is safe to show. */
export interface Problem {
  file: string;
  range: Range;
  severity: Severity;
  /** Short and stable, shown next to the message. */
  code: string;
  message: string;
  /** The other place it is about. */
  related?: { file: string; range: Range; message: string };
  /** A missing hook script, and the project it belongs to. */
  script?: { file: string; project?: string };
}

export interface ConfigItem {
  kind: ItemKind;
  /** Safe to show: secrets are already masked. */
  name: string;
  /** Safe to show: secrets are already masked. */
  detail?: string;
  /** Skills only: every name that runs it, from its folder and its frontmatter. */
  names?: string[];
  origin: Origin;
  status: ItemStatus;
  reason?: string;
  /** Set when `reason` is something to fix in this item itself. */
  issue?: { code: string; severity: Severity };
  /** Hooks only: where its command is written. */
  at?: Range;
  /** Everything written for it, when that is more than `origin.range`. */
  span?: Range;
  /** Set when it loads only once Claude works in this subfolder. Relative to the start folder. */
  onDemand?: string;
  /** Settings and hooks: whether Config Studio for Claude Code knows the key or the event. */
  recognised?: boolean;
  /** Permission rules only. */
  behavior?: 'allow' | 'ask' | 'deny';
  /** Hooks only. */
  event?: string;
  /** The real value, for merging and validation. Never show or log it. */
  raw?: Sensitive<unknown>;
}

export type FileKind =
  | 'settings'
  | 'globalConfig'
  | 'mcp'
  | 'agent'
  | 'skill'
  | 'command'
  | 'memory';

export type FileState = 'ok' | 'invalid' | 'unreadable';

/** A problem found while reading a file. The message never quotes file content. */
export interface ParseIssue {
  code: string;
  message: string;
  range: Range;
}

export interface SourceFile {
  kind: FileKind;
  scope: Scope;
  path: string;
  state: FileState;
  issues: ParseIssue[];
  /** Settings files only: the parsed file, for merging. Never show or log it. */
  content?: Sensitive<ParsedDoc>;
}

/** Everything found for one scan. User and managed items appear once; project items are per start folder. */
export interface ConfigSnapshot {
  shared: ConfigLayer;
  projects: ProjectLayer[];
}

export interface ConfigLayer {
  files: SourceFile[];
  items: ConfigItem[];
}

export interface ProjectLayer extends ConfigLayer {
  /** The folder a Claude Code session would start in. */
  dir: string;
  repoRoot?: string;
  /** Whether this folder is trusted in Claude Code, which is separate from VS Code. undefined when that can't be told. */
  trusted?: boolean;
  /** True when there were too many files in subfolders to list them all. */
  nestedLimited?: boolean;
}
