import { mergeRules, mergeSettings, type EffectiveRule, type EffectiveSetting, type SettingsLayer } from './merge';
import { SCOPE_ORDER } from './tree';
import type { ConfigLayer, ConfigSnapshot, ProjectLayer, SourceFile } from './types';

/** What a Claude Code session started in one folder would use. */
export interface Session {
  shared: ConfigLayer;
  /** undefined when no folder is open. */
  project?: ProjectLayer;
  /** Settings files that load, strongest first. */
  layers: SettingsLayer[];
  settings: EffectiveSetting[];
  rules: EffectiveRule[];
  /** Settings files that don't load. */
  skipped: SourceFile[];
}

/** One for each open folder, because each has its own project files. */
export function sessions(snapshot: ConfigSnapshot): Session[] {
  const { shared, projects } = snapshot;
  return (projects.length ? projects : [undefined]).map((project) => {
    const layers = settingsLayers(shared, project);
    const files = [...shared.files, ...(project?.files ?? [])];
    return {
      shared,
      ...(project ? { project } : {}),
      layers,
      settings: mergeSettings(layers, project?.trusted),
      rules: mergeRules(layers, project?.trusted),
      skipped: files.filter((f) => f.kind === 'settings' && f.state !== 'ok'),
    };
  });
}

export function settingsLayers(shared: ConfigLayer, project?: ProjectLayer): SettingsLayer[] {
  const usable = [...shared.files, ...(project?.files ?? [])].filter((f) => f.kind === 'settings' && f.state === 'ok' && f.content);
  return SCOPE_ORDER.flatMap((scope) => {
    const files = usable.filter((f) => f.scope === scope);
    // Managed files are listed in load order, where a later one wins. Local files are listed strongest first.
    return (scope === 'managed' ? files.reverse() : files).map((f) => ({ scope, file: f.path, doc: f.content!.reveal() }));
  });
}
