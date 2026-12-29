import { Plugin } from 'obsidian';
import { LiveStore } from './app/live-store';
import { registerUi } from './ui';

export default class CrosscheckPlugin extends Plugin {
  store!: LiveStore;

  async onload() {
    this.store = new LiveStore(this);
    if (await this.store.start()) registerUi(this, this.store, this.store.agents, undefined, this.store.drafter);
  }
}
