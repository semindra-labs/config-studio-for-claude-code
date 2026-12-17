# Changelog

## 1.0.2

- The README starts with a short demo. Nothing in the extension has changed.

## 1.0.1

- The description, categories and search words in the Marketplace say more clearly what the extension covers. Nothing else in the extension has changed.
- The README starts with the problems the extension helps with, and says where to send feedback.

## 1.0.0

First version on the Visual Studio Marketplace. It is the same as 0.6.4:

- See all your Claude Code configuration in one place, and which file each value comes from.
- Find mistakes in settings, permission rules, hooks, MCP servers, agents and skills, with quick fixes for many of them.
- Change settings and agents in a form, and add rules, hooks, servers, agents and skills. You see a preview before anything is saved, and a backup is kept.

## 0.6.4

- High-contrast themes: ticked boxes in a form keep their outline, and the mark of a changed field is easy to see.
- The buttons that add, edit or remove are hidden in a folder you don't trust. They did nothing there.
- "Choose another script..." says so when the script is outside the project, because the settings are shared with your team.

## 0.6.3

- The side bar and the tab of a form show the extension's icon. The status bar shows sliders in place of a gear.

## 0.6.2

- The extension is now called **Config Studio for Claude Code**. Its ID, settings and backups stay the same.

## 0.6.1

- The extension has an icon: a prompt with settings sliders.

## 0.6.0

- In the form of an agent, tools are in groups: read and search, change files, run commands, web and more. MCP servers are listed by name. "New Agent..." uses the same groups.
- Lists have a row for each entry, with **Add** and remove buttons, in place of a box with one entry on each line. Tools to block and skills to load are suggested.
- Sections with nothing set start closed, and each section says how many fields are set.
- Checkboxes follow the VS Code theme.

## 0.5.0

- Overview starts with **Needs attention**, a list of problems to fix. It replaces "Files with problems".
- The activity bar icon and the status bar show how many problems there are.
- Each scope has one name everywhere: Managed, Local, Project or User.
- Settings files are listed by scope, such as "Project settings", because most are called `settings.json`.
- Effective Config opens with the values in view, such as `model: haiku`.
- The list of levels for a value starts on the one in effect.
- With no configuration yet, the views offer buttons to create some.
- "Not included" is now "What these views can't see", and is listed once.

## 0.4.1

- The extension is now called **Claude Code Config Studio**. Its ID, settings and backups stay the same.
- Screenshots in the README.

## 0.4.0

- Edit agents and settings files in a form. Open it with the pencil in Overview, **Edit in Form** above the file, or the Command Palette.
- Forms say when another file sets the same value, and leave out settings that have no effect in that file.
- Remove an override from Effective Config or from the line above it. You are told which value counts then.
- The preview opens in a tab of its own and no longer closes the file you were looking at.
- The quick fix for an agent's description also works for text on several lines.

## 0.3.0

- Add hooks, MCP servers, agents and skills with **+** in Overview.
- Quick fixes that create or replace a missing hook script, add missing fields to agents and MCP servers, and put values in quotes.
- Remove MCP servers from `.mcp.json`.
- Suggestions for tool names in agents, skills and commands.
- On Windows, saving no longer fails when another program holds the file for a moment.

## 0.2.0

- Add a permission rule, and remove rules, settings and hooks.
- Quick fixes for trailing commas, rules that don't work, missing hook scripts and settings in the wrong file.
- Every change shows a preview and saves a backup first. **Restore Backup...** undoes it.

## 0.1.0

First version. Read-only.

- **Overview** of settings, permission rules, hooks, MCP servers, agents, skills, commands, instructions and plugins, with the scope of each.
- **Effective Config**: the final value of each setting, where it comes from and what it overrides.
- **Problems panel** checks for invalid files, missing fields, duplicate names, permission rules that never apply, and missing hook scripts.
- Lines above values in settings files, and a command that shows every level that can set a value.
