# Settings check

Compares the settings merge in `src/core/merge.ts` with the one in Claude Code, using `resolveSettings()` from the Claude Agent SDK. Run it by hand after changing the merge, or for a new Claude Code version. It isn't part of `npm test` or the extension.

```
npm install --prefix tools/settings-check --omit=optional --ignore-scripts
npm test
node tools/settings-check/compare.mjs
```

It writes made-up settings to a temporary home folder and doesn't start Claude Code. It never reads your own settings or the Windows registry. The SDK always reads the managed settings files of the machine. If there are any, the check stops, because they would change the results.

`types.mjs` finds the settings where a value of the wrong type makes Claude Code drop the whole file. It reads a local copy of the [settings reference](https://code.claude.com/docs/en/settings-reference.md), tries each setting on the SDK and writes `src/core/registry/settings-types.json`. Add `rules` at the end to also print which unusual permission rules are kept.

```
node tools/settings-check/types.mjs <settings-reference.md> [rules]
```

`--omit=optional` leaves out the Claude Code program itself, which isn't needed.
