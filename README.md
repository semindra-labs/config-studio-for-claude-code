# Config Studio for Claude Code

See all your Claude Code configuration in one place: what is set, which file wins, and what is wrong with it.

Claude Code reads settings, permission rules, hooks, MCP servers, agents, skills and instructions from many files in several places. Config Studio for Claude Code finds them, shows how they combine, and points out mistakes.

![Demo: the extension finds a deny rule that blocks nothing, then shows that a Local file overrides the model. The override is removed after a preview.](docs/media/demo.gif)

## When it helps

- **Claude Code still asks about a command you allowed.** An ask rule in another file is checked first, or the folder isn't trusted yet.
- **You set a model, and another one is used.** Your Local settings override the Project and User settings.
- **A hook never runs.** Its script doesn't exist, or the name of its event is misspelled.
- **A deny rule such as `Write(secrets/**)` blocks nothing.** Claude Code checks paths against `Edit(...)` and `Read(...)` rules only.
- **All settings in a file are ignored.** One trailing comma is enough for that.

> **Careful and private.** Config Studio for Claude Code changes a file only after you see the difference and choose **Apply**, and it keeps a backup. It never runs anything it finds, and makes no network requests. [Details below](#privacy-and-safety).

This is an independent project. It isn't made or endorsed by Anthropic.

## Install

- **VS Code:** [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=semindra-labs.config-studio-for-claude-code)
- **Cursor, Windsurf, VSCodium and other editors based on VS Code:** [Open VSX](https://open-vsx.org/extension/semindra-labs/config-studio-for-claude-code)

You can also search for **Config Studio for Claude Code** in the Extensions view, or run:

```
code --install-extension semindra-labs.config-studio-for-claude-code
```

To install from a file, download the `.vsix` from the [latest release](https://github.com/semindra-labs/config-studio-for-claude-code/releases/latest).

## Getting started

1. Open a project folder in VS Code.
2. Click the **Config Studio for Claude Code** icon in the activity bar.
3. Click any row to open its file at the right line.

## What you get

**Overview.** Starts with **Needs attention**, a list of problems to fix. The number on the icon in the activity bar is how many there are. Below it is everything the extension found, grouped by type and labelled with its scope:

| Scope | Who it applies to |
| :- | :- |
| Managed | Everyone in your organisation. Set by an administrator |
| Local | You, in this project |
| Project | Everyone who works in this project |
| User | You, in all your projects |

![The Overview starts with the problems to fix, then lists settings files, rules, hooks and agents. The open settings file says that its model is overridden by the Local file.](docs/media/overview.png)

**Effective Config.** The final value of each setting, the file it comes from and what it overrides. Permission rules from all files are shown together, in the order Claude Code checks them.

To see every file that can set a value, run **Show Effective Value for Key...** or click a line above a value:

![The levels that can set the model. The Local value is in effect, and the Project and User values are not.](docs/media/effective-value.png)

**Problems panel.** Mistakes show up next to your other problems:

![The Problems panel with a missing hook script, an allow rule that never applies, and two agents with the same name.](docs/media/problems.png)

| Code | What it means |
| :- | :- |
| `strict-json`, `json-not-object` | The file isn't valid JSON. Comments and trailing commas aren't allowed |
| `json-repeated-key` | A key appears twice in one object, and only the last one counts |
| `wrong-type` | A value has the wrong type, such as text in place of `true`. Claude Code can skip the whole file |
| `yaml-syntax`, `yaml-not-map` | The block at the top of an agent, skill or command isn't valid YAML |
| `missing-field`, `invalid-name` | A required field is missing, or an agent's name isn't allowed |
| `duplicate-name` | Two agents, skills, commands or MCP servers have the same name. Says which one wins, when that is known |
| `rule-conflict` | An allow rule that a deny or ask rule always beats |
| `rule-invalid`, `rule-no-effect` | A permission rule that Claude Code skips or never matches |
| `scope-ignored` | A setting that has no effect in this file |
| `needs-trust` | Allow rules that wait until you trust the folder in Claude Code |
| `hook-script` | A hook's script doesn't exist |
| `hook-shape`, `unrecognised-event` | A hook is written in the wrong form, or its event isn't known |
| `file-unreadable` | The file couldn't be read |

Settings that the extension doesn't know are marked "unrecognised", not reported as errors. Claude Code adds new ones often.

**Lines above values.** In a settings file, a line above a value says when another file overrides it, or when it is ignored. Click the line to see every level that can set the value.

## Making changes

- **Edit in a form:** point at an agent or a settings file in Overview and click the pencil. You can also click **Edit in Form** above the open file.
- **Add:** click **+** in Overview to add a permission rule, hook, MCP server, agent or skill. You are asked for each part, and mistakes are pointed out as you type.
- **Remove** a rule, setting, hook or MCP server: right-click it in Overview. Rules and settings can be removed in Effective Config too.
- **Remove an override:** click **Remove override...** above a value that hides one in another file.
- **Quick fixes:** on a problem, press `Ctrl+.` (`Cmd+.` on macOS). Depending on the problem, you can:
  - remove a trailing comma, a rule, a setting, a hook or a server
  - move a setting to your User settings
  - create a missing hook script, or choose another one
  - add an agent's missing name or description, or put a value in quotes
  - add a missing `type` to an MCP server
- **Tool names:** in the `tools` fields of agents, skills and commands, tool names are suggested after a space or comma. Press `Ctrl+Space` to see them at any time.

A form shows the fields of an agent, or the most used settings, and what other files do with them. Sections with nothing set start closed. **Review Changes...** opens the preview.

![The form of an agent, with the tools it may use in groups. Two changes are not saved yet.](docs/media/form.png)

Anything the form doesn't show, such as hooks, `env` and an agent's instructions, is listed by name and stays as it is. A value that looks like a secret isn't shown and can only be changed in the file.

Every change works the same way: you see a preview and choose **Apply**. Before an existing file is changed, a backup is saved. If the file changed in the meantime, nothing is written. **Restore Backup...** brings back an earlier version. The last 20 backups of each file are kept.

![The preview of two changed lines, with the buttons Apply and Cancel.](docs/media/preview.png)

The extension changes `settings.json`, `settings.local.json`, `.mcp.json`, and the Markdown files of agents, skills, commands and rules. It can create a missing hook script, but never changes one that exists.

It doesn't change managed settings or `~/.claude.json`. MCP servers that only you use are stored in that file, so add them with `claude mcp add`.

## Commands

Open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on macOS) and type **Config Studio for Claude Code**.

| Command | What it does |
| :- | :- |
| Show Effective Value for Key... | Find a setting and see where its value comes from |
| Validate All Configuration | Check everything again and open the Problems panel |
| Open Settings File for Scope... | Open a managed, local, project or user settings file |
| Add Permission Rule... | Add an allow, ask or deny rule to a settings file |
| Add Hook... | Run a command when something happens in Claude Code |
| Add MCP Server... | Add a server to the project's `.mcp.json` |
| New Agent... | Create an agent for this project or for all your projects |
| New Skill... | Create a skill for this project or for all your projects |
| Edit Settings in Form... | Change the most used settings of a settings file |
| Edit Agent in Form... | Change an agent's tools, model, permissions and more |
| Restore Backup... | Bring back a file as it was before a change |
| Show Configuration Summary | Print counts and files with errors to the Output panel |
| Refresh | Read all files again. Most changes are picked up by themselves |

There are no default keyboard shortcuts. You can add your own in Keyboard Shortcuts.

## Settings

| Setting | Default | What it does |
| :- | :- | :- |
| `configStudio.configDir` | empty | Your Claude Code folder, if it isn't `~/.claude`. When empty, `CLAUDE_CONFIG_DIR` is used, then `~/.claude` |
| `configStudio.codeLens` | `true` | Show the lines above values |

## Privacy and safety

- **Nothing leaves your machine.** There are no network requests and no telemetry.
- **Nothing is changed without you.** Each change needs your **Apply**. Backups are full copies, so they can hold secrets. They stay on this machine, in the extension's own storage folder.
- **Nothing is run.** Hooks, MCP servers and other commands are only read and written as text. Claude Code runs a hook you add by itself, so check the command before you choose **Apply**.
- **Secrets are masked.** `env` values, headers and anything that looks like a token show as `••••••` in lists, problems, previews and messages, and are never logged. Masking is a best effort: a secret in an unusual place can be missed, so look before you share a screenshot. The files themselves open as they are.
- **Restricted Mode.** Until you trust a folder in VS Code, the extension shows and checks its files, but doesn't change them or look up the hook scripts they name.

## What it can't see

- What plugins contain. Only their names, and whether they are enabled, are shown.
- Managed settings from the Windows registry, a macOS policy or a server. Managed settings *files* are included.
- Command line options and environment variables of a running session. These can beat every file.

"Effective" therefore means: according to the files on this machine. The rules come from the Claude Code documentation as of December 2026, and Claude Code changes often. Where the documentation is unclear, the extension says so or stays quiet.

## Feedback

Is a warning wrong, or a setting missing? [Open an issue](https://github.com/semindra-labs/config-studio-for-claude-code/issues). Claude Code changes often, so these reports help the most. Remove secrets from anything you paste.

If the extension helped you, a [rating on the Marketplace](https://marketplace.visualstudio.com/items?itemName=semindra-labs.config-studio-for-claude-code&ssr=false#review-details) helps others find it.

## Build it yourself

You need Node.js 22 or later.

```
npm install
npm test
npm run package
code --install-extension releases/config-studio-for-claude-code-1.0.2.vsix
```

The package goes to `releases/`, with the version in its name.

To try it on made-up configuration, open this folder in VS Code, press `F5` and choose **Config Studio: fixtures**.

## License

MIT
