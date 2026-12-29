import type { ProviderView, Store } from '../app/store';
import { button, tell } from './dom';

/** A tool in one of these states cannot answer, so there is no point in sending. */
export const usable = (p: ProviderView) => !['missing', 'bad-setting', 'signed-out'].includes(p.state);

const SHORT: Partial<Record<ProviderView['state'], string>> = {
  missing: 'not found', 'bad-setting': 'check settings', 'signed-out': 'needs sign-in', broken: 'does not start', checking: 'checking',
};
export const label = (p: ProviderView) => SHORT[p.state] ? `${p.name} (${SHORT[p.state]})` : p.name;

export const LIMITS = 'It may use services connected to your account, and it has no setting to prevent that.';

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
  if (p.state === 'missing') actions.createEl('a', { text: `Get ${p.name}`, href: p.installUrl, attr: { target: '_blank', rel: 'noopener noreferrer' } });
  button(actions, { text: 'Check again', run: () => { void store.checkProvider(p.id); } });
}
