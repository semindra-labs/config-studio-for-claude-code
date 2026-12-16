# Claude Code configuration reference

What Config Studio for Claude Code needs to know about where Claude Code keeps its configuration, and how it combines it.

- **Checked:** 2026-12-15, against the official docs at `code.claude.com/docs`. The newest version in the changelog was 2.1.347.
- **Method:** documentation, plus the settings merge in the Claude Agent SDK 0.3.347 (marked "SDK check"). Nothing here was tested against a running Claude Code.
- **Markers:** statements are documented unless marked **[U1]**, **[U2]** and so on. Those point to [Unconfirmed](#14-unconfirmed), which also says what we do about each one.

Contents: [1 Settings files](#1-settings-files) · [2 Precedence and merging](#2-precedence-and-merging) · [3 Known keys](#3-known-keys-and-where-they-work) · [4 Managed settings](#4-managed-settings) · [5 Permissions](#5-permissions) · [6 Hooks](#6-hooks) · [7 MCP servers](#7-mcp-servers) · [8 Agents](#8-agents) · [9 Skills](#9-skills) · [10 Commands](#10-commands) · [11 CLAUDE.md](#11-claudemd-rules-and-agentsmd) · [12 Trust](#12-workspace-trust-in-claude-code) · [13 Secrets](#13-where-secrets-can-appear) · [14 Unconfirmed](#14-unconfirmed)

## 1. Settings files

Source: [Settings files and precedence](https://code.claude.com/docs/en/settings.md), [.claude directory](https://code.claude.com/docs/en/claude-directory.md)

| Scope | File | Notes |
| :- | :- | :- |
| User | `~/.claude/settings.json` | On Windows `~` is `%USERPROFILE%` |
| Project | `<start dir>/.claude/settings.json` | Read from the session's primary working directory only. Parent folders are not searched. For multi-root windows see **[U12]** |
| Local | `.claude/settings.local.json` | Location depends on platform, see below |
| Managed | `managed-settings.json` and other sources | See [section 4](#4-managed-settings) |
| Global config | `~/.claude.json` | Not a settings file. Holds user and local MCP servers, per-project state, trust decisions, account details and 12 UI keys |

**`CLAUDE_CONFIG_DIR`** replaces `~/.claude`. It also moves `.claude.json`, which then lives inside that directory ([source](https://code.claude.com/docs/en/claude-directory.md#directory-locations)). Agents, skills, rules and the user `CLAUDE.md` are assumed to move too **[U1]**. Project and local settings can't set this variable.

**Where the local file lives** ([source](https://code.claude.com/docs/en/settings.md#where-claude-code-keeps-the-local-file-in-a-git-repository)):

- **Windows:** next to `.claude/settings.json`, in the start directory.
- **macOS and Linux, in a git repository:** at the repository root. In a worktree, at the main checkout's root.
- **Exceptions that use the start directory:** outside a repository, when the repository root is the home directory, or when the root, `.git` or `.claude` isn't owned by the user.
- A local file left in the start directory by versions before 2.1.211 is still read. The root file wins on the same key, and permission rules from both apply.

**Format:** strict JSON. Comments and trailing commas are errors. A byte order mark is accepted, and the last repeated key counts (SDK check, U13). The result of a problem depends on what is wrong ([source](https://code.claude.com/docs/en/settings.md#fix-a-broken-settings-file)):

| Problem | What Claude Code does |
| :- | :- |
| Invalid JSON, or a value the schema rejects | Skips the whole user, project or local file |
| A malformed permission rule, an unknown hook event, or a hook without its required fields | Skips that entry, keeps the rest (SDK check) |
| A value of the wrong type in a managed file | Drops the value, or uses the strictest one ([source](https://code.claude.com/docs/en/managed-settings.md)) |
| A managed document that isn't a JSON object | Refuses to start |

## 2. Precedence and merging

Source: [Settings precedence](https://code.claude.com/docs/en/settings.md#settings-precedence)

Highest first: **managed, command line (`--settings`), local, project, user.**

Config Studio for Claude Code can't see command-line flags or the environment a session was started with. Some environment variables beat every file (`ANTHROPIC_MODEL` beats `model`), so "effective" always means "effective from the files we can read".

| Value | How it combines |
| :- | :- |
| Single values | Highest scope that sets it wins |
| Lists | Combined across all scopes, weakest file first. Repeated plain values are dropped, repeated objects are kept (SDK check, U2) |
| `env` | Per variable, highest scope wins |
| `enabledPlugins` | Per plugin ID, highest scope wins ([source](https://code.claude.com/docs/en/plugins/loading.md#find-where-a-plugin-is-enabled)) |
| `hooks` | Entries from all scopes run. An identical handler in several settings files runs once |
| Other nested objects | Merge key by key, at every depth (SDK check, U3) |

### Keys with their own merge rule

| Key | Rule |
| :- | :- |
| `fallbackModel` | Not merged. Whole list from the highest scope |
| `modelPicker` | Not merged. Whole value from the highest of managed, `--settings`, user. Ignored in project and local |
| `availableModels` | A managed list applies alone. Otherwise the lists merge |
| `modelSettings`, `effortLevel` | Resolved together, one model at a time ([source](https://code.claude.com/docs/en/settings-reference.md#modelsettings)) |
| `maxEffortLevel` | Lowest cap from any scope |
| `spellcheck` | Whole block from the highest scope |
| `extraKnownMarketplaces` | Per name. The higher entry replaces the lower one completely |

### Keys where a stricter value beats managed settings

Source: [Exceptions to managed settings precedence](https://code.claude.com/docs/en/settings.md#exceptions-to-managed-settings-precedence)

| Key | Value that always counts | From |
| :- | :- | :- |
| `disableClaudeAiConnectors`, `disableRemoteControl`, `isolatePeerMachines` | `true` | Any scope |
| `permissions.blockReadsOutsideWorkingDirectories`, `permissions.blockWritesOutsideWorkingDirectories` | `true` | Any scope |
| `enableArtifact` | `false` (also `disableArtifact: true`) | Any scope |
| `permissions.denyInsteadOfPrompting`, `autoMode.classifyAllShell` | `true` | User |
| `remoteControlAtStartup` | `false`. A project or local `true` is ignored | Project, local |
| `crossSessionInbound` | The stricter of `accept` < `hold` < `refuse`. A looser project or local value is ignored | Project, local |
| `useAutoModeDuringPlan`, `syncClaudeAiSkills`, `syncClaudeAiPlugins` | `false` | User, local, managed |
| `maxEffortLevel` | Lower cap | Any scope |

### Values ignored because of where they are set

- `permissions.defaultMode` set to `auto` or `bypassPermissions` in project or local settings. Sessions started by the Claude Code VS Code extension ignore project and local values of this key altogether ([source](https://code.claude.com/docs/en/settings-reference.md#permissions-defaultmode)).
- Some `env` variables in project or local settings, including `CLAUDE_CONFIG_DIR`, `HOME`, most `OTEL_*` exporter variables and sign-in variables ([full list](https://code.claude.com/docs/en/settings-reference.md#variables-claude-code-ignores-in-env)).
- Project `acceptEdits`, possibly **[U18]**.
- Any key placed in a file outside its allowed scope ([section 3](#3-known-keys-and-where-they-work)).

## 3. Known keys and where they work

Source: [All settings](https://code.claude.com/docs/en/settings-reference.md#settings-index)

The index lists 261 entries: 195 top-level keys plus nested ones. Each has a scope.

| Allowed in | Keys |
| :- | :- |
| Any file | 158 entries. The default, so not listed here |
| User or managed | `appendPlugins` `askUserQuestionTimeout` `autoContinueAtUsageLimit` `autoMode` `autoMode.classifyAllShell` `axScreenReader` `bashEditDiffEnabled` `customHeadersHelper` `desktopSessionCleanupPeriodDays` `dialogExpiry` `feedbackDrafts` `footerLinksRegexes` `forceLoginGatewayUrl` `modelPicker` `permissions.denyInsteadOfPrompting` `pluginConfigs` `prependPlugins` `processWrapper` `sandbox.allowAppleEvents` `sandbox.allowNestedUserNamespaces` `sandbox.allowNewRepositories` `sandbox.credentials.allowPlaintextInject` `sandbox.credentials.awsPairs` `sandbox.credentials.preset` `sandbox.credentials.sigv4` `sandbox.filesystem.disabled` `sandbox.network.strictAllowlist` `sandbox.network.tlsTerminate` `sandbox.ripgrep` `skipAutoPermissionPrompt` `spellcheck` `sshConfigs` `sshHostCommands` `vimInsertModeRemaps` |
| User, local or managed | `skipDangerousModePermissionPrompt` `syncClaudeAiPlugins` `syncClaudeAiSkills` `useAutoModeDuringPlan` |
| User | `worktree.location` |
| Managed | `allowAllClaudeAiMcps` `allowClaudeInChromeWithManagedMcp` `allowManagedHooksOnly` `allowManagedMcpServersOnly` `allowManagedPermissionRulesOnly` `allowedAdminConsoleOrgUUIDs` `allowedChannelPlugins` `allowedProviders` `attributionProjectPolicy` `availableModelsMatch` `blockedMarketplaces` `browserExternalPageTools` `channelsEnabled` `claudeMd` `deniedModels` `desktopMcpServersListScope` `disableBrowserExternalNavigation` `disableCommandPluginSources` `disableDesktopLocalSessions` `disableDirectMcpSkills` `disableMobileSimulatorTools` `disableRemotePreviewScripts` `disableSideloadFlags` `disableWindowsBashCommandSplit` `enforceAnthropicSignIn` `forceRemoteSettingsRefresh` `gatewayInternalNetworks` `inferenceIdpOidc` `managedMcpServers` `managedSourcesBehavior` `modelPricing` `parentSettingsBehavior` `pluginSuggestionMarketplaces` `pluginTrustMessage` `policyHelper` (and `.path`, `.refreshIntervalMs`, `.timeoutMs`) `requiredMaximumVersion` `requiredMinimumVersion` `sandbox.bwrapPath` `sandbox.filesystem.allowManagedReadPathsOnly` `sandbox.network.allowManagedDomainsOnly` `sandbox.socatPath` `sshHostAllowlist` `strictKnownMarketplaces` `strictPluginOnlyCustomization` (and `.agents`, `.hooks`, `.mcp`, `.skills`) `wslInheritsWindowsSettings` |
| `~/.claude.json` only | `autoConnectIde` `autoInstallIdeExtension` `claudeInChromeDefaultEnabled` `copyFullResponse` `copyOnSelect` `defaultToAgentsView` `diffTool` `externalEditorContext` `leftArrowOpensAgents` `permissionExplainerEnabled` `prStatusFooterEnabled` `teammateDefaultModel` |

A few "User or managed" keys can still be switched *off* from a project file (`askUserQuestionTimeout` and `bashEditDiffEnabled`, for example). Their reference entries say so.

**Don't use the published JSON schema as the list of known keys.** The [schema](https://json.schemastore.org/claude-code-settings.json) allows extra properties and lags behind the docs, [as the docs warn](https://code.claude.com/docs/en/settings.md#edit-a-settings-file). On the date above, 58 documented top-level keys were missing from it (52 settings-file keys and 6 `~/.claude.json` keys), including `modelSettings`, `maxEffortLevel` and `deniedModels`. It also has four keys the docs index doesn't list: `skippedMarketplaces`, `skippedPlugins`, `subagentStatusLine` and `requireCoworkFullVmSandbox`. Treat a key as recognised if either source has it.

## 4. Managed settings

Source: [Deploy managed settings](https://code.claude.com/docs/en/managed-settings.md)

**System directory:**

| Platform | Path |
| :- | :- |
| Windows | `C:\Program Files\ClaudeCode\` |
| macOS | `/Library/Application Support/ClaudeCode/` |
| Linux, WSL | `/etc/claude-code/` |

It can hold `managed-settings.json`, `managed-settings.d/*.json`, `managed-mcp.json`, `CLAUDE.md`, `.claude/agents/` and `.claude/skills/`. The old `C:\ProgramData\ClaudeCode\` path is not read.

**Sources, highest first.** By default only the first one that sets a policy key is used:

1. Server-managed settings. A local copy is cached at `~/.claude/remote-settings.json` **[U4]**.
2. MDM or OS policy: the `com.anthropic.claudecode` preferences domain on macOS, or the `Settings` value under `HKLM\SOFTWARE\Policies\ClaudeCode` on Windows.
3. Files: `managed-settings.json`, then `managed-settings.d/*.json` in alphabetical order. Hidden files are ignored.
4. `HKCU\SOFTWARE\Policies\ClaudeCode`, only when no admin source above is present.

Setting `managedSourcesBehavior` to `"merge"` combines the admin sources instead. Even without it, [some keys are read from every admin source](https://code.claude.com/docs/en/managed-settings.md#keys-read-from-every-admin-source), including `env`, `deniedMcpServers` and several sandbox locks.

**Drop-in merging** inside `managed-settings.d`: later single values win, lists combine without duplicates, nested blocks merge key by key. `fallbackModel` and `modelPicker` are replaced whole. So are same-named `extraKnownMarketplaces` and `managedMcpServers` entries.

**Managed locks that change other results:**

| Key | Effect |
| :- | :- |
| `allowManagedPermissionRulesOnly` | Ignores permission rules from user, project and local |
| `allowManagedHooksOnly` | Blocks user, project, local and most plugin hooks |
| `allowManagedMcpServersOnly` | Only the managed `allowedMcpServers` list counts |
| `strictPluginOnlyCustomization` | Blocks user and project skills, agents, hooks and MCP servers, all or by type |
| `disableAllHooks` (in managed settings) | Disables every configured hook. From any other file it can't disable managed hooks |

## 5. Permissions

Source: [Configure permissions](https://code.claude.com/docs/en/permissions.md)

### Evaluation

- Order is **deny, then ask, then allow**. The first match decides. A more specific rule doesn't win.
- Rules from all scopes are combined first. A deny in any scope beats an allow in every scope, including managed.
- Allow rules in project settings wait for trust ([section 12](#12-workspace-trust-in-claude-code)). Deny and ask rules apply immediately.

### Rule syntax

A rule is `Tool` or `Tool(specifier)`. It must end at the closing `)`. Parentheses inside are literal.

| Form | Meaning |
| :- | :- |
| `Bash`, `Bash(*)` | Every command. As a deny rule, removes the tool |
| `Bash(npm run build)` | That exact command |
| `Bash(ls *)` | `ls` with any arguments, and bare `ls`. Bare `ls` matches only when the trailing ` *` is the only wildcard |
| `Bash(ls*)` | Also `lsof` |
| `Bash(ls:*)` | Same as `Bash(ls *)`. `:*` is special only at the end |
| `PowerShell(...)` | Same shapes. Case-insensitive, and aliases resolve to the cmdlet name |
| `Read(path)`, `Edit(path)` | Gitignore patterns, see below |
| `WebFetch(domain:host)` | Case-insensitive host. Leading `*.` matches any subdomain depth but not the bare domain. Elsewhere `*` stays within one label |
| `mcp__server`, `mcp__server__*`, `mcp__server__tool` | Whole server, or one tool. Characters outside `A-Za-z0-9_-` in server names become `_` |
| `Agent(name)`, `Skill(name)`, `Skill(name *)` | One agent or skill |
| `Tool(param:value)` | Deny and ask only. Matches one input parameter |
| `*`, `mcp__*` in the tool position | Deny and ask only. Allow rules need a literal `mcp__<server>__` prefix |

A Bash deny or ask rule applies if **any** part of a compound command matches. An allow rule needs **every** part allowed.

### Paths in `Read` and `Edit` rules

| Pattern | Anchored at |
| :- | :- |
| `//path` | Filesystem root. On Windows `C:\Users` is written `//c/Users` |
| `~/path` | Home directory |
| `/path` | Project and local rules: the primary working directory. User rules: `~/.claude` |
| `path`, `./path` | Current directory |

- The docs don't say whether matching ignores case on Windows **[U14]**.
- A bare file name matches at any depth, so `Read(.env)` equals `Read(**/.env)`.
- `dir/**` with a single directory name matches at any depth in deny and ask rules, but only at the anchor in allow rules.
- A pattern that matches a directory also covers everything under it.
- `!pattern` in deny or ask carves an exception out of earlier relative rules **from the same file**.
- A `Read` deny also blocks Edit and Write on that path, but not NotebookEdit.

### Rules that are skipped when the file loads

Tried on the SDK: anything that isn't `Tool` or `Tool(pattern)` exactly (`Bash(`, `Bash()`, text after the closing bracket), a tool name in lower case (`bash(x)`), `Bash(:*)`, an `mcp__` rule with brackets, and an allow rule with `*` in place of the tool. Unknown tool names such as `Foo(x)` are kept.

### Rules that are accepted but never do anything

| Rule | Why |
| :- | :- |
| `Write(path)`, `NotebookEdit(path)`, `MultiEdit(path)` | Only `Edit(path)` is checked |
| `Glob(path)`, `Grep(path)` | Only `Read(path)` is checked |
| `mcp__server__tool(...)` in a settings file | Skipped |
| Allow rules such as `*`, `B*` or `mcp__*` | Skipped |
| `Bash(command:...)`, `Read(file_path:...)` and similar | A tool's main field can't be matched this way |
| Deny or ask on an unknown tool name (not reported, because the tool can be newer than our list) | Matches nothing. Claude Code warns at startup, except for names containing `_` or `*` |

### When a deny rule covers an allow rule

The docs give the principle and one example: `Bash(aws *)` in deny always beats `Bash(aws s3 ls)` in allow. They don't define a general test. Ours compares patterns and reports only cases it can prove **[U5]**.

## 6. Hooks

Source: [Hooks reference](https://code.claude.com/docs/en/hooks.md)

**Where they are defined:** `hooks` in any settings file, a plugin's `hooks/hooks.json`, and the frontmatter of skills and agents.

**Shape:** `hooks.<Event>[]` holds matcher groups. Each group has an optional `matcher` string and a `hooks[]` array of handlers.

**Events:** `SessionStart` `Setup` `InstructionsLoaded` `UserPromptSubmit` `UserPromptExpansion` `PreSkillShellCommand` `MessageDisplay` `PreToolUse` `PermissionRequest` `PostToolUse` `PostToolUseFailure` `PostToolBatch` `PermissionDenied` `Notification` `SubagentStart` `SubagentStop` `TaskCreated` `TaskCompleted` `Stop` `StopFailure` `Interrupt` `TeammateIdle` `ConfigChange` `CwdChanged` `DirectoryAdded` `FileChanged` `WorktreeCreate` `WorktreeRemove` `PreCompact` `PostCompact` `PreModelSwitch` `PostModelSwitch` `SessionEnd` `Elicitation` `ElicitationResult`

| Handler `type` | Required fields besides `type` |
| :- | :- |
| `command` | `command` |
| `http` | `url` |
| `mcp_tool` | `server`, `tool` |
| `prompt`, `agent` | `prompt` |

**Matchers:** `*`, empty or missing matches everything. Letters, digits, `_`, `-`, spaces, `,` and `|` mean an exact name or list of names. Anything else is an unanchored JavaScript regular expression. `FileChanged` and `StopFailure` use a narrower exact set. On `mcp__<server>`, add `__.*` to match its tools. These events ignore matchers: `UserPromptSubmit`, `PostToolBatch`, `Stop`, `TeammateIdle`, `TaskCreated`, `TaskCompleted`, `WorktreeCreate`, `WorktreeRemove`, `MessageDisplay` and `CwdChanged`. [hookEvents.ts](../src/core/registry/hookEvents.ts) lists what each event matches (checked 2026-12-16). A matcher that is an array is invalid and can stop the file's other hooks from loading ([source](https://code.claude.com/docs/en/debug-your-config.md#check-hooks)).

**Finding the script:**

- With `args`, the command runs directly and each argument is exact (exec form).
- Without `args`, it is a shell string: `sh` on macOS and Linux, Git Bash on Windows, PowerShell if Git Bash is missing or `shell` says so.
- Placeholders: `${CLAUDE_PROJECT_DIR}` (session start directory), `${CLAUDE_PLUGIN_ROOT}` and `${CLAUDE_PLUGIN_DATA}`.
- Relative paths resolve against the session's current directory, which can change during a session.

Picking a script path out of a shell string is our own heuristic **[U6]**.

**`disableAllHooks`** follows normal precedence, so a project `false` overrides a user `true`.

## 7. MCP servers

Source: [MCP](https://code.claude.com/docs/en/mcp.md#mcp-installation-scopes), [Managed MCP](https://code.claude.com/docs/en/managed-mcp.md)

| Scope | Location |
| :- | :- |
| Local | `~/.claude.json`, under `projects["<path>"].mcpServers` **[U7]** |
| Project | `.mcp.json` in the project root **[U11]** |
| User | `~/.claude.json`, under the top-level `mcpServers` |
| Plugin | `.mcp.json` in the plugin root, or inline in `plugin.json` |
| Managed | `managedMcpServers` in managed settings, or `managed-mcp.json` |

MCP "local" scope is **not** `.claude/settings.local.json`.

**Same name in several places:** managed, then local, project, user, plugin. The whole entry from the winner is used, and fields don't merge. Plugin servers are matched by URL or command instead of by name. A `managed-mcp.json` file takes exclusive control: servers from `.mcp.json`, `~/.claude.json` and plugins stop loading.

**Entry rules:**

- No `type` means stdio, which needs `command`.
- A `url` without a `type` is an error, and the server is skipped.
- Other types are `http` (alias `streamable-http`), `sse` and `ws`. They need `url`.
- `${VAR}` and `${VAR:-default}` expand in `command`, `args`, `env`, `url` and `headers`.
- Reserved names such as `workspace`, `claude-in-chrome` and `computer-use` are skipped.

**A defined server may still be off:**

- `disabledMcpServers`, per project in `~/.claude.json`
- `disabledMcpjsonServers` in any settings file, for `.mcp.json` servers
- `deniedMcpServers` and `allowedMcpServers`
- `.mcp.json` servers that haven't been approved yet. Approval can come from `enabledMcpjsonServers` or `enableAllProjectMcpServers`

## 8. Agents

Source: [Subagents](https://code.claude.com/docs/en/sub-agents.md#choose-the-subagent-scope)

| Priority | Location |
| :- | :- |
| 1 | `.claude/agents/` in the managed system directory |
| 2 | `--agents` flag (not visible to us) |
| 3 | `.claude/agents/`, in the start directory and each parent up to the repository root. The closest wins |
| 4 | `~/.claude/agents/` |
| 5 | Plugin `agents/`, named `plugin:agent`, so normally no clash |

- All of these are scanned recursively. Identity comes from the `name` field, not the file name.
- Two files with the same name under the same `agents` directory: only one loads, and the docs don't say which **[U8]**.

**Required:** `name` and `description`.

| Problem | Result |
| :- | :- |
| No `name`, or `---` isn't on line 1 | Treated as documentation and skipped. Not an error |
| `name` but no `description` | Skipped |
| `name` starts with `-`, contains `:` or is over 256 characters | Skipped |
| YAML doesn't parse | Skipped |
| Unknown field | Ignored |

**Known fields:** `name` `description` `tools` `disallowedTools` `model` `permissionMode` `maxTurns` `autoCompactWindow` `skills` `mcpServers` `hooks` `memory` `background` `effort` `isolation` `color` `initialPrompt` `omitClaudeMd` `experimental`

**`tools` and `disallowedTools`:** a comma-separated line or a YAML list. `mcp__<server>__*` names every tool of a server. No subagent gets `AskUserQuestion`, `EnterPlanMode`, `ScheduleWakeup`, `Workflow` and a few others, even when listed ([source](https://code.claude.com/docs/en/sub-agents.md#available-tools)), so Config Studio for Claude Code doesn't suggest them.

## 9. Skills

Source: [Skills](https://code.claude.com/docs/en/skills.md#choose-where-skills-load)

| Location | Path |
| :- | :- |
| Enterprise | `.claude/skills/<name>/SKILL.md` in the managed system directory |
| Personal | `~/.claude/skills/<name>/SKILL.md` |
| Project | `.claude/skills/<name>/SKILL.md`, in the start directory and each parent up to the repository root |
| Nested | In a subfolder. Loads once Claude works on files there |
| Plugin | `<plugin>/skills/<name>/SKILL.md`, as `/plugin:name` |

**Which one wins: enterprise, then personal, then project.** This is the opposite of agents, where project beats user.

- A skill beats a command file with the same name.
- A nested skill doesn't replace a root skill. Both load.
- Plugin skills are namespaced, so they don't clash.
- Either the folder name or the frontmatter `name` can run a skill. `name` applies only if no other command uses it **[U9]**.
- Folders named `synced` or `anthropic-skills` are reserved and don't load.

**No field is required.** `description` is recommended. If the YAML doesn't parse, the skill still loads with no fields set. Unknown fields are ignored.

**Known fields:** `name` `description` `when_to_use` `argument-hint` `arguments` `disable-model-invocation` `user-invocable` `allowed-tools` `disallowed-tools` `model` `effort` `context` `agent` `background` `hooks` `paths` `shell` `metadata` `license` `compatibility`

`skillOverrides` in settings can hide a skill without touching its file.

## 10. Commands

Source: [Skills](https://code.claude.com/docs/en/skills.md#how-a-skill-gets-its-command-name)

- `.claude/commands/*.md` and `~/.claude/commands/*.md`. This is the older format and still works.
- The name is the file name. Subfolders become prefixes: `frontend/component.md` is `/frontend:component`.
- Frontmatter fields are the skill fields, without `name` and `paths`.
- The same name in user and project scope is assumed to follow the skill order, so personal wins **[U10]**.

## 11. CLAUDE.md, rules and AGENTS.md

Source: [Memory](https://code.claude.com/docs/en/memory.md#choose-where-to-put-claude-md-files)

These files **add up**. None overrides another. Load order:

1. Managed `CLAUDE.md` in the system directory, and the managed `claudeMd` key
2. `~/.claude/CLAUDE.md` and `~/.claude/rules/**/*.md`
3. From the highest parent folder down to the start directory: `CLAUDE.md` or `.claude/CLAUDE.md`, then `CLAUDE.local.md`. The filesystem root is skipped. The walk doesn't stop at the repository root
4. Project `.claude/rules/**/*.md`

Files in subfolders load only when Claude works there. Rules with a `paths` field load only for matching files, and `paths` is the only field read from a rule.

- **Imports:** `@path` pulls in another file, up to four levels deep. Relative paths resolve from the importing file. Code spans and blocks are ignored.
- **`claudeMdExcludes`:** skips files by absolute path or glob. It can't exclude the managed file.
- **`AGENTS.md`** (2.1.277 and later): read by default only when there is no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the start directory or above. The "Project instructions" setting changes this.

## 12. Workspace trust in Claude Code

Source: [Project allow rules and workspace trust](https://code.claude.com/docs/en/permissions.md#project-allow-rules-and-workspace-trust)

This is Claude Code's own trust, separate from VS Code's. It is stored in `~/.claude.json` as `projects["<path>"].hasTrustDialogAccepted`, keyed on the repository root, or on the start directory outside a repository.

Until a folder is trusted, its project `permissions.allow`, `permissions.additionalDirectories`, `extraKnownMarketplaces` and most `env` values don't apply. `deny` and `ask` do. A local settings file tracked by git is treated like a project file.

## 13. Where secrets can appear

This list is our own judgement, based on the formats above. Mask all of these in the UI:

- `env` values in settings files, MCP servers and `managed-mcp.json`
- `headers` values in MCP servers and HTTP hooks
- MCP `args`, which often carry tokens
- User info and query strings in any URL
- Hook `command` and `args`, and helper commands such as `apiKeyHelper`, when they contain something that looks like a token
- `pluginConfigs` values
- `sandbox.credentials`
- Everything in `~/.claude.json` outside the few keys we need. It holds account details

Parser errors can also leak. YAML parsers often quote the source line in the message.

## 14. Unconfirmed

| # | Question | What we do |
| :- | :- | :- |
| U1 | The docs say `CLAUDE_CONFIG_DIR` moves settings, history, plugins and `.claude.json`. They don't name agents, skills, commands, rules or `CLAUDE.md` | Assume it moves everything under `~/.claude` |
| U4 | The format of `remote-settings.json`. The docs call it a cached copy of the server settings | Accept a plain settings object only. Otherwise show it as "present, not read" |
| U5 | No official test for "this deny covers that allow" | Report only provable cases. Stay quiet if a `!` rule could apply |
| U6 | No official way to find a script inside a shell command | Check only clear paths. Skip anything with unresolved variables, pipes or substitutions |
| U7 | How project paths are written as keys in `~/.claude.json` on Windows: slashes, drive-letter case, worktrees | Normalise slashes, and compare without case on Windows |
| U8 | Which of two same-named agents in one directory loads | Say "only one loads", don't name a winner |
| U9 | Which skill wins when a frontmatter `name` matches another skill's folder name | Report the clash, don't name a winner |
| U10 | Order between user and project commands with the same name | Say personal wins, and label it as likely |
| U11 | Whether `.mcp.json` is also looked up in parent folders | Read the start directory only |
| U12 | Which folder Claude Code uses as the start directory in a multi-root VS Code window | Treat each workspace folder as its own project |
| U14 | Whether `Read` and `Edit` path rules ignore case on Windows | Compare with case, so we report less rather than wrongly |
| U15 | Whether Claude Code accepts frontmatter that strict YAML rejects, such as `description: Use when: x` or `paths: *.ts` without quotes | Report it as invalid YAML, with the fix (add quotes) |
| U16 | Whether project commands are also looked up in parent folders, like skills | Look them up the same way as skills |
| U17 | Whether project agents are looked up in parent folders outside a git repository | Read the start directory only |
| U18 | Whether `acceptEdits` counts as `permissions.defaultMode` in project settings. The docs say yes. The SDK's filter, described as the one Claude Code uses, drops it | Show it as used, with a note |
| U19 | When a project sets `auto` or `bypassPermissions`, whether a mode from user settings applies instead, or none. The SDK's filter leaves none | Show the user value |
| U20 | The full list of `env` variables a project can't set. The docs say "they include" | Use the documented names |
| U21 | Whether hooks in agent and skill frontmatter without their required fields are skipped like those in settings files | Assume they are |

**Wrong types:** of 230 settings with a documented simple type, the SDK drops the whole file for 167 when the type is wrong. Only those are reported. [settings-types.json](../src/core/registry/settings-types.json) lists them, and `tools/settings-check/types.mjs` makes that list.

**Settled:** U2, U3 and U13, with [`resolveSettings()`](https://code.claude.com/docs/en/agent-sdk/typescript.md#resolvesettings) in the Agent SDK. It uses the same merge engine as Claude Code, but it is marked alpha. [tools/settings-check](../tools/settings-check/README.md) runs the comparison again. It covers user, project and local files, not managed ones.
