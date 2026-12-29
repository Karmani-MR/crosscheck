/**
 * A page, as read from Markdown. The Markdown is the only source of truth:
 * nothing here is ever written back whole. See docs/PAGE_FORMAT.md.
 */
export type DecisionId = `d${number}`;
export type QuestionId = `q${number}`;
export type NextId = `n${number}`;
export type TurnId = `t${number}`;
export type ProposalId = `p${number}`;
export type ItemId = DecisionId | QuestionId | NextId;

interface Item<Id extends ItemId> {
  /** Null when someone typed the line by hand and no ID has been added yet. */
  id: Id | null;
  /** One line of Markdown, without the bullet, checkbox or ID. */
  text: string;
  /** Zero-based line in the file, for "show in note". */
  line: number;
  /** The turn it was accepted from. Absent for hand-written items. */
  from?: TurnId;
  /** Items this one depends on. Only IDs that exist on the page. */
  restsOn: ItemId[];
  /** Reopened decisions it depends on, until the user says it still holds. */
  checkAgain: DecisionId[];
}

export interface Challenge {
  proposal: ProposalId;
  turn: TurnId;
  /** Provider name as written on the page. */
  by: string;
  text: string;
  /** As given by the model. Nobody checked it, and the UI must say so. */
  source?: string;
}

export interface Decision extends Item<DecisionId> {
  state: 'standing' | 'challenged' | 'reopened';
  /** Unanswered challenges. Empty unless state is 'challenged'. */
  challenges: Challenge[];
  reopenedAs?: QuestionId;
}
export interface Question extends Item<QuestionId> { state: 'open' | 'closed'; answer?: string }
export interface Next extends Item<NextId> { done: boolean }

export type ProposalKind = 'decide' | 'open' | 'close' | 'next' | 'challenge';
export interface Proposal {
  id: ProposalId;
  kind: ProposalKind;
  /** 'close' names an open question and 'challenge' a standing decision. Null for the rest. */
  target: ItemId | null;
  text: string;
  source?: string;
  restsOn: ItemId[];
  /** For a challenge, 'accepted' means reopened and 'rejected' means kept. */
  state: 'pending' | 'accepted' | 'rejected';
  /** What accepting it created or closed. */
  became?: ItemId;
}

/** 'waiting' is what the file says. Only the store knows whether a run is really alive. */
export type TurnState = 'waiting' | 'answered' | 'failed' | 'stopped' | 'interrupted' | 'pasted';

/** Written with a waiting turn, so a later start can tell a crash from a run on another computer. */
export interface RunMark { device: string; until: string }

export interface Turn {
  id: TurnId;
  /** Provider name, or where a pasted chat came from. */
  by: string;
  model?: string;
  /** Local time, "2026-12-29 09:14". */
  at: string;
  question: string;
  state: TurnState;
  /** Decoded plain text. For unfinished turns, whatever arrived. */
  reply: string;
  /** At least one stored block is damaged. Do not send this turn. */
  damaged?: boolean;
  /** Why there is no answer. */
  message?: string;
  proposals: Proposal[];
  run?: RunMark;
}

export interface Page {
  title: string;
  goal: string;
  sample: boolean;
  decisions: Decision[];
  questions: Question[];
  next: Next[];
  turns: Turn[];
}
