import { PluginSettingTab, Setting, type App } from 'obsidian';
import type CrosscheckPlugin from '../main';
import type { Provider } from '../providers/types';
import { forgetShellPath } from '../runtime/locate';
import { check } from '../runtime/run';

export class ProviderSettings extends PluginSettingTab {
  private stop = new AbortController();
  constructor(app: App, private owner: CrosscheckPlugin) { super(app, owner); }

  display() {
    this.stop.abort();
    this.stop = new AbortController();
    this.containerEl.empty();
    for (const provider of this.owner.providers) this.row(provider, this.stop.signal);
  }

  hide() { this.stop.abort(); }

  private row(provider: Provider, signal: AbortSignal) {
    const setting = new Setting(this.containerEl).setName(provider.name);
    setting.settingEl.addClass('crosscheck-provider');
    setting.settingEl.dataset.provider = provider.id;
    const show = (state: string, message: string) => {
      setting.settingEl.dataset.state = state;
      setting.setDesc(message);
    };
    const refresh = async () => {
      show('checking', 'Checking...');
      const health = await check(provider, this.owner.prefs(provider).file);
      if (signal.aborted) return;
      const limits = provider.readOnly === 'enforced' ? '' : ' This tool cannot be limited to reading: it may use services connected to your account.';
      show(health.state, health.message + ('version' in health ? limits : ''));
    };
    setting.addButton(button => button.setButtonText('Check').onClick(() => { forgetShellPath(); void refresh(); }));
    setting.addButton(button => button.setButtonText('Send test question').onClick(async () => {
      button.setDisabled(true);
      show('running', 'Waiting for an answer...');
      const outcome = await this.owner.ask(provider, 'Reply with the single word: ready', signal);
      button.setDisabled(false);
      if (signal.aborted) return;
      show(outcome.status, outcome.status === 'answered' ? `Answered: ${outcome.text.slice(0, 200)}` : outcome.message);
    }));
    setting.addText(text => text.setPlaceholder('Find automatically').setValue(this.owner.prefs(provider).file ?? '')
      .onChange(value => this.owner.setPrefs(provider, { file: value.trim() })));
    setting.controlEl.querySelector('input')?.setAttribute('aria-label', `Path to ${provider.name}`);
    void refresh();
  }
}
