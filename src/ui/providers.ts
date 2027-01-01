import type { ProviderView, Store } from '../app/store';
import { button, tell } from './dom';

/** A tool in one of these states cannot answer, so there is no point in sending. */
export const usable = (p: ProviderView) => !['missing', 'bad-setting', 'signed-out'].includes(p.state);

export const works = (p: ProviderView) => p.state === 'answered' || p.state === 'signed-in';
/** It can answer, or may once it has been looked at. */
export const mayAnswer = (p: ProviderView) => works(p) || ['unknown', 'checking', 'testing'].includes(p.state);

/** Where a chat starts when nobody chose: one that is ready, then one that was found, then one still being looked at. */
export const firstReady = (all: readonly ProviderView[]) => all.find(works) ?? all.find(p => p.state === 'unknown') ?? all.find(mayAnswer) ?? all[0];

/** Whether a default is firm enough to stay with a chat that has nothing in it yet. */
export const settled = (p: ProviderView, all: readonly ProviderView[]) => works(p) || p.state === 'unknown' && !all.some(it => it.state === 'checking');

const SHORT: Partial<Record<ProviderView['state'], string>> = {
  missing: 'not found', 'bad-setting': 'check settings', 'signed-out': 'needs sign-in', broken: 'does not start', checking: 'checking',
};
export const label = (p: ProviderView) => SHORT[p.state] ? `${p.name} (${SHORT[p.state]})` : p.name;

/** What is wrong with a tool and what to do about it. */
export function remedy(parent: HTMLElement, p: ProviderView, store: Store) {
  parent.createSpan({ text: p.message });
  const actions = parent.createDiv({ cls: 'crosscheck-actions' });
  if (p.state === 'signed-out') {
    actions.createEl('code', { cls: 'crosscheck-command', text: p.signInCommand });
    button(actions, { text: 'Copy command', run: event => {
      const pressed = event.currentTarget as HTMLElement;
      // The clipboard only takes text from the window in use, and settings may have their own.
      void actions.win.navigator.clipboard.writeText(p.signInCommand).then(() => tell(pressed, 'Command copied. Paste it into a terminal.'), () => tell(pressed, 'The clipboard is not available.'));
    } });
  }
  if (p.state === 'missing' && p.installUrl) actions.createEl('a', { text: `Get ${p.name}`, href: p.installUrl, attr: { target: '_blank', rel: 'noopener noreferrer' } });
  button(actions, { text: 'Check again', run: () => { void store.checkProvider(p.id); } });
}

/** A place for the tools that are not on this computer, closed unless there is nothing else. Its line names them. */
export function tucked(parent: HTMLElement) {
  const el = parent.createEl('details', { cls: 'crosscheck-absent' }), line = el.createEl('summary');
  return { el, set(absent: ProviderView[], others: number) {
    el.toggle(absent.length > 0);
    const text = `Not found on this computer: ${absent.map(p => p.name).join(', ')}`;
    if (!others && line.getText() !== text) el.open = true;
    line.setText(text);
  } };
}
