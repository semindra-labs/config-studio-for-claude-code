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
  /** Set when it loads only once Claude works in this subfolder. Relative to the start folder. */
  onDemand?: string;
  /** Settings only: whether the key is in the known-key list. */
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
