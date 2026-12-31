// Shared memory in Settings: the same switches as the command, and buttons for the memory commands.
import { Setting, type App } from 'obsidian';
import { memoryControls } from './controls';
import { drawSwitches } from './switches';

export const MEMORY_EXPLAINED = 'Approved memories can go with your question to the AIs switched on here. In a new vault Codex and Claude start on; another AI follows its notes permission until you set its switch, and one you switch on gets approved memories even if it may not get notes. With review on, and always for Perplexity, you see them in the text first. Otherwise they are named above the message box before a press sends them.';

/** Draws the part at the end of `parent`. It stops listening by itself once Settings draws something else. */
export function drawMemorySettings(app: App, parent: HTMLElement) {
  const el = parent.createDiv({ attr: { 'data-cc': 'memory-settings' } });
  new Setting(el).setName('Shared memory').setHeading().setDesc(MEMORY_EXPLAINED);
  const c = memoryControls(app);
  if (!c) { el.createEl('p', { cls: 'crosscheck-faint', text: "Memory isn't ready yet. Close and open Settings again in a moment." }); return; }
  const redraw = drawSwitches(app, el.createDiv({ attr: { 'data-cc': 'memory-switches' } }), c.store, c.settings, c.save, c.notesOn, c.accept, c.current, c.binding);
  const actions = new Setting(el).setName('Memories').setDesc('Write a memory, review the ones in use, or forget one.');
  for (const [text, id] of [['Write', 'memory-write'], ['Review', 'memory-review'], ['Forget', 'memory-forget']] as const)
    actions.addButton(b => b.setButtonText(text).onClick(() => c.run(id)));
  let stop: (() => void) | undefined;
  stop = c.subscribe(() => { if (!el.isConnected) { stop?.(); stop = undefined; return; } redraw(); });
}
