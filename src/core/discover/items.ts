import type { ParsedDoc } from '../parse/json';
import { effectiveEntries, getNode, getString, toValue, type Entry, type ValueNode } from '../parse/node';
import { describeValue, maskText, maskUrl, maskValue, Sensitive } from '../redact';
import { isRecognised } from '../registry/settings';
import type { ConfigItem, ConfigLayer, Scope } from '../types';
import { jsonState, oneLine, type Loaded, type LoadState } from './context';

const BEHAVIORS = ['allow', 'ask', 'deny'] as const;

export function addSetting(layer: ConfigLayer, { file, doc }: Loaded<ParsedDoc>, entry: Entry, keyPath: string[]): void {
  const name = keyPath.join('.');
  layer.items.push({
    kind: 'setting',
    name,
    detail: oneLine(describeValue(entry.value, keyPath)),
    origin: { scope: file.scope, file: file.path, range: doc.lines.range(entry.keyStart, entry.keyEnd) },
    ...jsonState(file),
    recognised: isRecognised(name) || (keyPath[0] === 'env' && keyPath.length > 1),
    span: doc.lines.range(entry.keyStart, entry.value.end),
    raw: new Sensitive(toValue(entry.value)),
  });
}

export function addPermissions(layer: ConfigLayer, loaded: Loaded<ParsedDoc>, permissions: ValueNode): void {
  const { file, doc } = loaded;
  for (const entry of effectiveEntries(permissions)) {
    const behavior = BEHAVIORS.find((b) => b === entry.key);
    if (!behavior || entry.value.kind !== 'array') {
      addSetting(layer, loaded, entry, ['permissions', entry.key]);
      continue;
    }
    for (const rule of entry.value.items) {
      if (rule.kind !== 'scalar' || typeof rule.value !== 'string') continue;
      layer.items.push({
        kind: 'permission',
        // An approved command is saved word for word, so a rule can hold a token.
        name: maskText(rule.value),
        behavior,
        origin: { scope: file.scope, file: file.path, range: doc.lines.range(rule.start, rule.end) },
        ...jsonState(file),
        raw: new Sensitive(rule.value),
      });
    }
  }
}

/** `enabledPlugins` maps "plugin@marketplace" to true, false or a more detailed value. */
export function addPlugins(layer: ConfigLayer, { file, doc }: Loaded<ParsedDoc>, plugins: ValueNode): void {
  for (const entry of effectiveEntries(plugins)) {
    const value = entry.value.kind === 'scalar' ? entry.value.value : undefined;
    layer.items.push({
      kind: 'plugin',
      name: entry.key,
      detail: value === true ? 'enabled' : value === false ? 'disabled' : oneLine(describeValue(entry.value, ['enabledPlugins', entry.key])),
      origin: { scope: file.scope, file: file.path, range: doc.lines.range(entry.keyStart, entry.keyEnd) },
      ...jsonState(file),
      raw: new Sensitive(toValue(entry.value)),
    });
  }
}

/** For settings files, and for the frontmatter of agents and skills, which has the same shape. */
export function addHooks(layer: ConfigLayer, { file, doc }: Loaded<ParsedDoc>, hooks: ValueNode, state: LoadState): void {
  const usable = state.status === 'unknown';
  const wrongShape = (node: ValueNode, message: string) => {
    if (usable) file.issues.push({ code: 'hook-shape', message, range: doc.lines.range(node.start, node.end) });
  };
  for (const event of effectiveEntries(hooks)) {
    if (event.value.kind !== 'array') {
      wrongShape(event.value, 'Each hook event needs a list. Claude Code skips this one.');
      continue;
    }
    for (const group of event.value.items) {
      const matcher = getString(group, 'matcher');
      const handlers = getNode(group, 'hooks');
      if (handlers?.kind !== 'array') {
        wrongShape(group, 'This entry has no "hooks" list, so Claude Code skips it.');
        continue;
      }
      const matcherNode = getNode(group, 'matcher');
      if (matcherNode && matcher === undefined) {
        wrongShape(matcherNode, 'A matcher must be text, such as "Edit|Write". Claude Code skips this entry.');
        continue;
      }
      for (const handler of handlers.items) {
        if (handler.kind !== 'object') continue;
        const missing = usable ? missingField(handler) : undefined;
        const command = getNode(handler, 'command');
        layer.items.push({
          kind: 'hook',
          name: matcher ? `${event.key} (${matcher})` : event.key,
          event: event.key,
          detail: describeHandler(handler),
          origin: { scope: file.scope, file: file.path, range: doc.lines.range(handler.start, handler.end) },
          ...state,
          ...(missing ? { status: 'ignored' as const, reason: missing, issue: { code: 'missing-field', severity: 'error' as const } } : {}),
          recognised: EVENTS.has(event.key),
          ...(command ? { at: doc.lines.range(command.start, command.end) } : {}),
          raw: new Sensitive(toValue(handler)),
        });
      }
    }
  }
}

