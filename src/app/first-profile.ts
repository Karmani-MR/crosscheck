import { lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { privatePath } from './agent-log';

/** Run before the first device id, connector or memory book is created.
 * An inaccessible directory isn't evidence of an empty profile. */
export function firstProfile(base: string, pluginDir: string, data: unknown, local: (key: string) => unknown,
  providerIds: string[], state = privatePath(base)) {
  try {
    if (!base || !pluginDir || data !== null || !path.isAbsolute(base) || path.isAbsolute(pluginDir)
      || pluginDir.split(/[\\/]/).includes('..')) return false;
    const keys = ['device', 'own-ais', 'your-name', 'notes-choices-existed', 'notes-unsaved',
      'perplexity-chat-notes-v1', 'perplexity-chat-route-v1', ...providerIds.map(id => 'provider-' + id)];
    if (keys.some(key => local(key) != null)) return false;
    for (const file of [state, path.join(base, 'Crosscheck'), path.join(base, 'Crosscheck answers')]) {
      try { lstatSync(file); return false; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
    }
    const dir = path.join(base, pluginDir);
    if (!lstatSync(dir).isDirectory()) return false;
    const files = readdirSync(dir, { withFileTypes: true });
    return ['manifest.json', 'main.js'].every(name => files.some(f => f.name === name))
      && files.every(f => f.isFile() && ['manifest.json', 'main.js', 'styles.css'].includes(f.name));
  } catch { return false; }
}
