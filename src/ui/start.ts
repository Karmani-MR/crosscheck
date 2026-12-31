import type { Store } from '../app/store';
import type { Actions } from './actions';
import { button, fill } from './dom';
import { drawOrphans } from './orphans';
import { remedy, tucked, usable } from './providers';

/** First use, and any tab without a page. Says what this is, then whether the user's tools are ready. */
export function drawStart(el: HTMLElement, store: Store, actions: Actions) {
  const { providers, pages, orphans } = store.get();
  // Open stays open when a tool changes and all of this is drawn again.
  const open = el.querySelector<HTMLDetailsElement>('.crosscheck-absent')?.open;
  fill(el, [providers, pages.length > 0, orphans], () => {
    const box = el.createDiv({ cls: 'crosscheck-start-box' });
    drawOrphans(box, orphans, store);
    box.createEl('h2', { text: 'One chat for each piece of work' });
    const steps = box.createEl('ol', { cls: 'crosscheck-steps' });
    for (const [lead, rest] of [
      ['Ask.', 'Any AI answers from the same chat, so you never explain twice.'],
      ['Settle.', 'Accept or reject the changes it proposes.'],
      ['Switch.', 'Ask a different AI. It can challenge what the first one got you to decide.'],
    ]) {
      const step = steps.createEl('li');
      step.createEl('strong', { text: lead });
      step.appendText(` ${rest}`);
    }
    const buttons = box.createDiv({ cls: 'crosscheck-actions' });
    button(buttons, { text: 'New chat', cls: 'crosscheck-main', run: event => { void actions.newChat(event.currentTarget as HTMLElement); } });
    button(buttons, { text: 'Open a sample chat', run: () => { void actions.sample(); } });
    if (pages.length) button(buttons, { text: 'Show my chats', run: () => { void actions.openList(); } });

    box.createEl('h3', { cls: 'crosscheck-heading', text: 'AI on this computer' });
    const looking = providers.some(p => p.state === 'checking');
    if (!looking && !providers.some(usable)) {
      const none = providers.every(p => p.state === 'missing') ? 'No AI tool was found.' : 'No AI tool is ready yet.';
      box.createDiv({ cls: 'crosscheck-start-note', text: `${none} The sample chat works without one. So does your own chat: copy it into any AI, then paste the answer back.` });
    }
    const absent = providers.filter(p => p.state === 'missing'), rest = tucked(box);
    rest.el.open = !!open;
    rest.set(absent, providers.length - absent.length);
    for (const p of providers) {
      const row = (p.state === 'missing' ? rest.el : box).createDiv({ cls: 'crosscheck-tool', attr: { 'data-state': p.state } });
      row.createEl('strong', { text: p.name });
      const what = row.createDiv();
      if (usable(p) && p.state !== 'broken') what.setText(p.message); else remedy(what, p, store);
    }
    box.append(rest.el);
  });
}
