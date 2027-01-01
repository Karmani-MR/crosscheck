import { Component, type App } from 'obsidian';
import type { AgentDraft, Agents, AgentsView } from '../../app/agents-contract';
import type { Drafter } from '../../app/agent-drafter';
import type { ModelChoice, Store } from '../../app/store';
import type { Voice } from '../../voice/voice';
import type { Owned } from './owned';

/** What is open beside the list. `id` is an agent, or a run. */
export interface Place { kind: 'task' | 'new' | 'edit' | 'copy' | 'run' | 'archive'; id: string; /** For a task: go to the box for the next one. */ compose?: boolean }

/** Typed but not used yet. Kept when the tab closes, until Obsidian does. */
export interface TaskDraft {
  task: string;
  notes: string[];
  earlier?: string[];
  /** Runs started from this draft that are not over, or can still be waiting for approval to delete a chosen note. */
  pending?: { id: string; notes: string[]; task?: string }[];
}
export interface AgentDrafts { tasks: Map<string, TaskDraft[]>; forms: Map<string, FormDraft[]>; wishes: Map<string, Wish[]> }
/** What the user was about to tell an AI about an agent, and which AI he picked for it. `asked` is the last one that answered. */
export interface Wish extends Owned { provider: string; asked?: string; names?: NamesKept }
/** Which folder names in the form are not the user's own, and who has seen which. `form` is the words they belong to. */
export interface NamesKept { notHis: Set<string>; seen: Map<string, Set<string>>; form: string }
/** `base` is the AI and model the form started from, so that a switch made meanwhile is not taken back unseen. */
export interface FormDraft { version: number; fields: AgentDraft; base?: { ai?: string; model: string }; own?: object }

/** What the parts of the tab may ask of it. */
export interface Desk {
  app: App;
  agents: Agents;
  models(ai: string): Promise<ModelChoice[]>;
  drafts: AgentDrafts;
  /** What it takes to let an AI write a draft of an agent. */
  help?: { store: Store; voice: Voice; drafter: Drafter };
  /** Shows a place and puts the focus there. Without one, whatever fits best. */
  go(place?: Place): void;
  /** Tells a screen reader, without moving focus. */
  say(message: string): void;
  /** An action has appeared or moved. */
  hold(): void;
  /** Runs `work`, and holds only if it moved or changed an action, or `changed` then says so. */
  steady(work: () => void, changed?: () => boolean): void;
  /** Draws what there is now, and holds only if that moved or changed an action. */
  redraw(): void;
}

/** One place. It stays while another is shown, so nothing typed or ticked is lost. */
export abstract class Pane extends Component {
  readonly el = createDiv({ cls: 'crosscheck-pane' });
  constructor(protected readonly desk: Desk) { super(); }
  /** Only closed tabs lend a draft. Open tabs must never change what another tab will save or send. */
  protected draftFor<T>(closed: Map<string, T[]>, key: string, fresh: T, keep: () => boolean) {
    const waiting = closed.get(key) ?? [];
    closed.set(key, waiting);
    const start = JSON.stringify(fresh), draft = waiting.pop() ?? fresh;
    this.register(() => {
      if (keep() && JSON.stringify(draft) !== start) waiting.push(structuredClone(draft));
    });
    return draft;
  }
  /** May run at any time. False when what it is about is gone. */
  abstract draw(view: AgentsView): boolean;
  /** It came into view. */
  shown() { /* most need nothing */ }
  abstract focus(): void;
}
