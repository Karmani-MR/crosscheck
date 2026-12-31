import type { HiddenKind } from '../hidden';
import type { Review } from '../agent-files';
import type { Result } from './store';

/**
 * What the screens may know and do about agents that change notes. A pilot, off until the user turns it on.
 * Every text here is shown as plain text, never as Markdown.
 */
export interface Agents {
  get(): AgentsView;
  /** Called after any change. Returns a function that unsubscribes. */
  subscribe(changed: () => void): () => void;
  /** For this vault on this computer only. Turning it off stops every run, and nothing is applied after that. Runs are shown again when it is back on. */
  turnOn(on: boolean): Result;

  /** Folders that can be chosen. The gate refuses hidden, protected and ambiguous ones. */
  folders(refused?: (path: string, reason: string) => void): string[];
  /** Notes in the folders this agent may read. */
  notes(agent: string): string[];
  /** Why no note at all may go to this agent now, such as Codex not being allowed notes. Empty if notes may go. */
  notesOff(agent: string): string;
  /** Exactly the text a run sent. Empty when nothing was sent, or the run is from before Obsidian last started. */
  sentText(run: string): string;
  /**
   * Gives an agent another AI or model. Its folders, instructions and history stay, and nothing is run or sent.
   * As after any change, what still waits in its earlier runs can only be left out, and a waiting handoff is dropped.
   */
  switchAi(agent: string, to: { ai: string; model: string }): Result;
  /** Whether shared memory goes to this agent's AI, as memory words it. Empty when memory can't say. */
  memoryNote(agent: string): string;
  /** Adds one, or changes the one with this ID. After any change but `enabled`, what still waits in its earlier runs can only be left out. Undo stays. To copy one, save its fields without an ID. */
  saveAgent(draft: AgentDraft, id?: string): Result<string>;
  /** Its runs stay in the history. */
  removeAgent(id: string): Result;

  /**
   * Free: reads the chosen notes and builds exactly what `run` would send. Nothing runs. `earlier` are IDs of runs of this agent to send along.
   * Each goes only if every folder and note behind it is still there and open to this agent and to the AI.
   * One whose notes say something else now, or that took such a one along, stays out unless `addBack` has it too, with the `changed` it had on screen. That counts for this one text only.
   * `added` are left-out notes the user has looked at and added, from `Plan.skipped`, for one run only.
   * Without `earlier` nothing earlier is sent, so begin with `latest`. With no notes and no folder for new ones it can still answer, but change nothing.
   */
  prepare(ask: { agent: string; task: string; notes: string[]; earlier?: string[]; addBack?: { run: string; changed: string }[]; added?: readonly Review[] }): Result<Plan>;
  /** Before the text of a left-out note is shown, and only on the user's press. False if it is not that text any more or may not be shown: then prepare again. */
  openReview(review: Review): Promise<boolean>;
  /** The runs to send along unless the user says otherwise, newest first: the last five of this agent that may go and fit. Ask again for each new task. */
  latest(agent: string): string[];
  /** Keeps one run out of every later task, or takes it back. Nothing else about it changes. To send none with one task only, call `prepare` without `earlier`. */
  keepOut(run: string, out: boolean): Result;
  /**
   * Only for the very plan that was on screen, and once. Refused if a note, its permissions, one behind an earlier message in it, the agent or Codex's path has changed since.
   * Up to `AgentsView.most` agents work at once, one run each. Also refused while notes are being changed, and when a running agent has one of its notes to change.
   * All of that is watched until right before Codex starts. If something changed by then, nothing is sent and the run ends as 'failed', which `message` explains.
   */
  run(plan: Plan): Result<string>;
  /** Also takes away what waits to be passed from or to the agent of this run. */
  stop(run: string): void;

  /**
   * Makes the handoff of one finished run's reply to another agent, waiting for the user. Nothing is sent. Returns its ID. Only on a press of the user: no agent makes one.
   * Without `question` the reply becomes the other agent's task. With one, that is the task and the reply goes as information. `notes` and `added` are as in `prepare`.
   * Again for the same two makes a new text in its place. Refused if the other agent or its AI may not read every folder and note behind the reply, if it is out of date,
   * or if the work was passed on too often.
   * That counts handoffs only: a task the user writes starts again, also with a handed run among its earlier messages.
   * A reply that was too long to keep whole is passed cut, and the text says so.
   * Approving it is `run(handoff.plan)`: once, for exactly the text in it. Turning agents off and saving or removing either agent take it away. None survives a restart.
   */
  handoff(ask: { from: string; to: string; question?: string; notes?: string[]; added?: readonly Review[] }): Result<string>;
  cancelHandoff(id: string): void;

