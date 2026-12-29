import type { ItemId, Page, ProposalId, TurnId } from '../page/model';

/**
 * Everything the UI may know or do. UI code imports this and the page model,
 * never the runtime, the providers or the vault.
 */
export interface Store {
  get(): Snapshot;
  /** Called after any change. Returns a function that unsubscribes. */
  subscribe(changed: () => void): () => void;

  /** Loads a page and keeps it current while the returned handle is open. */
  watch(path: string, changed: (view: PageView) => void): () => void;

  /** An empty chat to type into. Gives the one that is still untouched, if there is one. It is named after its first question. */
  newChat(): Promise<Result<string>>;
  createSample(): Promise<Result<string>>;
  /** Copies the note's text into a new chat's goal. The note itself is not changed. */
  startFromNote(path: string): Promise<Result<{ path: string; provider?: string }>>;

  /** Builds exactly what `send` would send. Free: nothing runs. */
  preview(ask: Ask): Promise<Result<Packet>>;
  /**
   * Resolves once the question is saved and the run has begun, not when it ends.
   * `seen` says this exact packet was on screen. Without it, a packet marked `mustShow` is refused.
   */
  send(ask: Ask & { packet: string; seen?: boolean }): Promise<Result<TurnId>>;
  stop(path: string): void;
  stopOrphan(id: string): void;

  /** For these three, `seen` is the text that was on screen under that ID. If the note says something else by now, nothing is changed. */
  settle(path: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }, seen: string): Promise<Result>;
  answerChallenge(path: string, id: ProposalId, answer: 'keep' | 'reopen', seen: string): Promise<Result<{ flagged: ItemId[] }>>;
  stillHolds(path: string, item: ItemId, seen: string): Promise<Result>;

  copyPage(path: string): Promise<Result>;
  pasteChat(path: string, input: { from: string; chat: string }): Promise<Result<TurnId>>;
  /** Opens the ordinary Markdown note, at a line if given. */
  openNote(path: string, line?: number): void;

  /** Looks for the tool and its sign-in. Costs nothing. */
  checkProvider(id: string): Promise<void>;
  /** Sends one tiny real question. Uses the user's plan, so only on a click. */
  testProvider(id: string): Promise<void>;
  /** Empty when the tool cannot list its models. The picker then takes typed names. */
  models(id: string): Promise<ModelChoice[]>;
  setProvider(id: string, change: { file?: string; model?: string }): void;
  setSettings(change: Partial<Settings>): Promise<void>;
}

/** `message` is a finished sentence, ready to show. */
export type Result<T = undefined> = { ok: true; value: T } | { ok: false; message: string };

export interface Snapshot {
  /** False until the pages have been listed. Each provider has its own "checking" state. */
  ready: boolean;
  providers: ProviderView[];
  pages: PageSummary[];
  /** Empty unless the user set a task folder. */
  tasks: TaskNote[];
  /** Runs still going although their page was deleted or replaced, or no longer holds the question. Show them with a Stop button. */
  orphans: OrphanRun[];
  settings: Settings;
}

export interface Settings {
  /** Where new pages go. */
  folder: string;
  /** Where new questions and answers are saved. Old ones are found wherever they are. */
  answers: string;
  /** Empty means off. */
  taskFolder: string;
  /** Last provider used, for new pages. */
  provider: string;
}

export interface ProviderView {
  id: string;
  name: string;
  /** 'signed-in' is not proof that it works. Only 'answered' is. */
  state: 'checking' | 'missing' | 'bad-setting' | 'signed-out' | 'broken' | 'unknown' | 'signed-in' | 'testing' | 'answered' | 'failed';
  /** One sentence to show as it is. */
  message: string;
  /** When it last really answered, in ms. */
  answeredAt?: number;
  signInCommand: string;
  installUrl: string;
  /** When false, say that it may use services connected to the user's account. */
  readOnly: boolean;
  runsIn: 'local' | 'cloud';
  /** Path typed by the user, and the model last chosen. */
  file: string;
  model: string;
}
export interface ModelChoice { id: string; name: string }

export interface PageSummary {
  path: string;
  title: string;
  sample: boolean;
  group: 'needs-you' | 'running' | 'quiet';
  /** Why it is in that group, such as "1 challenge" or "Codex is working". Empty for quiet. */
  reason: string;
  /** Last change, in ms. */
  changed: number;
}

export interface TaskNote { path: string; title: string; provider: string }

export interface PageView {
  path: string;
  /** 'unreadable': show `why` and offer the note. Nothing can be sent or pasted there until it is fixed. */
  status: 'loading' | 'ready' | 'unreadable' | 'missing';
  why: string;
  page: Page | null;
  run: LiveRun | null;
}

/** One run per page. A 'waiting' turn that is not this run is not running here. */
export interface LiveRun {
  turn: TurnId;
  provider: string;
  model: string;
  startedAt: number;
  timeoutSeconds: number;
  /** What the tool last reported, if anything. Never invented. */
  activity: string;
  stopping: boolean;
}

/** Its answer goes to a new note, never into whatever now has the page's name or file. */
export interface OrphanRun { id: string; path: string; title: string; provider: string; stopping: boolean }

export interface Ask { path: string; provider: string; model: string; question: string }

export interface Packet {
  /** The complete text that goes to the tool, instructions included. The user may edit it. */
  text: string;
  /** For a short summary line, such as "Goal, 2 decided, 1 open, last 3 turns". */
  parts: { label: string; characters: number }[];
  /** Turns left out to keep it short. Say so when it is not zero. */
  omittedTurns: number;
  /** Turns whose file was changed and can't be trusted. Never sent. */
  damagedTurns: number;
  /** Turns whose file isn't on this device yet. Never sent. */
  missingTurns: number;
  /** The user edited the last message, or it can't be read, and this one is built from the whole page again. It must be seen before it is sent. */
  mustShow: boolean;
}
