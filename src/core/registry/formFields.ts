// What the edit forms show. Sources: the subagent and settings references in the Claude Code docs, December 2026.

export interface Option {
  value: string | boolean;
  label: string;
  /** Shown while it is chosen. */
  about?: string;
}

export interface Field {
  /** The key in the file. Dots separate levels. */
  key: string;
  label: string;
  about: string;
  /** `tools` is a list with a box to tick for each known tool. */
  type: 'text' | 'long' | 'number' | 'choice' | 'list' | 'tools';
  options?: Option[];
  /** Offered while typing. Other values are fine too. */
  suggestions?: string[];
  /** Numbers only. All of them are whole numbers. */
  min?: number;
  required?: boolean;
  /** Text only: for names of models and the like. */
  noSpaces?: boolean;
}

export interface FieldGroup {
  title: string;
  fields: Field[];
}

const MODELS = ['sonnet', 'opus', 'haiku', 'fable'];

function choice(key: string, label: string, about: string, options: Option[]): Field {
  return { key, label, about, type: 'choice', options };
}

function onOff(key: string, label: string, about: string): Field {
  return choice(key, label, about, [
    { value: true, label: 'On' },
    { value: false, label: 'Off' },
  ]);
}

const named = (...values: string[]): Option[] => values.map((value) => ({ value, label: value }));

export const AGENT_FORM: FieldGroup[] = [
  {
    title: 'Agent',
    fields: [
      { key: 'name', label: 'Name', about: 'Hooks and settings refer to the agent by this name. The file name can be different.', type: 'text', required: true },
      { key: 'description', label: 'Description', about: 'When Claude should use this agent. Claude decides from this text.', type: 'long', required: true },
    ],
  },
  {
    title: 'Tools',
    fields: [
      { key: 'tools', label: 'Allowed tools', about: 'With none chosen, the agent can use every tool.', type: 'tools' },
      { key: 'disallowedTools', label: 'Blocked tools', about: 'One on each line. They are taken away even when they are allowed above. An entry such as Bash(git push *) blocks the whole tool.', type: 'list' },
      { key: 'skills', label: 'Skills to load at the start', about: 'One name on each line. Their full text is loaded each time the agent starts.', type: 'list' },
    ],
  },
  {
    title: 'How it runs',
    fields: [
      { key: 'model', label: 'Model', about: 'A short name or a full model ID. "inherit" uses the model of the conversation.', type: 'text', suggestions: [...MODELS, 'inherit'], noSpaces: true },
      choice('effort', 'Effort', 'How much the model thinks. Not every model has every level.', named('low', 'medium', 'high', 'xhigh', 'max')),
      choice('permissionMode', 'Permission mode', 'Counts only when the main conversation is in the default or dontAsk mode.', [
        { value: 'default', label: 'default', about: 'Asks for permission.' },
        { value: 'acceptEdits', label: 'acceptEdits', about: 'Changes files in the working folders without asking.' },
        { value: 'plan', label: 'plan', about: 'Reads and plans.' },
        { value: 'auto', label: 'auto', about: 'A classifier checks commands in place of asking you.' },
        { value: 'dontAsk', label: 'dontAsk', about: 'Refuses everything it would have to ask for.' },
        { value: 'bypassPermissions', label: 'bypassPermissions', about: 'Never asks. Works only when the main conversation is in this mode too.' },
      ]),
      { key: 'maxTurns', label: 'Most turns', about: 'The agent stops after this many turns.', type: 'number', min: 1 },
      choice('isolation', 'Isolation', 'Where the agent works.', [{ value: 'worktree', label: 'worktree', about: 'In a temporary copy of the repository.' }]),
      onOff('background', 'Keep in the background', 'On: it stays in the background even when Claude asks to wait for it.'),
    ],
  },
  {
    title: 'Memory and looks',
    fields: [
      choice('memory', 'Memory', 'Lets the agent remember things between sessions.', [
        { value: 'user', label: 'user', about: 'For you, in all your projects.' },
        { value: 'project', label: 'project', about: 'For this project, shared through git.' },
        { value: 'local', label: 'local', about: 'For you, in this project.' },
      ]),
      onOff('omitClaudeMd', 'Leave out CLAUDE.md', 'On: the agent starts without your CLAUDE.md files. Managed ones still load.'),
      choice('color', 'Color', 'In the task list and the transcript.', named('red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink')),
    ],
  },
];

