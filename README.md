# Config Studio for Claude Code

See all your Claude Code configuration in one place: what is set, which file wins, and what is wrong with it.

Claude Code reads settings, permission rules, hooks, MCP servers, agents, skills and instructions from many files in several places. Config Studio finds them, shows how they combine, and points out mistakes.

> **Careful and private.** Config Studio changes a settings file only after you see the difference and choose **Apply**, and it keeps a backup. It never runs anything it finds, and makes no network requests. [Details below](#privacy-and-safety).

This is an independent project. It isn't made or endorsed by Anthropic.

## Getting started

1. Open a project folder in VS Code.
2. Click the **Config Studio** icon in the activity bar.
3. Click any row to open its file at the right line.

## What you get

**Overview.** Everything Config Studio found, grouped by type and labelled with its scope: Managed, Local, Project or User. Rows with a problem have a red or yellow mark.

**Effective Config.** The final value of each setting, the file it comes from and what it overrides. Permission rules from all files are shown together, in the order Claude Code checks them.

**Problems panel.** Config Studio reports:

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

Settings that Config Studio doesn't know are marked "unrecognised", not reported as errors. Claude Code adds new ones often.

**Lines above values.** In a settings file, a line above a value says when another file overrides it, or when it is ignored. Click the line to see every level that can set the value.

## Making changes

- **Add a rule:** run **Add Permission Rule...** or click **+** in Overview.
- **Remove** a rule, setting or hook: right-click it in Overview.
- **Quick fixes:** on a problem in a settings file, press `Ctrl+.` (`Cmd+.` on macOS) to remove a trailing comma, a rule, a setting or a hook, or to move a setting to your User settings.

Every change works the same way: you see a preview, choose **Apply**, and a backup is saved first. If the file changed in the meantime, nothing is written. **Restore Backup...** brings back an earlier version. The last 20 backups of each file are kept.

Config Studio changes only `settings.json` and `settings.local.json`. It doesn't change managed settings, `~/.claude.json`, agents or skills.

## Commands

Open the Command Palette (`Ctrl+Shift+P`, or `Cmd+Shift+P` on macOS) and type **Config Studio**.

| Command | What it does |
| :- | :- |
| Show Effective Value for Key... | Find a setting and see where its value comes from |
| Validate All Configuration | Check everything again and open the Problems panel |
| Open Settings File for Scope... | Open a managed, local, project or user settings file |
| Add Permission Rule... | Add an allow, ask or deny rule to a settings file |
| Restore Backup... | Bring back a settings file as it was before a change |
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
- **Nothing is run.** Hooks, MCP servers and other commands are only read as text.
- **Secrets are masked.** `env` values, headers and anything that looks like a token show as `••••••` in lists, problems, previews and messages, and are never logged. Masking is a best effort: a secret in an unusual place can be missed, so look before you share a screenshot. The files themselves open as they are.
- **Restricted Mode.** Until you trust a folder in VS Code, Config Studio shows and checks its files, but doesn't change them or look up the hook scripts they name.

## What it can't see

- What plugins contain. Only their names, and whether they are enabled, are shown.
- Managed settings from the Windows registry, a macOS policy or a server. Managed settings *files* are included.
- Command line options and environment variables of a running session. These can beat every file.

"Effective" therefore means: according to the files on this machine. The rules come from the Claude Code documentation as of December 2026, and Claude Code changes often. Where the documentation is unclear, Config Studio says so or stays quiet.

## Build it yourself

You need Node.js 20 or later.

```
npm install
npm test
npm run package
code --install-extension config-studio-for-claude-code.vsix
```

To try it on made-up configuration, open this folder in VS Code, press `F5` and choose **Config Studio: fixtures**.

## License

MIT
