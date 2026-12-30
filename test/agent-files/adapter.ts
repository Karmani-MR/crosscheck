import { Plugin, parseYaml } from 'obsidian';
import { obsidianFiles } from '../../src/agent-files/obsidian';
import { openNotes } from '../../src/app/note-shelf';
import { refreshNotes, sharedNotes, startNotes } from '../../src/app/shared-notes';

// Loaded only by the disposable Obsidian harness.
export default class extends Plugin {
  excluded: string[] = [];
  version = 0;
  onload() {
    startNotes(this, {
      agents: { get: () => ({ on: false, agents: [] }), subscribe: () => () => {} },
      noteChoices: {
        bounds: () => ({ whole: true, folders: [], excluded: this.excluded, fixed: [], chats: false }),
        allowed: ai => ai === 'codex', about: () => ({}), always: () => [], version: () => this.version,
      },
    }, parseYaml, openNotes);
  }
  shared() { return sharedNotes(this.app); }
  exclude(paths: string[]) { this.excluded = paths; this.version++; refreshNotes(this.app); }
  gate(history: string) {
    return obsidianFiles(this.app, history, true, () => []);
  }
}
