import type { Result } from './store';

/**
 * What the screens may know and do about agents that change notes. A pilot, off until the user turns it on.
 * Every text here is shown as plain text, never as Markdown. Changes are announced through `Store.subscribe`.
 */
export interface Agents {
  get(): AgentsView;
  /** For this vault on this computer only. Turning it off stops a run, and nothing is applied after that. */
  turnOn(on: boolean): Result;

  /** Folders that can be chosen. The gate refuses hidden, protected and ambiguous ones. */
  folders(): string[];
  /** Notes in the folders this agent may read. */
  notes(agent: string): string[];
  /** Adds one, or changes the one with this ID. After a change, waiting changes of its earlier runs can no longer be approved. */
  saveAgent(draft: AgentDraft, id?: string): Result<string>;
  /** Its runs stay in the history. */
  removeAgent(id: string): Result;

  /** Free: reads the chosen notes and builds exactly what `run` would send. Nothing runs. */
  prepare(ask: { agent: string; task: string; notes: string[] }): Result<Plan>;
  /** Only for the very plan that was on screen, and once. Refused if a note, the agent or Codex's path has changed since. One run at a time. */
  run(plan: Plan): Result<string>;
  stop(run: string): void;

  /** Both act on the run as it was on screen: `version` must still be the current one. `allow` are names from `allowProperties`. */
  approve(run: string, version: string, allow?: string[]): Promise<Result>;
  /** All of a run, or one change by its index. A note the run created goes to the trash only with `trashCreated`. */
  undo(run: string, version: string, options?: { change?: number; trashCreated?: boolean }): Promise<Result>;
}

export interface AgentDraft {
  name: string;
  instructions: string;
  /** Empty: Codex's own default. */
  model: string;
  /** Subfolders are included. `create` needs `edit`. */
  folders: { path: string; edit: boolean; create: boolean }[];
}
export interface AgentView extends AgentDraft { id: string; /** Why it can't run now, as a sentence. Empty when it can. */ problem: string }

export interface AgentsView {
  on: boolean;
  /** Why agents can't be used here, as a sentence. Empty when they can. */
  problem: string;
  /** Local history that can't be verified. Show each one. */
  historyProblems: string[];
  /** What is sent besides `Plan.text`, and where the text goes. Show both beside Run. */
  adds: string;
  where: string;
  agents: AgentView[];
  /** Newest first, earlier sessions included. */
  runs: AgentRun[];
}

export interface Plan {
  /** The complete text that goes to Codex. Show it as it is. It can't be edited. */
  readonly text: string;
  readonly files: readonly { path: string; edit: boolean }[];
  /** Folders where it may make new notes. */
  readonly folders: readonly string[];
  /** Chosen notes that are not included, and why. Show them before Run. */
  readonly skipped: readonly { path: string; message: string }[];
}

export interface AgentRun {
  id: string;
  /** Names as they were when it ran. */
  agent: string;
  task: string;
  model: string;
  startedAt: number;
  /**
   * 'working': Codex is thinking, no note has changed. 'changing': notes are being written.
   * 'needs-you': something waits or was skipped. 'interrupted': Obsidian closed; nothing is resumed or sent again.
   */
  state: 'working' | 'changing' | 'done' | 'needs-you' | 'stopped' | 'failed' | 'interrupted';
  /** Finished sentences, ready to show. */
  message: string;
  /** What Codex last reported, if anything. */
  activity: string;
  stopping: boolean;
  /** Changes with each new state of `changes`. */
  version: string;
  changes: AgentChange[];
  /** Why Approve and Undo are not offered, as a sentence. Empty when they are. */
  readOnly: string;
}

export interface AgentChange {
  kind: 'create' | 'append' | 'replace' | 'delete' | 'move';
  /** 'held' waits for Approve. */
  state: 'ready' | 'held' | 'applied' | 'conflict' | 'stopped' | 'undone' | 'interrupted';
  /** Why it waits. */
  reasons: string[];
  message: string;
  /** Exact texts. Show every added, removed and replaced line. No `before`: a new note. No `after`: it goes away. A move has two. */
  steps: { path: string; before: string | null; after: string | null; state: 'planned' | 'writing' | 'done' | 'undoing' | 'undone' | 'conflict' | 'uncertain' }[];
  allowProperties: string[];
  canUndo: boolean;
}