export const SETTINGS_FORM: FieldGroup[] = [
  {
    title: 'Model',
    fields: [
      { key: 'model', label: 'Model', about: 'For new sessions. A short name or a full model ID.', type: 'text', suggestions: MODELS, noSpaces: true },
      choice('effortLevel', 'Effort', 'For models without a saved level of their own. Higher levels think longer and cost more.', named('low', 'medium', 'high', 'xhigh')),
      onOff('alwaysThinkingEnabled', 'Extended thinking', 'On by default. Some models always think, and then Off has no effect.'),
      onOff('showThinkingSummaries', 'Thinking summaries', 'On: Ctrl+O shows a summary of what Claude thought. Off by default.'),
      { key: 'outputStyle', label: 'Output style', about: 'The name of a built-in style or one of your own.', type: 'text', suggestions: ['Explanatory', 'Learning', 'Proactive'] },
      { key: 'language', label: 'Language', about: 'The language Claude answers in, such as japanese. Claude Code doesn\'t check the spelling.', type: 'text' },
    ],
  },
  {
    title: 'Permissions',
    fields: [
      choice('permissions.defaultMode', 'Permission mode', 'The mode a new session starts in.', [
        { value: 'default', label: 'default', about: 'Reads files in the working folders without asking, and asks for most other things.' },
        { value: 'acceptEdits', label: 'acceptEdits', about: 'Also changes files without asking.' },
        { value: 'plan', label: 'plan', about: 'Reads and plans.' },
        { value: 'auto', label: 'auto', about: 'A classifier checks actions in place of asking you.' },
        { value: 'dontAsk', label: 'dontAsk', about: 'Refuses everything it would have to ask for.' },
        { value: 'bypassPermissions', label: 'bypassPermissions', about: 'Runs everything without asking.' },
      ]),
      { key: 'permissions.additionalDirectories', label: 'More folders', about: 'Folders outside the project that Claude can use. One on each line.', type: 'list' },
      onOff('permissions.blockReadsOutsideWorkingDirectories', 'Block reading outside the working folders', 'On in any file turns it on. Shell commands aren\'t blocked the same way.'),
      onOff('permissions.blockWritesOutsideWorkingDirectories', 'Block writing outside the working folders', 'On in any file turns it on.'),
      choice('permissions.disableBypassPermissionsMode', 'bypassPermissions mode', 'Whether a session can use the mode that never asks.', [{ value: 'disable', label: 'Not allowed' }]),
    ],
  },
  {
    title: 'Sandbox',
    fields: [
      onOff('sandbox.enabled', 'Sandbox for Bash commands', 'Off by default.'),
      onOff('sandbox.failIfUnavailable', 'Stop when the sandbox can\'t start', 'Off by default: commands then run without a sandbox.'),
      onOff('sandbox.autoAllowBashIfSandboxed', 'Run sandboxed commands without asking', 'Off by default.'),
    ],
  },
  {
    title: 'Project',
    fields: [
      onOff('enableAllProjectMcpServers', 'Approve all MCP servers in .mcp.json', 'On: Claude Code starts them without asking you first.'),
      onOff('disableAllHooks', 'Turn off hooks', 'On: hooks, the status line and file suggestion commands don\'t run. Managed hooks still do.'),
      onOff('autoMemoryEnabled', 'Auto memory', 'On by default. Claude keeps notes about the project between sessions.'),
      { key: 'claudeMdExcludes', label: 'CLAUDE.md files to skip', about: 'Full paths or patterns, one on each line.', type: 'list' },
      onOff('includeGitInstructions', 'Git instructions', 'On by default. Off leaves out the built-in commit and pull request steps, and the git status.'),
      onOff('respectGitignore', 'Hide ignored files in the @ picker', 'On by default.'),
    ],
  },
  {
    title: 'Sessions',
    fields: [
      { key: 'cleanupPeriodDays', label: 'Days to keep sessions', about: 'Older transcripts are deleted without a message. 30 by default.', type: 'number', min: 1 },
      onOff('fileCheckpointingEnabled', 'Checkpoints', 'On by default. Lets /rewind bring back files that Claude changed.'),
      onOff('autoCompactEnabled', 'Compact automatically', 'On by default. Shortens a conversation that gets too long.'),
      choice('workflowSizeGuideline', 'Workflow size', 'How many agents Claude aims for in a workflow. This is advice, not a limit.', [
        { value: 'small', label: 'small', about: 'Fewer than 5 agents.' },
        { value: 'medium', label: 'medium', about: 'Fewer than 10 agents.' },
        { value: 'large', label: 'large', about: 'Fewer than 50 agents.' },
        { value: 'unrestricted', label: 'unrestricted', about: 'Claude decides.' },
      ]),
      choice('autoUpdatesChannel', 'Updates', 'Which releases Claude Code installs.', [
        { value: 'latest', label: 'latest', about: 'The newest release.' },
        { value: 'stable', label: 'stable', about: 'About a week old, without releases that had big problems.' },
      ]),
    ],
  },
  {
    title: 'Terminal',
    fields: [
      choice('editorMode', 'Key bindings', 'In the prompt.', named('normal', 'vim')),
      choice('viewMode', 'Transcript', 'What a session shows at the start.', [
        { value: 'default', label: 'default', about: 'Tool output is shortened.' },
        { value: 'verbose', label: 'verbose', about: 'All tool output.' },
        { value: 'focus', label: 'focus', about: 'Your last prompt, a short summary and the answer.' },
      ]),
      choice('tui', 'Display', 'How the terminal is drawn.', [
        { value: 'default', label: 'default', about: 'The classic display.' },
        { value: 'fullscreen', label: 'fullscreen', about: 'Uses the whole terminal, without flicker.' },
      ]),
      choice('preferredNotifChannel', 'Notifications', 'How you hear that a task is done or needs you.', named('auto', 'terminal_bell', 'iterm2', 'iterm2_with_bell', 'kitty', 'ghostty', 'notifications_disabled')),
      onOff('spinnerTipsEnabled', 'Tips while Claude works', 'On by default.'),
      onOff('showTurnDuration', 'Time taken after each answer', 'On by default.'),
      onOff('prefersReducedMotion', 'Less animation', 'Off by default.'),
    ],
  },
];
