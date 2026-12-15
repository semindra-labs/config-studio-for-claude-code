// Bundles the extension into one file, so the .vsix needs no node_modules.
const esbuild = require('esbuild');

esbuild
  .build({
    entryPoints: ['src/extension/extension.ts'],
    outfile: 'dist/extension.js',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['vscode'],
    // jsonc-parser's CommonJS build can't be bundled; its ES module build can.
    mainFields: ['module', 'main'],
    sourcemap: 'linked',
    logLevel: 'info',
  })
  .catch(() => process.exit(1));
