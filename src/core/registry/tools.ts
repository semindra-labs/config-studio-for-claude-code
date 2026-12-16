export interface Tool {
  name: string;
  about: string;
}

/** Tools that make sense in a `tools` list. Those that no subagent gets, or that need the main conversation, are left out. */
export const TOOLS: Tool[] = [
  { name: 'Read', about: 'Read files' },
  { name: 'Grep', about: 'Search in files' },
  { name: 'Glob', about: 'Find files by name' },
  { name: 'Edit', about: 'Change files' },
  { name: 'Write', about: 'Create or overwrite files' },
  { name: 'NotebookEdit', about: 'Change Jupyter notebooks' },
  { name: 'Bash', about: 'Run shell commands. Can also change files' },
  { name: 'PowerShell', about: 'Run PowerShell commands. Can also change files' },
  { name: 'WebFetch', about: 'Read a web page' },
  { name: 'WebSearch', about: 'Search the web' },
  { name: 'Skill', about: 'Use skills' },
  { name: 'Agent', about: 'Start other subagents' },
  { name: 'LSP', about: 'Definitions, references and errors from language servers' },
  { name: 'Monitor', about: 'Follow the output of a running command' },
  { name: 'TaskStop', about: 'Stop a background task' },
  { name: 'SendMessage', about: 'Message another agent' },
  { name: 'ToolSearch', about: 'Find and load tools on demand' },
  { name: 'EnterWorktree', about: 'Work in a separate git worktree' },
  { name: 'ExitWorktree', about: 'Leave the worktree' },
];

/** What a server is called inside a tool name. undefined when that isn't certain. */
export function serverPrefix(server: string): string | undefined {
  return /^[A-Za-z0-9_-]+$/.test(server) ? `mcp__${server}` : undefined;
}
