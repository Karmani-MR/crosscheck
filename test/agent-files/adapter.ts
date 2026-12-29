import { Plugin } from 'obsidian';
import { obsidianFiles } from '../../src/agent-files/obsidian';

// Loaded only by the disposable Obsidian harness.
export default class extends Plugin {
  gate(history: string) {
    return obsidianFiles(this.app, history, true, () => []);
  }
}
