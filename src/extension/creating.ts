import * as path from 'node:path';
import * as vscode from 'vscode';
import { replaceScript } from '../core/check/hookScript';
import { isUserConfigParent } from '../core/discover/context';
import { AGENT_PLACEHOLDER, nameProblem, newAgent, newScript, newServer, newSkill, serverNameProblem, SKILL_PLACEHOLDER } from '../core/edit/create';
import { quoteValue, setField } from '../core/edit/frontmatterEdit';
import { addHook, EditError, pathAt, setValue, valueAt } from '../core/edit/jsonEdit';
import { maskText } from '../core/redact';
import { HOOK_EVENTS, matcherProblem } from '../core/registry/hookEvents';
import { SERVER_GROUP, serverPrefix, TOOLS } from '../core/registry/tools';
import { containsPath, type Roots } from '../core/roots';
import { projectNames, SCOPE_LABELS } from '../core/tree';
import type { ItemKind, Position, Problem } from '../core/types';
import type { Editing } from './editing';
import type { ConfigStore, State } from './store';

/** What a quick fix passes on. */
export interface FixTarget {
  file: string;
  at: Position;
  field?: 'name' | 'description';
}

const FIRST_EVENTS = 6;

/** New agents, skills, hooks and servers, and fixes that need more than a removal. All of them end in the same preview. */
export class Creating implements vscode.Disposable {
  private readonly registration: vscode.Disposable;

  constructor(private readonly editing: Editing, private readonly store: ConfigStore, private readonly getRoots: () => Roots) {
    const command = (name: string, run: (argument: FixTarget) => Promise<void>, needsTarget = false) =>
      vscode.commands.registerCommand(`configStudio.${name}`, (argument?: FixTarget) => (needsTarget && !(argument?.file && argument.at) ? undefined : this.editing.guard(() => run(argument!))));
    this.registration = vscode.Disposable.from(
      command('newAgent', () => this.newAgent()),
      command('newSkill', () => this.newSkill()),
      command('addHook', () => this.addHook()),
      command('addMcpServer', () => this.addMcpServer()),
      command('createScript', (t) => this.createScript(t), true),
      command('chooseScript', (t) => this.chooseScript(t), true),
      command('setField', (t) => this.setField(t), true),
      command('quoteValue', (t) => this.quote(t), true),
      command('addServerType', (t) => this.addServerType(t), true),
    );
  }

  dispose(): void {
    this.registration.dispose();
  }

  private async newAgent(): Promise<void> {
    const state = await this.store.get();
    const name = await this.askName(state, 'agent', 'New Agent (1/4)', 'code-reviewer');
    if (!name) return;
    const description = await askText('New Agent (2/4)', 'When should Claude use this agent? Claude decides from this text.', 'Reviews code for bugs after changes. Use it before a commit');
    if (!description) return;
    const servers = serverNames(state).flatMap((server) => {
      const prefix = serverPrefix(server);
      return prefix ? [{ label: `${prefix}__*`, description: 'Every tool of this MCP server' }] : [];
    });
    const line = (label: string): vscode.QuickPickItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
    const listed = TOOLS.flatMap((t, n) => [...(t.group === TOOLS[n - 1]?.group ? [] : [line(t.group)]), { label: t.name, description: t.about }]);
    const tools = await vscode.window.showQuickPick([...listed, ...(servers.length ? [line(SERVER_GROUP)] : []), ...servers], {
      title: 'New Agent (3/4)',
      placeHolder: 'Choose the tools it may use. Choose none to give it every tool',
      canPickMany: true,
      ignoreFocusOut: true,
    });
    if (!tools) return;
    const made = await this.pickClaudeDir(state, 'New Agent (4/4)', (dir) => newAgent(dir, name, description, tools.map((t) => t.label)));
    if (made) await this.create('New agent', made, `Create the agent "${name}"?`, AGENT_PLACEHOLDER);
  }

  private async newSkill(): Promise<void> {
    const state = await this.store.get();
    const name = await this.askName(state, 'skill', 'New Skill (1/3)', 'release-notes');
    if (!name) return;
    const description = await askText('New Skill (2/3)', 'What does it do, and when should Claude use it? Claude decides from this text.', 'Writes release notes from merged pull requests. Use it before a release');
    if (!description) return;
    const made = await this.pickClaudeDir(state, 'New Skill (3/3)', (dir) => newSkill(dir, name, description));
    if (made) await this.create('New skill', made, `Create the skill "${name}"? You can also run it as /${name}.`, SKILL_PLACEHOLDER);
  }

