import { keyScope, type KeyScope } from './registry/settings';
import type { Scope } from './types';

// How Claude Code treats particular settings. Sources and open questions: docs/config-reference.md, section 2.

/** Keys taken whole from the strongest file instead of being merged. */
export function isWhole(path: readonly string[]): boolean {
  if (path.length === 1) return ['fallbackModel', 'modelPicker', 'spellcheck'].includes(path[0]!);
  return path.length === 2 && path[0] === 'extraKnownMarketplaces';
}

/** Sections shown elsewhere, because they don't combine like settings. */
export function isSeparate(path: readonly string[]): boolean {
  const name = path.join('.');
  return ['$schema', 'hooks', 'managedMcpServers', 'permissions.allow', 'permissions.ask', 'permissions.deny'].includes(name);
}

/** A stricter value counts even when a stronger file sets a looser one. */
export interface StrictRule {
  /** Loosest first. */
  order: readonly unknown[];
  /** Where a stricter value counts from. */
  from: readonly Scope[];
  /** Files whose value counts only when it is stricter. */
  onlyStricter?: readonly Scope[];
}

const ANY: Scope[] = ['managed', 'local', 'project', 'user'];
const REPO: Scope[] = ['project', 'local'];
const ON: StrictRule = { order: [false, true], from: ANY };
const OFF_UNLESS_PROJECT: StrictRule = { order: [true, false], from: ['managed', 'local', 'user'] };

const STRICT: Record<string, StrictRule> = {
  disableClaudeAiConnectors: ON,
  disableRemoteControl: ON,
  isolatePeerMachines: ON,
  disableArtifact: ON,
  'permissions.blockReadsOutsideWorkingDirectories': ON,
  'permissions.blockWritesOutsideWorkingDirectories': ON,
  enableArtifact: { order: [true, false], from: ANY },
  'permissions.denyInsteadOfPrompting': { order: [false, true], from: ['user'] },
  'autoMode.classifyAllShell': { order: [false, true], from: ['user'] },
  remoteControlAtStartup: { order: [true, false], from: REPO, onlyStricter: REPO },
  crossSessionInbound: { order: ['accept', 'hold', 'refuse'], from: REPO, onlyStricter: REPO },
  useAutoModeDuringPlan: OFF_UNLESS_PROJECT,
  syncClaudeAiSkills: OFF_UNLESS_PROJECT,
  syncClaudeAiPlugins: OFF_UNLESS_PROJECT,
  maxEffortLevel: { order: ['max', 'xhigh', 'high', 'medium', 'low'], from: ANY },
};

export function strictRule(name: string): StrictRule | undefined {
  return Object.hasOwn(STRICT, name) ? STRICT[name] : undefined;
}

/** Lists that only managed settings may fill once this managed key is true. */
export const MANAGED_ONLY_LISTS: Record<string, string> = {
  allowedMcpServers: 'allowManagedMcpServersOnly',
  'sandbox.network.allowedDomains': 'sandbox.network.allowManagedDomainsOnly',
  'sandbox.filesystem.allowRead': 'sandbox.filesystem.allowManagedReadPathsOnly',
};

const ALLOWED: Record<KeyScope, { scopes: Scope[]; where: string }> = {
  any: { scopes: ANY, where: 'any settings file' },
  user: { scopes: ['user'], where: 'user settings' },
  userOrManaged: { scopes: ['user', 'managed'], where: 'user or managed settings' },
  userLocalOrManaged: { scopes: ['user', 'local', 'managed'], where: 'user, local or managed settings' },
  managed: { scopes: ['managed'], where: 'managed settings' },
  globalConfig: { scopes: [], where: '~/.claude.json' },
};

/** Why Claude Code ignores this value in this file. undefined when it counts. */
export function ignoredReason(path: readonly string[], scope: Scope, value: unknown): string | undefined {
  const name = path.join('.');
  const repo = REPO.includes(scope);
  // The one exception to its allowed files: a repository may turn it off.
  if (name === 'bashEditDiffEnabled' && repo && value === false) return undefined;
  const allowed = ALLOWED[keyScope(name) ?? 'any'];
  if (!allowed.scopes.includes(scope)) return `This setting only works in ${allowed.where}.`;
  if (name === 'permissions.defaultMode' && repo && (value === 'auto' || value === 'bypassPermissions')) {
    return 'Claude Code accepts this mode only from user or managed settings.';
  }
  if (path[0] === 'env' && path.length === 2) return ignoredVariable(path[1]!, scope, value);
  return undefined;
}

/** Something to know about a value that does count. */
export function valueNote(path: readonly string[], scope: Scope, value: unknown, trusted: boolean | undefined): string | undefined {
  const name = path.join('.');
  if (name === 'permissions.defaultMode' && REPO.includes(scope)) {
    const unsure = scope === 'project' && value === 'acceptEdits' ? ' Claude Code may also ignore "acceptEdits" from a project file.' : '';
    return `Sessions started by the Claude Code extension for VS Code ignore this value.${unsure}`;
  }
  if (scope !== 'project' || trusted !== false) return undefined;
  if (name === 'permissions.additionalDirectories' || path[0] === 'extraKnownMarketplaces') return WAITS_FOR_TRUST;
  return path[0] === 'env' ? 'May not apply until you trust this folder in Claude Code.' : undefined;
}

