import { Notice } from 'obsidian';

/**
 * Stays until it is dismissed. Obsidian shows it in the window in use, which may be the settings or a popout.
 * Closing that window must not take it away.
 */
export function stay(message: () => string | DocumentFragment) {
  const { messageEl } = new Notice(message(), 0), shown = messageEl.win;
  if (shown === window) return;
  shown.addEventListener('pagehide', () => { if (messageEl.isConnected) window.setTimeout(() => stay(message), 100); }, { once: true });
}