  private async addHook(): Promise<void> {
    const events = [...HOOK_EVENTS].map(([label, { when }]) => ({ label, description: when }));
    const line = (label: string): vscode.QuickPickItem => ({ label, kind: vscode.QuickPickItemKind.Separator });
    const event = await vscode.window.showQuickPick([line('Most used'), ...events.slice(0, FIRST_EVENTS), line('All others'), ...events.slice(FIRST_EVENTS)], {
      title: 'Add Hook (1/4)',
      placeHolder: 'When should the command run?',
      matchOnDescription: true,
      ignoreFocusOut: true,
    });
    if (!event) return;
    const about = HOOK_EVENTS.get(event.label)?.matcher;
    let matcher: string | undefined = '';
    if (about) {
      matcher = await vscode.window.showInputBox({
        title: 'Add Hook (2/4)',
        prompt: `Run only for some cases? Matches ${about.about}, such as ${about.examples}. Leave empty to run every time.`,
        ignoreFocusOut: true,
        validateInput: (text) => matcherProblem(event.label, text.trim()),
      });
      if (matcher === undefined) return;
      matcher = matcher.trim();
    }
    const command = await askText(about ? 'Add Hook (3/4)' : 'Add Hook (2/3)', 'The command to run. Use "$CLAUDE_PROJECT_DIR" for the project folder.', '"$CLAUDE_PROJECT_DIR"/.claude/hooks/check.sh', secretWarning);
    if (!command) return;
    const target = await this.editing.pickScope(about ? 'Add Hook (4/4)' : 'Add Hook (3/3)');
    if (!target) return;
    const before = await this.editing.read(target.file);
    const edit = addHook(before ?? '', event.label, matcher, { type: 'command', command });
    if (!edit.changed) throw new EditError('This hook is already there.');
    const who = target.scope === 'project' ? ', for everyone who works in this project' : '';
    await this.editing.propose('Add hook', [{ file: target.file, before, after: edit.text }], `Add this ${event.label} hook to ${SCOPE_LABELS[target.scope]} settings? Claude Code then runs the command by itself${who}.`);
  }

  private async addMcpServer(): Promise<void> {
    const state = await this.store.get();
    const { projects } = state.snapshot;
    if (!projects.length) throw new EditError('Open a folder first. Servers are added to the project\'s .mcp.json. For a server in all your projects, run "claude mcp add --scope user" in a terminal.');
    const names = projectNames(projects.map((p) => p.dir));
    const project =
      projects.length === 1
        ? { dir: projects[0]!.dir }
        : await vscode.window.showQuickPick(projects.map((p, n) => ({ label: names[n]!, description: p.dir, dir: p.dir })), { title: 'Add MCP Server', placeHolder: 'For which project?', ignoreFocusOut: true });
    if (!project) return;
    const file = path.join(project.dir, '.mcp.json');
    const before = await this.editing.read(file);
    const taken = new Set(Object.keys((valueAt(before ?? '', ['mcpServers']) as object | undefined) ?? {}));
    const name = (
      await vscode.window.showInputBox({
        title: 'Add MCP Server (1/3)',
        prompt: 'A name for the server, such as github. It is saved in .mcp.json and shared with your team. For a server only you use, run "claude mcp add" in a terminal instead.',
        ignoreFocusOut: true,
        validateInput: (text) => (text.trim() ? (serverNameProblem(text.trim()) ?? (taken.has(text.trim()) ? 'This name is already in .mcp.json.' : undefined)) : undefined),
      })
    )?.trim();
    if (!name) return;
    const type = await vscode.window.showQuickPick(
      [
        { label: 'Program on this computer', description: 'stdio', type: 'stdio' as const },
        { label: 'Address on the web', description: 'http', type: 'http' as const },
        { label: 'Address on the web, older kind', description: 'sse', type: 'sse' as const },
      ],
      { title: 'Add MCP Server (2/3)', placeHolder: 'How is the server reached?', ignoreFocusOut: true },
    );
    if (!type) return;
    const typed = await askText(
      'Add MCP Server (3/3)',
      type.type === 'stdio' ? 'The command that starts it' : 'Its address',
      type.type === 'stdio' ? 'npx -y @playwright/mcp' : 'https://mcp.example.com/mcp',
      (text) => {
        const result = newServer(type.type, text);
        return 'problem' in result ? result.problem : secretWarning(text);
      },
    );
    const made = typed && newServer(type.type, typed);
    if (!made || 'problem' in made) return;
    const edit = setValue(before ?? '', ['mcpServers', name], made.server);
    await this.editing.propose('Add MCP server', [{ file, before, after: edit.text }], `Add the MCP server "${name}" to .mcp.json? Claude Code asks each person for approval before it uses it.`);
  }

