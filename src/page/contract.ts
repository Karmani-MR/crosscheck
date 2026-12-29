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

export type CheckedProposal = Omit<Proposal, 'id' | 'state' | 'became'>;
export interface CheckedReply {
  /** Safe to save: see "Making text inert" in docs/PAGE_FORMAT.md. */
  reply: string;
  /** At most MAX_PROPOSALS, each naming only IDs that exist and are in the right state. */
  proposals: CheckedProposal[];
  /** Challenges that named no real standing decision. Shown as text, with no buttons. */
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
  | { state: 'answered'; answer: CheckedReply }
  | { state: 'failed' | 'stopped' | 'interrupted'; message: string; partial: string };

export type Edit<T = undefined> =
  | { ok: true; text: string; value: T;
      /** 'appended': the page could not be read, so the turn was added at the end and nothing else changed. */
      how: 'edited' | 'appended' }
  /** Nothing to write. `why` is a sentence for the user. */
  | { ok: false; why: string };

export type Parsed =
  | { ok: true; page: Page }
  /** 'not-ours' files are never written to, not even appended. */
  | { ok: false; reason: 'not-ours' | 'unreadable'; why: string };

/**
 * Pure text in, text out. No Obsidian, no clock, no randomness.
 * The caller runs each edit inside `vault.process`, so `text` is always current.
 */
export interface PageEngine {
  create(input: { title: string; goal: string; date: string; sample?: boolean }): string;
  parse(text: string): Parsed;
  /** Saves the question before anything runs. Also gives hand-written items their IDs. */
  begin(text: string, turn: NewTurn, run: RunMark): Edit<TurnId>;
  /**
   * `turn` is passed again so the answer survives even if the user deleted the waiting turn.
   * `run` is what `begin` was given. It tells two questions asked in the same minute apart.
   */
  finish(text: string, id: TurnId, turn: NewTurn, result: TurnResult, run?: RunMark): Edit<{ turn: TurnId; proposals: ProposalId[] }>;
  /** Adds an outside conversation as a turn. */
  paste(text: string, turn: { from: string; at: string; chat: string }): Edit<TurnId>;
  /** For decide, open, close and next. `text` in the choice is the user's edited wording. */
  settle(text: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }): Edit<ItemId | null>;
  answerChallenge(text: string, id: ProposalId, answer: 'keep' | 'reopen'): Edit<{ flagged: ItemId[] }>;
  /** The user looked at a flagged item and says it still holds. */
  stillHolds(text: string, item: ItemId): Edit;
  readReply(raw: string, page: Page): CheckedReply;
  /** Everything that depends on a decision, directly or through other items. */
  restingOn(page: Page, id: DecisionId): ItemId[];
}
