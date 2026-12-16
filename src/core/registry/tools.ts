export interface Tool {
  name: string;
  about: string;
  /** Tools of one group are next to each other in the list. */
  group: string;
}

export const SERVER_GROUP = 'MCP servers';

/** Tools that make sense in a `tools` list. Those that no subagent gets, or that need the main conversation, are left out. */
export const TOOLS: Tool[] = [
  { name: 'Read', about: 'Read files', group: 'Read and search' },
  { name: 'Grep', about: 'Search in files', group: 'Read and search' },
  { name: 'Glob', about: 'Find files by name', group: 'Read and search' },
  { name: 'LSP', about: 'Definitions, references and errors from language servers', group: 'Read and search' },
  { name: 'Edit', about: 'Change files', group: 'Change files' },
  { name: 'Write', about: 'Create or overwrite files', group: 'Change files' },
  { name: 'NotebookEdit', about: 'Change Jupyter notebooks', group: 'Change files' },
  { name: 'Bash', about: 'Run shell commands. Can also change files', group: 'Run commands' },
  { name: 'PowerShell', about: 'Run PowerShell commands. Can also change files', group: 'Run commands' },
  { name: 'Monitor', about: 'Follow the output of a running command', group: 'Run commands' },
  { name: 'TaskStop', about: 'Stop a background task', group: 'Run commands' },
  { name: 'WebFetch', about: 'Read a web page', group: 'Web' },
  { name: 'WebSearch', about: 'Search the web', group: 'Web' },
  { name: 'Agent', about: 'Start other subagents', group: 'Agents and skills' },
  { name: 'SendMessage', about: 'Message another agent', group: 'Agents and skills' },
  { name: 'Skill', about: 'Use skills', group: 'Agents and skills' },
  { name: 'ToolSearch', about: 'Find and load tools on demand', group: 'Other' },
  { name: 'EnterWorktree', about: 'Work in a separate git worktree', group: 'Other' },
  { name: 'ExitWorktree', about: 'Leave the worktree', group: 'Other' },
];

/** What a server is called inside a tool name. undefined when that isn't certain. */
export function serverPrefix(server: string): string | undefined {
  return /^[A-Za-z0-9_-]+$/.test(server) ? `mcp__${server}` : undefined;
}