  /** These act on the run as it was on screen: `version` must still be the current one. `change` is an index in `changes`. `allow` are names from its `allowProperties`. */
  approve(run: string, version: string, change: number, allow?: string[]): Promise<Result>;
  /** It stays left out, also after a restart. */
  leaveOut(run: string, version: string, change: number): Promise<Result>;
  /** One change, or the whole run without `change`. Ask first when `trashes` is not empty, and then pass `trash`. */
  undo(run: string, version: string, options?: { change?: number; trash?: boolean }): Promise<Result>;
}

export interface AgentDraft {
  name: string;
  /** What it is for, in a line. It is sent with the instructions. */
  job: string;
  instructions: string;
  /** When it is to ask in its reply instead of acting. A request to the AI: it widens and enforces nothing. Absent: none. */
  ask?: string;
  /** Which AI it runs on, one of `AgentsView.ais`. Absent: Codex, or on a change the one it has. */
  ai?: string;
  /** Empty: the AI's own default. */
  model: string;
  /** Subfolders are included. `create` needs `edit`. The whole vault is `whole` with the path `.`, and neither counts without the other. */
  folders: { path: string; edit: boolean; create: boolean; whole?: true }[];
  enabled: boolean;
}
export interface AgentAi {
  readonly id: string;
  readonly name: string;
  /** What is sent besides `Plan.text`, and where the text goes. Show both beside Run. */
  readonly adds: string;
  readonly where: string;
}

export interface AgentView extends AgentDraft {
  ai: string;
  id: string;
  /** Counts successful saves while these tabs and drafts exist, including on/off changes. */
  version: number;
  /** Why it can't run now, as a sentence. Empty when it can. */
  problem: string;
}

export interface AgentsView {
  on: boolean;
  /** Why agents can't be used here, or why turning them on or off was not saved. Empty when all is well. */
  problem: string;
  /** Local history that can't be verified. Show each one. */
  historyProblems: string[];
  /** The AIs an agent can run on: only those that can be run with all their tools off. */
  ais: readonly AgentAi[];
  /** The longest a run can take. */
  seconds: number;
  /** How many agents can work at once. */
  most: number;
  agents: AgentView[];
  /** Newest first, earlier sessions included. */
  runs: AgentRun[];
  /** What waits for the user to be passed on, newest first. */
  handoffs: Handoff[];
}

export interface Handoff {
  readonly id: string;
  readonly madeAt: number;
  /** The ID of the run whose reply is passed on, and its agent. */
  readonly from: string;
  readonly fromAgentId: string;
  readonly fromAgent: string;
  /** The ID of the agent that gets it. */
  readonly to: string;
  readonly toAgent: string;
  readonly question: string;
  /** How often the work has been passed on, counting this one. */
  readonly step: number;
  /** Show `plan.text` whole: it is what goes to the AI. */
  readonly plan: Plan;
  /** Empty while the plan can be approved. Otherwise a sentence: `handoff` again gives a new text. */
  readonly problem: string;
}

export interface Plan {
  /** The complete text that goes to Codex. Show it as it is. It can't be edited. */
  readonly text: string;
  readonly files: readonly { path: string; edit: boolean; reason?: string }[];
  /** Folders where it may make new notes. */
  readonly folders: readonly string[];
  /** Chosen notes that are not included, and why. Show them before Run. */
  readonly skipped: readonly { path: string; message: string; review?: Review }[];
  /** Characters in `text` that do not show or that turn it around. They are sent as they are. Show this before Run. */
  readonly invisible: readonly HiddenIn[];
  /** 'It may change nothing.' when that is so, otherwise empty. The gate then refuses any change. */
  readonly noChanges: string;
  /** Each shared memory in `text`, word for word as sent, with where it came from. Show them all before Run. Empty when none goes. */
  readonly memories: readonly string[];
  /** Each run that was asked for in `earlier`, newest first. Show them all before Run. If any has a `reply`, say there that earlier replies can quote notes that are not chosen this time. */
  readonly earlier: readonly EarlierMessage[];
  /**
   * Recent messages that stay out by themselves and were not asked for in `earlier`, newest first, at most five. Show each with its `message`, also when `earlier` is empty.
   * Not here: ones the user keeps out, and ones that only do not fit.
   */
  readonly omitted: readonly EarlierMessage[];
}