  private async createScript(target: FixTarget): Promise<void> {
    const { script } = await this.findProblem(target, 'hook-script');
    const text = script && newScript(script.file);
    if (!script || !text) throw new EditError('Config Studio for Claude Code can\'t make this kind of script.');
    const roots = this.getRoots();
    if (![script.project, roots.configDir].some((dir) => dir && containsPath(dir, script.file, roots.platform))) {
      throw new EditError('This script is outside the project and your Claude Code folder, so Config Studio for Claude Code doesn\'t create it.');
    }
    await this.create('New hook script', { file: script.file, text }, `Create ${path.basename(script.file)}? It does nothing until you add your own steps. Claude Code then runs it by itself.`);
  }

  private async chooseScript(target: FixTarget): Promise<void> {
    const problem = await this.findProblem(target, 'hook-script');
    const { snapshot } = await this.store.get();
    const scope = [snapshot.shared, ...snapshot.projects].flatMap((l) => l.files).find((f) => f.path === target.file)?.scope;
    const project = problem.script?.project;
    const picked = await vscode.window.showOpenDialog({ title: 'Choose the hook script', openLabel: 'Use this script', ...(project ? { defaultUri: vscode.Uri.file(project) } : {}) });
    if (!picked?.[0]) return;
    const before = await this.editing.read(target.file);
    const place = before === undefined ? [] : pathAt(before, target.at).slice(0, 5);
    if (before === undefined || place[0] !== 'hooks' || place.length !== 5) throw new EditError('The file changed. Refresh and try again.');
    const { home, platform } = this.getRoots();
    const change = replaceScript(valueAt(before, place), picked[0].fsPath, project, scope !== 'user', home, platform);
    if (!change) throw new EditError('This file can\'t be used here. Its path has special characters, or its name has no extension.');
    const edit = setValue(before, [...place.map(String), ...change.path], change.value);
    const onlyHere = scope === 'project' && project && !containsPath(project, picked[0].fsPath, platform);
    const question = `Run ${path.basename(picked[0].fsPath)} in this hook?${onlyHere ? ' It is outside the project, so the hook only works on computers that have it in the same place.' : ''}`;
    await this.editing.propose('Change hook script', [{ file: target.file, before, after: edit.text }], question);
  }

  private async setField({ file, field }: FixTarget): Promise<void> {
    if (!field) return;
    const before = await this.read(file);
    const value =
      field === 'name'
        ? await this.askName(await this.store.get(), 'agent', 'Agent Name', 'code-reviewer', path.basename(file, path.extname(file)))
        : await askText('Agent Description', 'When should Claude use this agent? Claude decides from this text.', 'Reviews code for bugs after changes. Use it before a commit');
    if (!value) return;
    await this.editing.propose(`Set ${field}`, [{ file, before, after: setField(before, field, value).text }], `Set the ${field} in ${path.basename(file)}?`);
  }

  private async quote({ file, at }: FixTarget): Promise<void> {
    const before = await this.read(file);
    const edit = quoteValue(before, at.line);
    if (!edit) throw new EditError('The file changed. Refresh and try again.');
    await this.editing.propose('Add quotes', [{ file, before, after: edit.text }], `Put this value in quotes in ${path.basename(file)}?`);
  }

  private async addServerType({ file, at }: FixTarget): Promise<void> {
    const before = await this.read(file);
    const place = pathAt(before, at).map(String);
    if (place.length !== 2 || place[0] !== 'mcpServers') throw new EditError('The file changed. Refresh and try again.');
    await this.editing.propose('Add server type', [{ file, before, after: setValue(before, [...place, 'type'], 'http').text }], `Add "type": "http" to "${place[1]}"? Most servers use it. Check the server's documentation if it doesn't connect.`);
  }

