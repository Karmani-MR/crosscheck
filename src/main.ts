import { Notice, Plugin, parseYaml } from 'obsidian';
import { openNotes } from './app/note-shelf';
import { refreshNotes, startNotes } from './app/shared-notes';
import { LiveStore } from './app/live-store';
import { recoverOrganizing } from './app/organize-host';
import { VaultNotes } from './app/notes';
import { registerUi } from './ui';
import { registerMemory } from './ui/memory/register';

export default class CrosscheckPlugin extends Plugin {
  store!: LiveStore;

  async onload() {
    this.store = new LiveStore(this);
    // First, so that a note an interrupted Undo left without its name is back before anything looks for it.
    try { for (const said of recoverOrganizing(this.app)) new Notice(said, 0); } catch { /* the records stay for the next start */ }
    // Before anything can ask for notes. Until his choices are read, nobody gets any.
    const notes = this.store.notes = new VaultNotes(this, this.store);
    this.store.noteChoices = notes.choices;
    startNotes(this, this.store, parseYaml, openNotes);
    if (!await this.store.start()) return;
    notes.start();
    // On reload the layout can already be ready before the saved choices arrive.
    refreshNotes(this.app);
    this.store.startContext();
    registerUi(this, this.store, this.store.agents, undefined, notes, this.store.drafter);
    registerMemory(this, this.store);
  }
}
