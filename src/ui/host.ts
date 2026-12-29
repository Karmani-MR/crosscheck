import type { App } from 'obsidian';
import type { Store } from '../app/store';
import type { ProposalId } from '../page/model';

export const ICON = 'check-check';

/** What the parts of an open page may ask of the view around them. */
export interface Host {
  app: App;
  store: Store;
  /** Follows a new name. It is never another page: a tab makes a new host for each page it shows. */
  path: string;
  /** Tells a screen reader, without moving focus. */
  say(message: string): void;
  /** Scrolls to an item or a turn and focuses it. */
  goTo(id: string): void;
  /** Focus moves on once a proposal is settled, so the next key press works. */
  settled(id: ProposalId): void;
  /** Puts a question back in the composer. Never sends it. */
  askAgain(question: string): void;
}
