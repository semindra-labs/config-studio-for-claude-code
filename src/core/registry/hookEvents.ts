export interface HookEvent {
  when: string;
  /** What the matcher is compared with, and examples. Missing when the event ignores matchers. */
  matcher?: { about: string; examples: string };
}

const tool = { about: 'the tool name', examples: 'Bash, Edit|Write or mcp__github__.*' };
const agent = { about: 'the agent name', examples: 'Explore or code-reviewer' };
const compaction = { about: 'what started it', examples: 'manual or auto' };
const model = { about: 'the new model', examples: '.*opus.*' };
const server = { about: 'the MCP server name', examples: 'github' };

/** From the hooks reference. The most used ones come first. */
export const HOOK_EVENTS = new Map<string, HookEvent>(
  Object.entries({
    PreToolUse: { when: 'Before a tool runs. Can block it', matcher: tool },
    PostToolUse: { when: 'After a tool succeeds', matcher: tool },
    UserPromptSubmit: { when: 'When you send a prompt, before Claude sees it' },
    Stop: { when: 'When Claude finishes responding' },
    SessionStart: { when: 'When a session begins or resumes', matcher: { about: 'how it started', examples: 'startup, resume, clear, compact or fork' } },
    Notification: { when: 'When Claude Code sends a notification', matcher: { about: 'the type', examples: 'permission_prompt or idle_prompt' } },
    ConfigChange: { when: 'When a configuration file changes during a session', matcher: { about: 'the source', examples: 'user_settings, project_settings or skills' } },
    CwdChanged: { when: 'When the working folder changes' },
    DirectoryAdded: { when: 'When a working folder is added during a session', matcher: { about: 'how it was added', examples: 'slash_command' } },
    Elicitation: { when: 'When an MCP server asks you for input', matcher: server },
    ElicitationResult: { when: 'When you have answered an MCP server', matcher: server },
    FileChanged: { when: 'When a watched file changes on disk', matcher: { about: 'the file names to watch', examples: 'package.json|tsconfig.json' } },
    InstructionsLoaded: { when: 'When CLAUDE.md or a rule is loaded', matcher: { about: 'the reason', examples: 'session_start or include' } },
    Interrupt: { when: 'When an interrupt ends the turn', matcher: { about: 'what interrupted it', examples: 'user, session or system' } },
    MessageDisplay: { when: 'While text from Claude is shown' },
    PermissionDenied: { when: 'When auto mode denies a tool call', matcher: tool },
    PermissionRequest: { when: 'When a tool call needs a permission decision', matcher: tool },
    PostCompact: { when: 'After the context is compacted', matcher: compaction },
    PostModelSwitch: { when: 'After the model changes', matcher: model },
    PostToolBatch: { when: 'After a group of parallel tool calls' },
    PostToolUseFailure: { when: 'After a tool fails', matcher: tool },
    PreCompact: { when: 'Before the context is compacted', matcher: compaction },
    PreModelSwitch: { when: 'Before the model changes. Can block it', matcher: model },
    PreSkillShellCommand: { when: 'Before a shell command inside a skill runs. Can block it', matcher: { about: 'the tool that runs it', examples: 'Bash or PowerShell' } },
    SessionEnd: { when: 'When a session ends', matcher: { about: 'the reason', examples: 'clear, resume, logout or other' } },
    Setup: { when: 'With --init or --maintenance, for one-time preparation', matcher: { about: 'the option', examples: 'init or maintenance' } },
    StopFailure: { when: 'When an API error ends the turn', matcher: { about: 'the error', examples: 'rate_limit or server_error' } },
    SubagentStart: { when: 'When a subagent starts', matcher: agent },
    SubagentStop: { when: 'When a subagent finishes', matcher: agent },
    TaskCompleted: { when: 'When a task is marked as completed' },
    TaskCreated: { when: 'When a task is created' },
    TeammateIdle: { when: 'When a teammate in an agent team is about to go idle' },
    UserPromptExpansion: { when: 'When a command you typed expands into a prompt', matcher: { about: 'the command name', examples: 'deploy' } },
    WorktreeCreate: { when: 'When a worktree is created. Replaces what git does' },
    WorktreeRemove: { when: 'When such a worktree is removed' },
  } satisfies Record<string, HookEvent>),
);

/** Why a matcher would not work as written. */
export function matcherProblem(event: string, matcher: string): string | undefined {
  // These are file names to watch, not a pattern.
  if (event === 'FileChanged' || /^[\w\-, |]*$/.test(matcher)) {
    const whole = HOOK_EVENTS.get(event)?.matcher === tool && matcher.split(/[|,]/).find((name) => /^mcp__(?:(?!__).)+$/.test(name.trim()));
    return whole ? `"${whole.trim()}" matches no tool. Write ${whole.trim()}__.* for every tool of this server.` : undefined;
  }
  if (matcher === '*') return undefined;
  try {
    new RegExp(matcher);
    return undefined;
  } catch {
    return 'This is not a valid regular expression.';
  }
}
