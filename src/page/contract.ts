import type { DecisionId, ItemId, Page, Proposal, ProposalId, ProposalKind, RunMark, TurnId } from './model';

/** What a model may send back. Every field is untrusted until `readReply` has checked it. */
export interface RawProposal {
  kind: ProposalKind;
  target: string | null;
  text: string;
  source: string | null;
  restsOn: string[];
}
export interface RawReply { reply: string; proposals: RawProposal[] }

export const MAX_PROPOSALS = 2;

/** Sent to providers whose `structure` is 'schema'. Strict mode needs every field listed as required. */
export const REPLY_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['reply', 'proposals'],
  properties: {
    reply: { type: 'string' },
    proposals: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['kind', 'target', 'text', 'source', 'restsOn'],
        properties: {
          kind: { type: 'string', enum: ['decide', 'open', 'close', 'next', 'challenge'] },
          target: { type: ['string', 'null'] },
          text: { type: 'string' },
          source: { type: ['string', 'null'] },
          restsOn: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

/** Fence language used by providers whose `structure` is 'prompt'. */
export const REPLY_FENCE = 'crosscheck';

export type CheckedProposal = Omit<Proposal, 'id' | 'state' | 'became' | 'noDecision'>;
export interface CheckedReply {
  /** Plain text. Save only through the page engine, never as live Markdown. */
  reply: string;
  /** At most MAX_PROPOSALS, each naming only IDs that exist and are in the right state. */
  proposals: CheckedProposal[];
  /** Every other proposal, in words: over the limit, or about an item that is not there or not open. Shown as text, with no buttons. */
  comments: string[];
  /** 'none' also covers a reply whose format could not be read. The reply is still shown. */
  format: 'ok' | 'none';
}

export interface NewTurn {
  by: string;
  model?: string;
  /** Local time, "2026-12-29 09:14". */
  at: string;
  question: string;
}
export type TurnResult =
  /** `model`: the exact one that answered, where it was said. It takes the place of the name the question was saved with. */
  | { state: 'answered'; answer: CheckedReply; model?: string }
  | { state: 'failed' | 'stopped' | 'interrupted'; message: string; partial: string };

export const MAX_RECORD_BYTES = 4 * 1024 * 1024;
/** A question over this is refused before it is sent, so the longest answer always fits next to it. */
export const MAX_QUESTION_BYTES = 1000 * 1000;
/** name is the digest plus .json. Write body exactly as UTF-8, no BOM. */
export interface AnswerFile { name: string; body: string }
export type Records = ReadonlyMap<string, string | null>;
export type Prepared<T> = { ok: true; before: string; text: string; value: T; record?: AnswerFile };
export type Edit<T = undefined> =
  | Prepared<T>
  /** Nothing to write. `why` is a sentence for the user. */
  | { ok: false; why: string };

export type Parsed = { names: string[] } & (
  | { ok: true; page: Page }
  /** 'not-ours' files are never written to, not even appended. */
  | { ok: false; reason: 'not-ours' | 'unreadable'; why: string });

/**
 * Pure text in, text out. No Obsidian, no clock, no randomness.
 * Prepare outside vault.process. Create and reread any returned record first.
 * Inside vault.process call apply(currentText, prepared, verifiedRecord).
 */
export interface PageEngine {
  create(input: { title: string; goal: string; date: string; sample?: boolean; from?: string }): { text: string; record?: AnswerFile };
  /** Without records, returns all required names and missing placeholders. */
  parse(text: string, records?: Records): Parsed;
  /** Refuses any change to the note snapshot or mismatch with the record read back. */
  apply<T>(text: string, edit: Prepared<T>, written?: AnswerFile): Edit<T>;
  /** For a lost or replaced page. Save the record before creating the new page. */
  rescue(page: { title: string; goal: string; date: string; from?: string }, turn: NewTurn, result: TurnResult): { text: string; record: AnswerFile; exact?: AnswerFile };
  /** Titles a chat that has its first turn and still the title it was made with. Refuses any other. */
  name(text: string, title: string): Edit;
  /** Saves the question before anything runs. Also gives hand-written items their IDs. */
  begin(text: string, turn: NewTurn, run: RunMark, records?: Records): Edit<TurnId>;
  /**
   * Refuses a missing or changed waiting turn. Save a recovery record instead.
   * `run` is what `begin` was given. It tells two questions asked in the same minute apart.
   */
  finish(text: string, id: TurnId, turn: NewTurn, result: TurnResult, run: RunMark | undefined, records: Records, waitingName?: string): Edit<{ turn: TurnId; proposals: ProposalId[] }>;
  /** Adds an outside conversation as a turn. */
  paste(text: string, turn: { from: string; at: string; chat: string }, records?: Records): Edit<TurnId>;
  /** For ordinary proposals, or to dismiss a challenge without a standing decision. */
  settle(text: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }, records: Records): Edit<ItemId | null>;
  answerChallenge(text: string, id: ProposalId, answer: 'keep' | 'reopen', records: Records): Edit<{ flagged: ItemId[] }>;
  /** The user looked at a flagged item and says it still holds. */
  stillHolds(text: string, item: ItemId): Edit;
  readReply(raw: string, page: Page): CheckedReply;
  /** Everything that depends on a decision, directly or through other items. */
  restingOn(page: Page, id: DecisionId): ItemId[];
}
