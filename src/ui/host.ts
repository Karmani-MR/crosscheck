import type { App, TFile } from 'obsidian';
import type { Store } from '../app/store';
import type { ProposalId, Turn } from '../page/model';
import type { Voice } from '../voice/voice';

export const ICON = 'check-check';

/** What the parts of an open page may ask of the view around them. */
export interface Host {
  app: App;
  store: Store;
  voice: Voice;
  /** The note itself, which keeps its identity when it gets a new name. */
  file: TFile | null;
  /** Follows a new name. It is never another page: a tab makes a new host for each page it shows. */
  path: string;
  /** Tells a screen reader, without moving focus. */
  say(message: string): void;
  /** Scrolls to an item or a turn and focuses it. */
  goTo(id: string): void;
  /** Focus moves on once a proposal is settled, so the next key press works. */
  settled(id: ProposalId): void;
  /** Opens or folds something without moving what was clicked, so that a second click lands on the same thing. */
  holdStill(change: () => void): void;
  /** Puts a question back in the composer. Never sends it. */
  askAgain(question: string): void;
  /** Reads an answer aloud, for as long as this view can be seen. False if this computer has no voice. */
  read(turn: Turn): Promise<boolean>;
  /** Whether this turn, or any turn of this chat, is being read aloud. */
  isReading(turn?: string): boolean;
}
