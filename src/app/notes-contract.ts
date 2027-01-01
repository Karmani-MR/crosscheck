import type { Connector, Kept, Refusal } from '../context/contract';
import type { Question } from '../context/gate';
import type { Choice, Marked } from './note-rules';
import type { Result } from './store';

export type { Choice, Marked, Question };

/** Everything the UI may know or do about notes that can go to an AI. Nothing here hands out the connector itself, because it can be another one after a reload. */
export interface Notes extends Pick<Connector, 'mayRead' | 'find' | 'open' | 'openForUser' | 'standing' | 'checking' | 'pack'> {
  /**
   * `ready`: false while Obsidian still loads the vault. `problem`: why no notes are used at all, as a sentence. `cut`: more notes were marked than are allowed.
   * `guarded`: what stays out besides his own exclusions.
   */
  get(): { choice: Choice; always: Marked[]; ready: boolean; problem: string; cut: boolean; guarded: string[]; cleared: string;
    /** Settings only: checked switches while access is closed. Use permission() for actual access. */
    pendingAis?: string[]; recoveryWarning?: string };
  /** The exclusions he has to look at, as of now, also while notes are off. It answers at once. */
  questions(): Question[];
  subscribe(changed: () => void): () => void;
  /** Another one after each change of what may be used or who may get it, also one that was taken back. */
  version(): number;
  /** Eligibility only. The caller separately verifies a fresh install or an
   * explicit setup request. Unconfigured notes alone do not prove freshness. */
  wholeVaultOffer?(): string | undefined;
  enableWholeVault?(shown: string): Result<void>;
  choose(change: Partial<Choice>): Result<void>;
  startAgain(): Result<void>;
  retryLoad(): Result<void>;
  saveAgain(shown?: readonly string[]): Result<void>;
  acknowledgeNone(): Result<void>;
  keepExclusions(): Result<void>;
  /**
   * The three ways to end a question; nothing else does, and no change of the list. Each takes the question as it was on the screen. True once it is saved.
   * False if there is still something to answer, so the question has to be drawn again from `questions()`. An error says that it was not saved, and the question stays.
   */
  /** "It is right as it is now." */
  confirm(question: Question): Promise<Result<boolean>>;
  /** "The new places instead": writes them into the list and then ends the question. With `unknown` it only adds them, and that is always false. */
  correct(question: Question): Promise<Result<boolean>>;
  /** "I give this exclusion up", after a warning: takes it out of the list and ends the question. */
  giveUp(question: Question): Promise<Result<boolean>>;
  /** 'never': not in this version, whatever he chooses. */
  permission(ai: string): 'on' | 'off' | 'never';
  /** Why it is 'never', as a sentence. */
  never(ai: string, model?: string): string;
  allow(ai: string, on: boolean): Result<void>;
  /** Bind a single confirmation to the recipient at warning open. */
  reviewPerplexityNotes?(): (() => Result<void>) | undefined;
  mark(path: string, print: string): Result<void>;
  unmark(path: string): Result<void>;
  removed(chat: string): string[];
  setRemoved(chat: string, paths: string[]): Result<void>;
  /** Only used to tell notes about him from notes about others. It stays on this computer and is never sent. */
  name(): string;
  setName(name: string): void;
  /** For the pickers. Names only, and only for the screen. */
  tree(): { folders: string[]; notes: string[] };
  /** Empty if everything in the list may still go. Otherwise the sentence that says why not. Reads nothing. */
  refused(ai: string, model: string, kept: Kept[]): string;
  /** What changed, as a sentence for the screen. */
  words(changed: { path: string; why: Refusal | 'changed' }[], ai: string): string;
}