/** One earlier run as it is in `Plan.text`: its task, its reply, and what was changed, without the text of any note. */
export interface EarlierMessage {
  readonly run: string;
  readonly startedAt: number;
  /** The first words of its task, in one line. */
  readonly task: string;
  /** False when it is not in the text. `message` says why. */
  readonly included: boolean;
  /** Its reply is in the text. */
  readonly reply: boolean;
  /** Names of the notes in its list of changes, without folders, as they are in the text. A reply can name others. */
  readonly notes: readonly string[];
  /** Characters it takes up. 0 when it is not in the text. */
  readonly size: number;
  /** Why it is not included, that it is out of date, or what was cut, as finished sentences. Empty when it is there whole and up to date. */
  readonly message: string;
  /**
   * Not empty when it is out of date, so its reply can quote words the user removed. Never show it. It stands for exactly this state of the notes: another change gives another one, and it is out again.
   * With `included: false` the user can add it back: pass this in `addBack`. With `included: true` he did. When something else keeps it out it is empty.
   */
  readonly changed: string;
  /** Where it is in `Plan.text`, for `slice`: from its first character, from the first one of what the agent said, and past its last one. Without a reply the last two are the same. Null when it is not in the text. */
  readonly at: { readonly start: number; readonly reply: number; readonly end: number } | null;
}

/** `path` is the note or the folder, whose name counts too, for 'earlier' the ID of the run, as in `Plan.earlier`, and empty for the other parts. 'role' is the agent's name and job. */
export interface HiddenIn { part: 'task' | 'instructions' | 'role' | 'folder' | 'note' | 'earlier'; path: string; kind: HiddenKind; count: number }

export interface AgentRun {
  id: string;
  /** The name of the AI it ran on. */
  readonly by: string;
  /** Stable across renames. Empty when only a receipt survives. */
  readonly agentId: string;
  /** Names as they were when it ran. */
  agent: string;
  task: string;
  model: string;
  startedAt: number;
  /**
   * 'working': Codex is thinking, no note has changed. 'changing': notes are being written.
   * 'needs-you': a change waits for Approve or Leave out. `message` says when others were skipped. 'interrupted': Obsidian closed; nothing is resumed or sent again.
   */
  state: 'working' | 'changing' | 'done' | 'needs-you' | 'stopped' | 'failed' | 'interrupted';
  /** Finished sentences, ready to show. */
  message: string;
  /** What the agent said. Empty while it works, when it said nothing, in runs from before replies, and when it could not be read, which `message` then says. It can be wrong or claim what never happened, so show it as plain text with `message` and `changes` beside it. */
  readonly reply: string;
  /** Whether this run ever changed a note, from Crosscheck's own record. 'some' also when all was undone since. 'unknown' while it changes notes, and when the record is missing or unclear. */
  readonly noteChanges: 'none' | 'some' | 'unknown';
  /** The user keeps it out of later tasks, until `keepOut(id, false)`. `prepare` leaves it out even when asked for it. */
  readonly leftOut: boolean;
  /** IDs of the earlier runs whose messages were sent along with its task, so its reply can quote them. Only these, not the ones behind them. Empty also in runs from before this was recorded. */
  readonly took: readonly string[];
  /** Set when a handoff started this run: the run it came from, and that run's agent. `task` is then the question, or else the reply that was passed, which is empty if it can't be read any more. */
  readonly handoff: { readonly run: string; readonly agent: string; readonly step: number } | null;
  /** What Codex last reported, if anything. */
  activity: string;
  /** Stop was pressed and a write already begun may still be finishing. The run is over when `state` is no longer 'working' or 'changing'. */
  stopping: boolean;
  /** Notes written so far, while it is 'changing'. */
  written: string[];
  /** Changes with each new state of `changes`. */
  version: string;
  changes: AgentChange[];
  /** Why nothing here can be approved any more, as a sentence. Empty when it can. */
  noApproval: string;
}

export interface AgentChange {
  kind: 'create' | 'append' | 'replace' | 'delete' | 'move';
  /** 'held' waits for Approve. */
  state: 'ready' | 'held' | 'applied' | 'conflict' | 'stopped' | 'undone' | 'interrupted' | 'left-out';
  /** Why it waits. */
  reasons: string[];
  message: string;
  /** Exact texts. Show every added, removed and replaced line. No `before`: a new note. No `after`: it goes away. A move has two. */
  steps: { path: string; before: string | null; after: string | null; state: 'planned' | 'writing' | 'done' | 'undoing' | 'undone' | 'conflict' | 'uncertain' }[];
  allowProperties: string[];
  canUndo: boolean;
  /** Notes that Undo of this change would move to the trash. */
  trashes: string[];
}

export const WHOLE_VAULT = 'Whole vault (all folders)';
/** A folder as it is shown. */
export const folderLabel = (path: string) => path === '.' ? 'the top of the vault' : path;
