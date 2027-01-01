import type { Kept } from '../context/contract';
import type { Notes } from './notes-contract';
import type { HiddenKind } from '../hidden';
import type { ItemId, Page, ProposalId, TurnId } from '../page/model';
import type { OwnSetup } from '../providers/own';
import type { OrganizationAction, OrganizationPreview } from '../agent-files/organize';
import type { WebSearchMcp } from '../web-search';

export type { OrganizationPreview };

export type { OwnSetup };
export const TEST_PROMPT = 'Reply with the single word: ready';

/**
 * Everything the UI may know or do. UI code imports this and the page model,
 * never the runtime or the vault, and from the providers only the starting points.
 */
export interface Store {
  contextOffer?(): string | undefined;
  enableContext?(shown: string): Promise<Result<void>>;
  readonly contextNotice?: string;
  /** Missing where notes cannot be used at all. */
  readonly notes?: Notes;
  get(): Snapshot;
  /** Local changes to notes, one approved at a time. Missing where notes cannot be changed. */
  readonly organizing?: Organizing;
  /** A web search control of its own. It is off until it is given a service, and reads nothing from the vault or chats. */
  webSearch?(): WebSearchMcp;
  /** Whether memories go to this AI and model, as one sentence for him. Empty when there are no memories. Never sent. */
  memoryNote?(ai: string, model: string): string;
  /** Called after any change. Returns a function that unsubscribes. */
  subscribe(changed: () => void): () => void;

  /** Loads a page and keeps it current while the returned handle is open. */
  watch(path: string, changed: (view: PageView) => void): () => void;

  /** An empty chat to type into. Gives the one that is still untouched, if there is one. It is named after its first question. */
  newChat(): Promise<Result<string>>;
  createSample(): Promise<Result<string>>;
  /** Copies the note's text into a new chat's goal. The note itself is not changed. */
  startFromNote(path: string): Promise<Result<{ path: string; provider?: string }>>;

  /** Who would get this question now, and how. Undefined if there is no such AI any more. */
  recipient(ask: Pick<Ask, 'provider' | 'model'>): Recipient | undefined;
  /** Builds exactly what `send` would send. Free: nothing runs. */
  preview(ask: Ask): Promise<Result<Packet>>;
  /** The exact text handed to the AI for this turn. Kept only while Obsidian runs, never written to disk. */
  sentText?(path: string, turn: { id: TurnId; at: string; question: string }): string | undefined;
  /**
   * Resolves once the question is saved and the run has begun, not when it ends.
   * `seen` says this exact packet was on screen. Without it, a packet marked `mustShow` is refused.
   * `chips` says he pressed Send on the line naming what goes, without the text. It is not `seen`: it covers notes and memories, never a packet that has to be shown.
   * `flagged: false` says the packet on screen was not marked `mustShow`, so a mark that came after it refuses the send.
   * `to` is who was set at the press on Send. Nobody else gets it, and nobody at all once the settings say something else.
   */
  send(ask: Ask & { packet: string; seen?: boolean; chips?: boolean; flagged?: boolean }, to: Recipient): Promise<Result<TurnId>>;
  stop(path: string): void;
  stopOrphan(id: string): void;

  /** For these three, `seen` is the text that was on screen under that ID. If the note says something else by now, nothing is changed. */
  settle(path: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }, seen: string, about: string): Promise<Result>;
  answerChallenge(path: string, id: ProposalId, answer: 'keep' | 'reopen', seen: string, about: string): Promise<Result<{ flagged: ItemId[] }>>;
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
  setProvider(id: string, change: { file?: string; model?: string; memory?: boolean }): void;
  /** Adds an AI, or changes the one with this ID. It is kept on this computer only. */
  /** Whether Obsidian can keep a key encrypted on this computer. */
  readonly keysAreSafe: boolean;
  saveOwn(setup: OwnSetup, model: string, id?: string): Promise<Result<string>>;
  /** Old answers keep its name. Refused while it is answering. */
  removeOwn(id: string): Result | Promise<Result>;
  setSettings(change: Partial<Settings>): Promise<void>;
}

/** `message` is a finished sentence, ready to show. */
export type Result<T = undefined> = { ok: true; value: T } | { ok: false; message: string };

