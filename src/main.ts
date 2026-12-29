import { FileSystemAdapter, Notice, Plugin } from 'obsidian';
import { crashFile } from './app/crash-file';
import { providers } from './providers';
import type { Outcome, Provider } from './providers/types';
import { Leftovers } from './runtime/leftovers';
import { run, stopAllNow } from './runtime/run';
import { ProviderSettings } from './ui/settings';

export interface ProviderPrefs { file?: string; model?: string }

export default class CrosscheckPlugin extends Plugin {
  readonly providers = providers;
  leftovers!: Leftovers;

  async onload() {
    const adapter = this.app.vault.adapter;
    this.leftovers = new Leftovers(crashFile(this.manifest.id, adapter instanceof FileSystemAdapter ? adapter.getBasePath() : ''));
    await this.leftovers.clean();
    this.addSettingTab(new ProviderSettings(this.app, this));
    this.registerEvent(this.app.workspace.on('quit', stopAllNow));
    this.registerDomEvent(window, 'beforeunload', stopAllNow);
  }

  onunload() { stopAllNow(); }

  /** Program paths differ per computer, so they stay out of data.json, which may sync. */
  prefs(provider: Provider): ProviderPrefs {
    return (this.app.loadLocalStorage(`${this.manifest.id}-provider-${provider.id}`) as ProviderPrefs | null) ?? {};
  }

  setPrefs(provider: Provider, change: ProviderPrefs) {
    this.app.saveLocalStorage(`${this.manifest.id}-provider-${provider.id}`, { ...this.prefs(provider), ...change });
  }

  async ask(provider: Provider, prompt: string, signal?: AbortSignal): Promise<Outcome> {
    const { file, model } = this.prefs(provider);
    const outcome = await run({ provider, prompt, file, model, signal, timeoutSeconds: 120, leftovers: this.leftovers });
    if (outcome.status !== 'answered' && outcome.mayStillBeRunning) {
      new Notice(`${provider.name} may still be working in the cloud. Check the session before trying again.`);
    }
    return outcome;
  }
}
