import type { OrphanRun, Store } from '../app/store';
import { button } from './dom';

/** Runs whose question is no longer on a page. Without this there would be nothing left on screen to stop them with. */
export function drawOrphans(parent: HTMLElement, orphans: OrphanRun[], store: Store) {
  for (const { id, title, provider, stopping } of orphans) {
    const row = parent.createDiv({ cls: 'crosscheck-orphan', attr: { 'data-orphan': id } });
    row.createSpan({ cls: 'crosscheck-ring', attr: { 'aria-hidden': 'true' } });
    const words = row.createDiv();
    words.createDiv({ text: stopping ? `Stopping ${provider}` : `${provider} is still working on a question that is no longer on its page: ${title}` });
    if (!stopping) words.createDiv({ cls: 'crosscheck-faint', text: 'If it answers, the answer goes into a new note.' });
    const stop = button(row, { text: 'Stop', run: () => store.stopOrphan(id) });
    stop.dataset.cc = 'stop-orphan';
    stop.disabled = stopping;
  }
}