export interface Organizing {
  readonly ai?: OrganizeSuggest;
  /** The notes and folders that may be changed, for his own picker. */
  choices(): Result<{ notes: string[]; folders: string[] }>;
  /** Whether a move into this folder would make it: nothing on the disk has its name now. */
  isNew(folder: string): boolean;
  /** Builds the change and shows nothing to anyone else. `value`: the folder, new name, tag or other note. */
  propose(change: { kind: OrganizationAction['kind']; note: string; value: string }): Result<OrganizeProposal>;
}
export interface Suggestion { kind: OrganizationAction['kind']; note: string; value: string }
export interface SuggestPlan {
  name: string; where: string; adds: string; limits: string; model: string;
  /** The complete text that is sent. */
  text: string;
  notes: readonly string[]; folders: readonly string[];
  /** Notes of the chosen place whose names stay here. */
  left: number;
  /** His words or a name look like a password or key: one press does not send. */
  secret: boolean;
}
/** Asking an AI for suggestions. It only gets names, and only gives back suggestions. */
export interface OrganizeSuggest {
  ais(): { id: string; name: string }[];
  /** Sends nothing. `folder` limits the names to one folder. */
  prepare(ask: { provider: string; wish: string; folder: string }): Result<SuggestPlan>;
  /** Only for the very plan that was shown, and once. */
  send(plan: SuggestPlan, control: AbortController): Promise<Result<Suggestion[]>>;
}
export interface OrganizeProposal {
  /** Show exactly this. Only this very object can be approved. */
  view: OrganizationPreview;
  /** For a move or rename: the links that will break. `unlisted` are in notes that may not be named here. */
  links?: { total: number; unlisted: number; notes: { path: string; count: number }[] };
  /** For a move to another folder: what that means for who may read the note. */
  access?: string;
  approve(view: OrganizationPreview): Promise<Result<OrganizeDone>>;
  dismiss(): void;
}
/** `again`: nothing was written by the Undo that failed, so it can be pressed again. */
/** `shows`: whether its note names may still be listed, as exclusions stand now. */
export interface OrganizeDone { view: OrganizationPreview; shows(): boolean; /** `copies`: the folder outside the vault where Undo of a tag or link keeps the note from before it, empty if it can't be used. The value says where it went, if one was kept. `said`: what is still listed after an Undo. */
  copies: string;
  said?: string;
    /** `folder`: the one the move had made, and whether it was empty and is gone again. */
    undo(): Promise<Result<{ at: string; outside: boolean } | undefined> & { again?: boolean; folder?: { folder: string; removed: boolean } }> }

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
  /** Answers to spoken questions are read aloud unless this is on. */
  mute: boolean;
  /** Stop before each send until the text was looked at. Off: one press sends what he has permitted. */
  review: boolean;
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
  /** Both are empty for an AI the user added. */
  signInCommand: string;
  installUrl: string;
  /** Where it runs and where the text goes, without a full stop. */
  where: string;
  /** What Crosscheck cannot prevent, as a sentence. Empty when there is nothing to say. */
  limits: string;
  /** What is sent besides the text on screen, as a sentence. */
  adds: string;
  /** The memory a built-in tool keeps by itself. `off` and `on` say what each means. Without `on` it cannot be turned on. */
  memory?: { used: boolean; off: string; on?: string };
  /** 'needed': nothing is sent until there is a model name. 'none': it takes no name, so offer no field. */
  modelUse: 'default' | 'needed' | 'none';
  /** Only for an AI the user added: what they typed. */
  own?: OwnSetup;
  /** Path typed by the user, and the model last chosen. */
  file: string;
  model: string;
  /** Canonical Perplexity executable verified by a successful check, including when found on PATH. */
  resolvedFile?: string;
}
/** `group` is a heading in the list. */
export interface ModelChoice { id: string; name: string; group?: string; /** Said in the open list only. */ note?: string }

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

/** `notes`: those in the list above Send, exactly as it showed them. Without them the text says that there are none. */
export interface Ask { path: string; provider: string; model: string; question: string; notes?: Kept[]; /** The memory block in the text he saw, '' for none. Undefined: not said, so any block is checked against memory as it is now. */ memory?: string; /** Until the store has answered: why the list is not the one of the press any more, or nothing. */ still?: () => string }

/** Who gets a question and how, as it was set at one moment. The settings are only read again to see that it is still so. */
export interface Recipient {
  readonly moved?: number;
  readonly provider: string;
  readonly name: string;
  /** The model that is asked. Empty for the AI's own choice. */
  readonly model: string;
  /** The model in the settings. The question can have another one. */
  readonly set: string;
  readonly file: string;
  readonly resolvedFile?: string;
  readonly memory: boolean;
  /** Its address. */
  readonly where: string;
  readonly own?: OwnSetup;
  /** The AI itself. An added one is replaced as a whole when it is changed. */
  readonly ai: object;
}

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
  /** Characters in `text` that do not show or that turn it around, and where, such as "your question". They are sent as they are. */
  invisible: readonly HiddenAt[];
  /** The notes in `text`, and where each one stands. Not there if it holds none. */
  notes?: readonly NoteAt[];
  /** The memory block in `text`, '' when none. */
  memory?: string;
  /** How many memory blocks were cut out of earlier turns. Memory never goes again as text. */
  memoriesCut?: number;
}

/** `version` is the same only for the same note with the same text. */
export interface NoteAt { name: string; version: string; from: number; to: number }

export interface HiddenAt { place: string; kind: HiddenKind; count: number }