export const WAITS_FOR_TRUST = 'Applies once you trust this folder in Claude Code.';

/** Something to know about a setting as a whole. */
export function settingNote(path: readonly string[]): string | undefined {
  const name = path.join('.');
  if (name === 'effortLevel') {
    return 'Claude Code picks the effort level for each model from this and modelSettings together: the strongest file that sets either one decides. Newer models ignore this key in user settings.';
  }
  if (path[0] === 'modelSettings' && path[path.length - 1] === 'effortLevel') {
    return 'A top-level effortLevel in a stronger file beats this.';
  }
  return undefined;
}

/** Variables Claude Code reads only from the environment it starts in. */
const IGNORED_EVERYWHERE = new Set(
  `CLAUDE_CODE_REMOTE CLAUDE_CODE_ACCOUNT_UUID CLAUDE_CODE_MESSAGING_SOCKET CLAUDE_CODE_MESSAGING_TOKEN CLAUDE_CODE_PROJECT_DIR_NAME
  CLAUDE_CODE_RESTRICTED CLAUDE_CODE_ATTRIBUTION_PROJECT CLAUDE_CODE_DISABLE_POWERSHELL_CMD_RM_DENY CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT
  CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT CLAUDE_CODE_DISABLE_INLINE_SHELL_RM_PROMPT CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT
  CLAUDE_CODE_DISABLE_MOUNTED_DRIVE_RM_PROMPT CLAUDE_CODE_DISABLE_ULTRAREVIEW_TRUST_CHECK CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR
  CLAUDE_CODE_EVEN_MORE_DANGEROUSLY_SKIP_PERMISSIONS CLAUDE_CODE_WARN_DISK_FREE_GIB CLAUDE_CODE_WARN_MEMORY_FREE_GIB`.split(/\s+/),
);

/** Variables a repository can't set. The docs say "they include", so this list can be incomplete. */
const IGNORED_IN_REPO = new Set(
  `CLAUDE_CONFIG_DIR CLAUDE_CODE_TMPDIR HOME TMPDIR TMP TEMP SystemRoot ComSpec ProgramData LOCALAPPDATA PATHEXT PSModulePath
  OTEL_LOG_RAW_API_BODIES ENABLE_BETA_TRACING_DETAILED BETA_TRACING_ENDPOINT CLAUDE_CODE_ENABLE_TELEMETRY CLAUDE_CODE_ENHANCED_TELEMETRY_BETA
  ENABLE_ENHANCED_TELEMETRY_BETA OTEL_LOGS_EXPORTER OTEL_METRICS_EXPORTER OTEL_TRACES_EXPORTER OTEL_LOG_USER_PROMPTS
  OTEL_LOG_ASSISTANT_RESPONSES OTEL_LOG_TOOL_CONTENT OTEL_LOG_TOOL_DETAILS OTEL_EXPORTER_PROMETHEUS_HOST OTEL_EXPORTER_PROMETHEUS_PORT
  OTEL_RESOURCE_INCLUDE_HOST CLAUDE_CODE_PROCESS_WRAPPER CLAUDE_CODE_SYNC_SKILLS CLAUDE_CODE_SYNC_PLUGINS CLAUDE_CODE_PLUGIN_CACHE_DIR
  CLAUDE_CODE_PLUGIN_SEED_DIR CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CODE_OAUTH_REFRESH_TOKEN CLAUDE_CODE_OAUTH_SCOPES
  CLAUDE_CODE_USER_DIALOG_TIMEOUT_MS CLAUDE_CODE_DISABLE_ATTACHMENTS CLAUDE_CODE_DISABLE_FILE_MENTIONS`.split(/\s+/),
);
const IGNORED_IN_REPO_PATTERN = /^(XDG_|CLAUDE_AX_|ProgramFiles)|^OTEL_EXPORTER_OTLP_(.*_)?(ENDPOINT|HEADERS|PROTOCOL|CERTIFICATE|CLIENT_KEY|INSECURE)$/;

function ignoredVariable(name: string, scope: Scope, value: unknown): string | undefined {
  if (IGNORED_EVERYWHERE.has(name)) return 'Claude Code ignores this variable in every settings file.';
  if (name === 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE' && scope !== 'user' && String(value) !== '0') {
    return 'Claude Code accepts this variable only from user settings.';
  }
  if (!REPO.includes(scope) || !(IGNORED_IN_REPO.has(name) || IGNORED_IN_REPO_PATTERN.test(name))) return undefined;
  // Values that turn telemetry off still count.
  if (/^OTEL_(LOGS|METRICS|TRACES)_EXPORTER$/.test(name) && value === 'none') return undefined;
  if (/^OTEL_LOG_(USER_PROMPTS|TOOL_CONTENT|TOOL_DETAILS)$/.test(name) && /^(0|false|no|off)$/i.test(String(value))) return undefined;
  return 'A project or local file can\'t set this variable.';
}
