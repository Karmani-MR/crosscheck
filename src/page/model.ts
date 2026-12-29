/**
 * A Markdown board and its verified JSON turn records. See docs/PAGE_FORMAT.md.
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
  /** Exact wording from the record. Draw as plain text, never Markdown. */
  quoted?: boolean;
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
  /** The index records an objection, but its record cannot be read. */
  unread?: boolean;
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
  /** For a challenge, 'accepted' means reopened and 'rejected' means kept or dismissed. */
  state: 'pending' | 'accepted' | 'rejected';
  /** The challenged decision is gone or reopened. Derived on each read. */
  noDecision?: boolean;
  /** A damaged ID could still belong to the challenged decision. */
  repairIds?: boolean;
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
  /** SHA-256 digest followed by .json, never a path. */
  file?: string;
  /** Not on this device. Never send or act on a missing or damaged turn. */
  missing?: boolean;
  /** Record found but unreadable, invalid, or mismatched with its index. */
  damaged?: boolean;
  /** Why there is no answer. */
  message?: string;
  proposals: Proposal[];
  run?: RunMark;
}

export interface Page {
  /** Repair suggestions for hand-edited lines. The rest of the board is readable. */
  problems?: string[];
  title: string;
  goal: string;
  titleQuoted?: boolean;
  goalQuoted?: boolean;
  sample: boolean;
  decisions: Decision[];
  questions: Question[];
  next: Next[];
  turns: Turn[];
}