  private async read(file: string): Promise<string> {
    const text = await this.editing.read(file);
    if (text === undefined) throw new EditError('This file no longer exists.');
    return text;
  }

  private async findProblem({ file, at }: FixTarget, code: string): Promise<Problem> {
    const { problems } = await this.store.get();
    const found = problems.find((p) => p.code === code && p.file === file && p.range.start.line === at.line && p.range.start.character === at.character);
    if (!found) throw new EditError('This problem is no longer there.');
    return found;
  }

  private async create(title: string, { file, text }: { file: string; text: string }, question: string, select?: string): Promise<void> {
    if ((await this.editing.read(file)) !== undefined) throw new EditError(`${path.basename(file)} already exists there. Choose another name, or open it to change it.`);
    if (!(await this.editing.propose(title, [{ file, before: undefined, after: text }], question))) return;
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(file));
    const start = select ? editor.document.getText().indexOf(select) : -1;
    // Selected, so typing replaces it.
    if (select && start >= 0) editor.selection = new vscode.Selection(editor.document.positionAt(start), editor.document.positionAt(start + select.length));
  }

  private async askName({ snapshot }: State, kind: 'agent' | 'skill', title: string, example: string, value?: string): Promise<string | undefined> {
    const items = [snapshot.shared, ...snapshot.projects].flatMap((l) => l.items).filter((i) => i.kind === (kind satisfies ItemKind));
    const name = await vscode.window.showInputBox({
      title,
      prompt: `A name in lowercase with hyphens, such as ${example}`,
      ...(value && !nameProblem(kind, value) ? { value } : {}),
      ignoreFocusOut: true,
      validateInput: (text) => {
        if (!text.trim()) return undefined;
        const problem = nameProblem(kind, text.trim());
        const same = items.find((i) => i.name === text.trim() || i.names?.includes(text.trim()));
        return problem ?? (same ? warning(`There is already ${kind === 'agent' ? 'an agent' : 'a skill'} with this name (${SCOPE_LABELS[same.origin.scope]}). Only one of them may be used.`) : undefined);
      },
    });
    return name?.trim() || undefined;
  }

  /** Project first, because that is the one a team shares. */
  private async pickClaudeDir<T extends { file: string }>({ snapshot }: State, title: string, make: (claudeDir: string) => T): Promise<T | undefined> {
    const roots = this.getRoots();
    const names = projectNames(snapshot.projects.map((p) => p.dir));
    const items = snapshot.projects.flatMap((p, n) => {
      if (isUserConfigParent(p.dir, roots)) return [];
      const made = make(path.join(p.dir, '.claude'));
      return [{ label: 'Project', description: names.length > 1 ? `${names[n]} · Shared with your team through git` : 'Shared with your team through git', detail: made.file, made }];
    });
    const own = make(roots.configDir);
    items.push({ label: SCOPE_LABELS.user, description: 'Only you, in all your projects', detail: own.file, made: own });
    return (await vscode.window.showQuickPick(items, { title, placeHolder: 'Where to save it', ignoreFocusOut: true }))?.made;
  }
}

export function serverNames({ snapshot }: State): string[] {
  return [...new Set([snapshot.shared, ...snapshot.projects].flatMap((l) => l.items).filter((i) => i.kind === 'mcpServer' && i.status !== 'ignored').map((i) => i.name))].sort();
}

type Check = (text: string) => string | vscode.InputBoxValidationMessage | undefined;

async function askText(title: string, prompt: string, example: string, check?: Check): Promise<string | undefined> {
  const text = await vscode.window.showInputBox({ title, prompt, placeHolder: example, ignoreFocusOut: true, validateInput: (t) => (t.trim() ? check?.(t.trim()) : undefined) });
  return text?.trim() || undefined;
}

function secretWarning(text: string): vscode.InputBoxValidationMessage | undefined {
  return maskText(text) === text ? undefined : warning('This looks like it holds a secret, and the file can be shared through git. Use an environment variable such as ${API_KEY} instead.');
}

/** Shown, but the value can still be used. */
function warning(message: string): vscode.InputBoxValidationMessage {
  return { message, severity: vscode.InputBoxValidationSeverity.Warning };
}
