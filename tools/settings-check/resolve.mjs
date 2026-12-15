// Runs Claude Code's own settings merge on made-up files in a temporary home folder.
// It doesn't start Claude Code. The registry is not read. A managed-settings.json on this machine is,
// so its presence is reported and its content never is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'settings-check-')));
export const home = path.join(dir, 'home');
export const configDir = path.join(home, '.claude');
export const project = path.join(dir, 'project');

// Set before the SDK loads, so it can never see the real home folder.
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  CLAUDE_CONFIG_DIR: configDir,
  DISABLE_TELEMETRY: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
});
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
const { resolveSettings } = await import('@anthropic-ai/claude-agent-sdk');

const FILES = {
  user: path.join(configDir, 'settings.json'),
  project: path.join(project, '.claude', 'settings.json'),
  local: path.join(project, '.claude', 'settings.local.json'),
};

/** Writes the files (objects, or exact text) and returns what Claude Code makes of them. */
export async function resolve(files) {
  for (const [scope, file] of Object.entries(FILES)) {
    fs.rmSync(file, { force: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (files[scope] !== undefined) fs.writeFileSync(file, typeof files[scope] === 'string' ? files[scope] : JSON.stringify(files[scope]));
  }
  const result = await resolveSettings({ cwd: project, readRegistryPolicy: () => ({ hklm: null, hkcu: null }) });
  for (const source of result.sources) {
    if (source.source === 'managed') throw new Error('This machine has managed settings, which would change the results. Stopping.');
    if (!source.path || path.relative(dir, source.path).startsWith('..') || path.isAbsolute(path.relative(dir, source.path))) {
      throw new Error('A source outside the temporary folder was read. Stopping.');
    }
  }
  return result;
}