const EVENTS = new Set(
  `SessionStart Setup InstructionsLoaded UserPromptSubmit UserPromptExpansion PreSkillShellCommand MessageDisplay PreToolUse PermissionRequest
  PostToolUse PostToolUseFailure PostToolBatch PermissionDenied Notification SubagentStart SubagentStop TaskCreated TaskCompleted Stop StopFailure
  Interrupt TeammateIdle ConfigChange CwdChanged DirectoryAdded FileChanged WorktreeCreate WorktreeRemove PreCompact PostCompact PreModelSwitch
  PostModelSwitch SessionEnd Elicitation ElicitationResult`.split(/\s+/),
);

const HANDLER_FIELDS = new Map([
  ['command', ['command']],
  ['http', ['url']],
  ['mcp_tool', ['server', 'tool']],
  ['prompt', ['prompt']],
  ['agent', ['prompt']],
]);

/** Why Claude Code skips this hook. The rest of the file still counts. */
function missingField(handler: ValueNode): string | undefined {
  const type = getString(handler, 'type');
  if (type === undefined) return 'This hook has no "type", such as "command", so Claude Code skips it.';
  // A type added after this version of Config Studio isn't a mistake.
  const missing = HANDLER_FIELDS.get(type)?.find((field) => !getString(handler, field));
  return missing && `This hook has no "${missing}", so Claude Code skips it.`;
}

function describeHandler(handler: ValueNode): string {
  const type = getString(handler, 'type') ?? 'unknown type';
  const command = getString(handler, 'command');
  if (command !== undefined) {
    const args = getNode(handler, 'args');
    const safe = args ? maskValue(args, []) : [];
    const extra = Array.isArray(safe) ? safe.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))) : [];
    return oneLine([maskText(command), ...extra].join(' '));
  }
  const url = getString(handler, 'url');
  if (url !== undefined) return maskUrl(url);
  const tool = getString(handler, 'tool');
  if (tool !== undefined) return `${getString(handler, 'server') ?? '?'}: ${tool}`;
  const prompt = getString(handler, 'prompt');
  return prompt === undefined ? type : oneLine(`${type}: ${maskText(prompt)}`);
}

export function addMcpServers(layer: ConfigLayer, { file, doc }: Loaded<ParsedDoc>, servers: ValueNode | undefined, scope: Scope): void {
  for (const entry of effectiveEntries(servers)) {
    const item: ConfigItem = {
      kind: 'mcpServer',
      name: entry.key,
      detail: describeServer(entry.value),
      origin: { scope, file: file.path, range: doc.lines.range(entry.keyStart, entry.keyEnd) },
      ...jsonState(file),
      span: doc.lines.range(entry.keyStart, entry.value.end),
      raw: new Sensitive(toValue(entry.value)),
    };
    const missing = item.status === 'unknown' ? missingServerField(entry.value) : undefined;
    if (missing) Object.assign(item, { status: 'ignored', reason: missing, issue: { code: 'missing-field', severity: 'error' } } satisfies LoadState);
    layer.items.push(item);
  }
}

function missingServerField(server: ValueNode): string | undefined {
  const type = getString(server, 'type');
  const url = getNode(server, 'url');
  if (type === undefined && url) return 'It has a "url" but no "type", so Claude Code skips it. Add "type": "http", "sse" or "ws".';
  if ((type ?? 'stdio') === 'stdio') return getString(server, 'command') ? undefined : 'It has no "command", which this kind of server needs.';
  return ['http', 'streamable-http', 'sse', 'ws'].includes(type!) && !url ? 'It has no "url", which this kind of server needs.' : undefined;
}

function describeServer(server: ValueNode): string {
  const url = getString(server, 'url');
  const type = getString(server, 'type') ?? (url === undefined ? 'stdio' : 'no type');
  if (url !== undefined) return `${type} ${maskUrl(url)}`;
  const args = getNode(server, 'args');
  const count = args?.kind === 'array' ? args.items.length : 0;
  // Arguments often hold tokens, so only their number is shown.
  const suffix = count ? ` (${count} argument${count === 1 ? '' : 's'} hidden)` : '';
  return oneLine(`${type} ${maskText(getString(server, 'command') ?? '')}`) + suffix;
}
