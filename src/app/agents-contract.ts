import type { HiddenKind } from '../hidden';
import type { Result } from './store';

/**
 * What the screens may know and do about agents that change notes. A pilot, off until the user turns it on.
 * Every text here is shown as plain text, never as Markdown.
 */
export interface Agents {
  get(): AgentsView;
  /** Called after any change. Returns a function that unsubscribes. */
  subscribe(changed: () => void): () => void;
  /** For this vault on this computer only. Turning it off stops a run, and nothing is applied after that. Runs are shown again when it is back on. */
  turnOn(on: boolean): Result;

  /** Folders that can be chosen. The gate refuses hidden, protected and ambiguous ones. */
  folders(): string[];
  /** Notes in the folders this agent may read. */
  notes(agent: string): string[];
  /** Adds one, or changes the one with this ID. After any change but `enabled`, what still waits in its earlier runs can only be left out. Undo stays. To copy one, save its fields without an ID. */
  saveAgent(draft: AgentDraft, id?: string): Result<string>;
  /** Its runs stay in the history. */
  removeAgent(id: string): Result;

  /** Free: reads the chosen notes and builds exactly what `run` would send. Nothing runs. */
  prepare(ask: { agent: string; task: string; notes: string[] }): Result<Plan>;
  /** Only for the very plan that was on screen, and once. Refused if a note, the agent or Codex's path has changed since. One run at a time. */
  run(plan: Plan): Result<string>;
  stop(run: string): void;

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
  /** Empty: Codex's own default. */
  model: string;
  /** Subfolders are included. `create` needs `edit`. */
  folders: { path: string; edit: boolean; create: boolean }[];
  enabled: boolean;
}
export interface AgentView extends AgentDraft {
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
  /** What is sent besides `Plan.text`, and where the text goes. Show both beside Run. */
  adds: string;
  where: string;
  /** The longest a run can take. */
  seconds: number;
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
  /** Characters in `text` that do not show or that turn it around. They are sent as they are. Show this before Run. */
  readonly invisible: readonly HiddenIn[];
}

/** `path` is the note or the folder, whose name counts too, and empty for the other parts. 'role' is the agent's name and job. */
export interface HiddenIn { part: 'task' | 'instructions' | 'role' | 'folder' | 'note'; path: string; kind: HiddenKind; count: number }

export interface AgentRun {
  id: string;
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
