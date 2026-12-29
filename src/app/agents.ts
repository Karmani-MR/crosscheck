import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { CHANGE_SCHEMA, type Control, type Entry, type FileGate, type Grant, type Preview, type Receipt, type RecoveryControl } from '../agent-files';
import { codex } from '../providers/codex';
import { isModelName, type Outcome } from '../providers/types';
import type { RunInput } from '../runtime/run';
import { AgentLog, readFile, saveFile, type SavedRun } from './agent-log';
import { agentText } from './agent-packet';
import type { AgentChange, AgentDraft, AgentRun, Agents, AgentsView, Plan } from './agents-contract';
import type { Result } from './store';

const RUN_SECONDS = 600;
const LONGEST = { name: 60, job: 300, instructions: 20000, task: 20000 };
const CLOSED = 'Crosscheck is closing.';
const OFF = 'Turn agents on in the settings first.';

/** What agents need from the rest of the app. */
export interface Around {
  /** A private folder on this computer, for the agents, the log and the history. Throws when there can be none. Without `make`, an empty text if it is not there. */
  folder(make: boolean): string;
  gate(history: string): FileGate;
  /** The path set for Codex, or an empty text. */
  tool(): string;
  ask(input: Omit<RunInput, 'provider'> & { provider: typeof codex }): Promise<Outcome>;
  tree(): { folders: string[]; notes: string[] };
  closed(): boolean;
}

/** `revision` is new after every change but turning it on or off. `tool` is the path set for Codex when it was saved. */
interface Agent { id: string; revision: string; name: string; job: string; instructions: string; model: string; enabled: boolean; tool: string; grants: Grant[] }
interface Job { agent: Agent; task: string; text: string; preview: Preview }
interface Active { run: SavedRun; job: Job; control: AbortController; activity: string; written: string[] }

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });
const why = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Runs one agent at a time: Codex gets a text and gives back a list of changes, and the file gate alone touches the notes.
 * Codex runs exactly as for a chat, with its tools off, in an empty folder.
 */
export class AgentRuns implements Agents {
  private on = false;
  private agents: Agent[] = [];
  // Unlike the revision used for approvals, a form must notice even an on/off change.
  private saves = new Map<string, number>();
  /** The file with the agents and the switch, once it was read. Not local storage: that reaches the disk seconds later, so a crash could give back a folder the user just took away. */
  private file = '';
  private gate?: FileGate;
  private log?: AgentLog;
  private runs: SavedRun[] = [];
  private receipts = new Map<string, Receipt>();
  /** Only a plan made here can be run, and only once. */
  private plans = new WeakMap<Plan, Job>();
  private active?: Active;
  /** Set while an approval or an undo is under way. */
  private acting?: AbortController;
  /** Set while an AI writes a draft of an agent. */
  private drafting?: AbortController;
  private problem = '';
  private logProblem = '';
  private listeners = new Set<() => void>();
  private view!: AgentsView;

  constructor(private around: Around) { this.refresh(); }

  /** Call when the vault and the other plugins are loaded: the gate asks where templates are. */
  start() {
    try {
      const folder = this.around.folder(false);
      if (folder) this.on = this.read(folder);
    } catch (error) { this.problem = why(error); }
    if (this.on) this.open();
    // Not saved as off, so the next start tries again.
    if (this.problem) this.on = false;
    this.emit();
  }

  get() { return this.view; }
  /** Something it asks `around` for is different now, such as the path of Codex. */
  changed() { this.emit(); }
  subscribe(changed: () => void) { this.listeners.add(changed); return () => { this.listeners.delete(changed); }; }

  turnOn(on: boolean): Result {
    if (this.around.closed()) return no(CLOSED);
    if (on && this.on) return ok(undefined);
    this.problem = '';
    if (!on) { this.on = false; this.active?.control.abort(); this.acting?.abort(); this.drafting?.abort(); }
    else if (!this.gate) this.open();
    if (!this.problem && this.file) {
      try { this.keep(this.agents, on); this.on = on; }
      catch (error) { this.problem = `${on ? 'Agents stay off, because this could not be saved.' : 'Agents are off now, but this could not be saved, so they can be on again after a restart.'} ${why(error)}`; }
    }
    this.emit();
    return this.problem ? no(this.problem) : ok(undefined);
  }

  /** Reads the agents, and says whether they were on. */
  private read(folder: string) {
    const file = path.join(folder, 'agents.json');
    const saved = readFile(file, UNREADABLE, { on: false, agents: [] }) as { on: unknown; agents: unknown } | null;
    if (typeof saved?.on !== 'boolean' || !Array.isArray(saved.agents) || !saved.agents.every(isAgent)) throw new Error(UNREADABLE);
    this.agents = saved.agents;
    this.file = file;
    return saved.on;
  }

  /** Reads what happened before, and marks what was cut off. Nothing is resumed. */
  private open() {
    this.problem = '';
    try {
      const folder = this.around.folder(true);
      if (!this.file) this.read(folder);
      const log = new AgentLog(folder), runs = log.load();
      const gate = this.around.gate(`${folder}/history`);
      this.receipts = new Map(gate.history().map(r => [r.id, r]));
      for (const run of runs) {
        if (run.stage === 'working') run.message = 'Obsidian or Crosscheck closed before Codex answered. No notes were changed, and nothing was sent again.';
        else if (run.stage === 'changing') run.message = this.receipts.has(run.id)
          ? 'Obsidian or Crosscheck closed while notes were being changed. Nothing was resumed. Look at each change below.'
          : gate.historyProblems.some(p => p.includes(run.id)) ? 'Obsidian or Crosscheck closed while notes were being changed, and the record of the changes cannot be read. Check the notes yourself.'
          : 'Obsidian or Crosscheck closed as notes were about to be changed. There is no record of a change. Check the notes yourself.';
        else continue;
        run.stage = 'interrupted';
      }
      log.save(runs);
      Object.assign(this, { gate, log, runs });
    } catch (error) { this.problem = why(error); }
  }

  // Agents

  folders() {
    const { gate } = this;
    if (!gate) return [];
    return this.around.tree().folders.filter(path => { try { gate.bind(path); return true; } catch { return false; } }).sort();
  }

  notes(id: string) {
    const agent = this.agent(id);
    return !agent ? [] : this.around.tree().notes.filter(path => agent.grants.some(g => path.startsWith(`${g.path}/`))).sort();
  }

  saveAgent(draft: AgentDraft, id?: string): Result<string> {
    const { gate } = this, before = id === undefined ? undefined : this.agent(id);
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !gate) return no(OFF);
    if (id !== undefined && !before) return no('This agent was removed.');
    if (before && this.active?.run.agentId === id) return no('This agent is working. Stop it first.');
    const name = draft.name.trim().replace(/\s+/g, ' '), job = draft.job.trim().replace(/\s+/g, ' '), instructions = draft.instructions.trim(), model = draft.model.trim();
    if (!name) return no('Give the agent a name.');
    for (const [part, text] of Object.entries({ name, job, instructions })) {
      if (text.length > LONGEST[part as keyof typeof LONGEST]) return no(`The ${part} is too long. It can have ${LONGEST[part as keyof typeof LONGEST].toLocaleString('en')} characters.`);
    }
    if (model && !isModelName(model)) return no('That model name has characters that are not allowed.');
    if (this.agents.some(a => a.id !== id && a.name.toLowerCase() === name.toLowerCase())) return no('Another agent has this name.');
    if (!draft.folders.length) return no('Choose at least one folder.');
    if (draft.folders.length > 32) return no('Choose at most 32 folders.');
    let grants: Grant[];
    // Bound again only because the user pressed Save. A folder that was replaced is never taken over silently.
    try { grants = draft.folders.map(f => gate.bind(f.path, f.edit, f.create)); gate.preview(grants, []); }
    catch (error) { return no(why(error)); }
    const agent: Agent = { id: id ?? randomUUID(), revision: '', name, job, instructions, model, enabled: draft.enabled, tool: this.around.tool(), grants };
    const same = (a: Agent) => JSON.stringify({ ...a, revision: '', enabled: true });
    agent.revision = before && same(before) === same(agent) ? before.revision : randomUUID();
    const agents = before ? this.agents.map(a => a === before ? agent : a) : [...this.agents, agent];
    try { this.keep(agents); } catch (error) { return no(`The agent could not be saved, so nothing about it changed. ${why(error)}`); }
    this.saves.set(agent.id, (this.saves.get(agent.id) ?? 0) + 1);
    this.emit();
    return ok(agent.id);
  }

  removeAgent(id: string): Result {
    if (this.around.closed()) return no(CLOSED);
    if (this.active?.run.agentId === id) return no('This agent is working. Stop it first.');
    if (!this.agent(id)) return ok(undefined);
    try { this.keep(this.agents.filter(a => a.id !== id)); } catch (error) { return no(`The agent could not be removed. ${why(error)}`); }
    this.saves.delete(id);
    this.emit();
    return ok(undefined);
  }

  // Running

  prepare(ask: { agent: string; task: string; notes: string[] }): Result<Plan> {
    const agent = this.agent(ask.agent), task = ask.task.trim(), { gate } = this;
    if (!this.on || !gate) return no(OFF);
    if (!agent) return no('Choose an agent first.');
    const problem = this.cannot(agent);
    if (problem) return no(problem);
    if (!task) return no('Write a task first.');
    if (task.length > LONGEST.task) return no(`The task is too long. It can have ${LONGEST.task.toLocaleString('en')} characters.`);
    try {
      const preview = gate.preview(agent.grants, ask.notes);
      if (!preview.files.length && !preview.folders.length) return no(preview.skipped?.length ? `None of the chosen notes can be used. ${preview.skipped[0]!.message}` : 'Choose at least one note.');
      const text = agentText(agent, task, gate.packet(preview, this.control(agent)));
      const plan: Plan = {
        text, files: preview.files.map(({ path, edit }) => ({ path, edit })), folders: preview.folders.map(f => f.path), skipped: preview.skipped ?? [],
      };
      this.plans.set(plan, { agent, task, text, preview });
      return ok(plan);
    } catch (error) { return no(why(error)); }
  }

  run(plan: Plan): Result<string> {
    const job = this.plans.get(plan), { gate, log } = this;
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !gate || !log) return no(OFF);
    if (this.active) return no('Another agent is working. Wait for it or stop it first.');
    if (this.acting) return no('Notes are being changed. Try again in a moment.');
    if (this.drafting) return no('An AI is writing a draft of an agent. Wait for it or stop it first.');
    if (!job) return no('This text was already used. Look at the new one first.');
    this.plans.delete(plan);
    const { agent } = job, control = new AbortController();
    if (!this.allowed(agent)) return no('The agent was changed. Look at the text again.');
    try {
      // The notes are read once more, and what goes out must still be what was on screen.
      if (agentText(agent, job.task, gate.packet(job.preview, this.control(agent))) !== job.text) return no('A note was changed. Look at the text again.');
    } catch (error) { return no(`${why(error)} Look at the text again.`); }
    const run: SavedRun = { id: randomUUID(), agentId: agent.id, revision: agent.revision, agent: agent.name, task: job.task, model: agent.model, started: Date.now(), stage: 'working', message: '' };
    try { log.save([...this.runs, run]); }
    catch (error) { return no(`The run could not be recorded, so it was not started. ${why(error)}`); }
    this.runs = [...this.runs, run];
    const active: Active = { run, job, control, activity: '', written: [] };
    this.active = active;
    this.emit();
    void this.work(active, gate);
    return ok(run.id);
  }

  /** One thing at a time: no run starts while a draft is written, and no draft during a run. Turning agents off stops both. Call what it returns when the draft is done. */
  holdForDraft(control: AbortController): Result<() => void> {
    if (this.around.closed()) return no(CLOSED);
    if (!this.on) return no(OFF);
    if (this.active) return no('An agent is working. Wait for it or stop it first.');
    if (this.drafting) return no('Another draft is being written. Wait for it or stop it first.');
    this.drafting = control;
    return ok(() => { if (this.drafting === control) this.drafting = undefined; });
  }

  stop(id: string) {
    if (this.active?.run.id !== id) return;
    this.active.control.abort();
    this.emit();
  }

  private async work(active: Active, gate: FileGate) {
    const { run, job: { agent, text, preview }, control } = active;
    // Codex can name what it is doing thousands of times a second.
    let due: ReturnType<typeof setTimeout> | undefined;
    const outcome = await this.around.ask({
      provider: codex, prompt: text, schema: CHANGE_SCHEMA, model: agent.model || undefined, memory: false, file: agent.tool || undefined,
      timeoutSeconds: RUN_SECONDS, signal: control.signal,
      onEvent: event => {
        if (event.type !== 'activity') return;
        active.activity = event.label;
        due ??= setTimeout(() => { due = undefined; this.emit(); }, 200);
      },
    }).catch((error): Outcome => ({ status: 'failed', message: `Something went wrong. ${why(error)}`, partial: '', mayStillBeRunning: false }));
    clearTimeout(due);
    // The next start calls it interrupted.
    if (this.around.closed()) return;
    const end = (stage: SavedRun['stage'], message = '') => { Object.assign(run, { stage, message }); this.active = undefined; this.keepLog(); this.emit(); };
    if (control.signal.aborted) return end('stopped', 'You stopped this run. No notes were changed.');
    if (outcome.status !== 'answered') return end('failed', `${outcome.message.replace(/[^.!?]$/, '$&.')} No notes were changed.`);
    if (!this.allowed(agent)) return end('failed', 'The agent or its settings changed while it worked, so its answer was not used. No notes were changed.');
    run.stage = 'changing';
    active.activity = '';
    // Without this record a run cut off now would be taken for one that changed nothing.
    try { this.log!.save(this.runs); } catch (error) { return end('failed', `The run could not be recorded, so its answer was not used. No notes were changed. ${why(error)}`); }
    this.emit();
    try {
      const receipt = await gate.apply(preview, outcome.text, {
        ...this.control(agent, control.signal), runId: run.id, changed: path => { active.written.push(path); this.emit(); },
      });
      if (this.around.closed()) return;
      this.receipts.set(receipt.id, receipt);
      end(control.signal.aborted ? 'stopped' : 'answered');
    } catch (error) {
      if (this.around.closed()) return;
      // It can fail after it has written, for example when the history cannot be saved. Only the history says what happened.
      const known = this.reread(), happened = active.written.length > 0 || this.receipts.has(run.id) || !known;
      const stopped = control.signal.aborted;
      end(stopped ? 'stopped' : 'failed', `${stopped ? 'You stopped this run.' : why(error)} ${happened ? 'Some notes may have changed. Check them.' : 'No notes were changed.'}`);
    }
  }

  /** Asks the history again. False when it cannot be read. */
  private reread() {
    try { this.receipts = new Map(this.gate!.history().map(r => [r.id, r])); return !this.gate!.historyProblems.length; } catch { return false; }
  }

  /** True only while this very agent may still work. */
  private allowed(agent: Agent) { return this.on && !this.around.closed() && this.agents.includes(agent) && !this.cannot(agent); }
  private control(agent: Agent, signal = new AbortController().signal): Control { return { signal, authorized: () => this.allowed(agent) }; }

  /** Without looking at the disk. The gate checks the folders each time it uses them. */
  private cannot(agent: Agent) {
    return !agent.enabled ? 'This agent is turned off.'
      : agent.tool !== this.around.tool() ? 'The path set for Codex has changed. Open this agent, check it and save it again.' : '';
  }

  // After a run

  async approve(id: string, version: string, change: number, allow: string[] = []): Promise<Result> {
    return this.act(id, version, change, async (gate, receipt, signal) => {
      const run = this.runs.find(r => r.id === id), agent = run && this.agent(run.agentId);
      const problem = this.noApproval(run);
      if (problem || !agent) throw new Error(problem);
      return gate.approve(receipt, { ...this.control(agent, signal), runId: id }, [change], allow);
    }, entry => entry.state === 'applied');
  }

  leaveOut(id: string, version: string, change: number): Promise<Result> {
    return this.act(id, version, change, (gate, receipt, signal) => gate.leaveOut(receipt, { ...this.byUser(signal), runId: id }, [change]), entry => entry.state === 'left-out');
  }

  undo(id: string, version: string, { change, trash = false }: { change?: number; trash?: boolean } = {}): Promise<Result> {
    return this.act(id, version, change, (gate, receipt, signal) => {
      const recovery: RecoveryControl = { ...this.byUser(signal), runId: id, recovery: true };
      return change === undefined ? gate.undo(receipt, recovery, trash) : gate.undoEntry(receipt, recovery, change, trash);
    },
    // After a crash, a conflict means that nobody knows what is in the note.
    entry => !entry.steps.some(s => s.state === 'done' || s.state === 'undoing' || s.state === 'uncertain' || (s.state === 'conflict' && entry.state === 'interrupted')));
  }

  /** For what the user does with a finished run and needs no agent: leave out and undo. Never used to apply or approve. */
  private byUser(signal: AbortSignal): Pick<Control, 'signal' | 'authorized'> { return { signal, authorized: () => this.on && !this.around.closed() }; }

  /** One press, on the run as it was on screen. `done` says whether it did what the press asked for. */
  private async act(id: string, version: string, change: number | undefined, work: (gate: FileGate, receipt: Receipt, signal: AbortSignal) => Promise<Receipt>, done: (entry: Entry) => boolean): Promise<Result> {
    const { gate } = this, receipt = this.receipts.get(id);
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !gate) return no(OFF);
    if (this.active || this.acting) return no('Notes are being changed. Try again in a moment.');
    if (!receipt) return no('There is no record of changes for this run.');
    if (versionOf(receipt) !== version || (change !== undefined && !receipt.entries[change])) return no('This run changed just now. Look at it again.');
    const { signal } = this.acting = new AbortController();
    try {
      const after = await work(gate, receipt, signal);
      this.receipts.set(id, after);
      const failed = (change === undefined ? after.entries : [after.entries[change]!]).filter(entry => !done(entry));
      if (!failed.length) return ok(undefined);
      return no(change === undefined ? 'Not everything could be undone. Each change says why.' : failed[0]!.message ?? 'This could not be done. Check the note.');
    } catch (error) {
      this.reread();
      return no(why(error));
    } finally { this.acting = undefined; this.emit(); }
  }

  private noApproval(run?: SavedRun) {
    const agent = run && this.agent(run.agentId);
    return !agent ? 'The agent of this run was removed, so what still waits can only be left out.'
      : agent.revision !== run.revision ? 'The agent was changed after this run, so what still waits can only be left out.' : this.cannot(agent);
  }

  // Showing

  private agent(id: string) { return this.agents.find(a => a.id === id); }
  /** Throws, and changes nothing, when it cannot be saved. */
  private keep(agents: Agent[], on = this.on) { saveFile(this.file, { on, agents }); this.agents = agents; }
  /** The notes and the gate's own record are right even if this fails, so it is only said. */
  private keepLog() { try { this.log!.save(this.runs); this.logProblem = ''; } catch (error) { this.logProblem = `The list of runs could not be saved. ${why(error)}`; } }

  private emit() { this.refresh(); for (const listener of [...this.listeners]) listener(); }

  private refresh() {
    const { gate } = this;
    const named = new Set(this.runs.map(r => r.id));
    // A receipt nobody remembers is still shown, with everything it changed.
    const lost = [...this.receipts.values()].filter(r => !named.has(r.id)).map((r): SavedRun =>
      ({ id: r.id, agentId: '', revision: '', agent: 'Unknown agent', task: '', model: '', started: r.started, stage: 'answered', message: '' }));
    this.view = {
      on: this.on, problem: this.problem,
      historyProblems: [...new Set([...gate?.historyProblems ?? [], gate?.propertyProblem ?? '', this.logProblem])].filter(Boolean),
      adds: codex.adds, where: codex.where, seconds: RUN_SECONDS,
      agents: this.agents.map(({ id, name, job, instructions, model, enabled, grants, ...agent }) => ({
        id, version: this.saves.get(id) ?? 0, name, job, instructions, model, enabled, folders: grants.map(({ path, edit, create }) => ({ path, edit, create })),
        problem: this.cannot({ id, name, job, instructions, model, enabled, grants, ...agent }),
      })),
      runs: this.on ? [...this.runs, ...lost].map(run => this.show(run)).sort((a, b) => b.startedAt - a.startedAt) : [],
    };
  }

  private show(run: SavedRun): AgentRun {
    const active = this.active?.run.id === run.id ? this.active : undefined;
    const receipt = active ? undefined : this.receipts.get(run.id), entries = receipt?.entries ?? [];
    const waits = entries.some(e => e.state === 'held');
    const state: AgentRun['state'] = active ? run.stage === 'changing' ? 'changing' : 'working'
      : run.stage === 'interrupted' || entries.some(e => stateOf(e) === 'interrupted') ? 'interrupted'
      : waits ? 'needs-you' : run.stage === 'answered' ? 'done' : run.stage === 'stopped' ? 'stopped' : 'failed';
    return {
      id: run.id, agent: run.agent, task: run.task, model: run.model, startedAt: run.started, state,
      message: active ? '' : [run.message, receipt && summary(receipt, run.stage === 'stopped' && !run.message)].filter(Boolean).join(' '),
      activity: active?.activity ?? '', stopping: active?.control.signal.aborted ?? false, written: [...active?.written ?? []],
      version: receipt ? versionOf(receipt) : '', changes: entries.map(changeOf), noApproval: this.noApproval(run),
    };
  }
}

/** Kept for each receipt, as a long history is shown again several times a second. The gate gives a new object after every change. */
const versions = new WeakMap<Receipt, string>();
function versionOf(receipt: Receipt) {
  let version = versions.get(receipt);
  if (!version) versions.set(receipt, version = createHash('sha256').update(JSON.stringify(receipt)).digest('hex').slice(0, 24));
  return version;
}

/** A crash can come after a step was undone and before its change was marked so. The steps are right. */
const stateOf = ({ state, steps }: Entry) => state !== 'applied' || !steps.some(s => s.state === 'undone') ? state : steps.every(s => s.state === 'undone') ? 'undone' : 'interrupted';

function changeOf(entry: Entry): AgentChange {
  const done = entry.steps.filter(s => s.state === 'done'), pathOf = (s: Entry['steps'][number]) => `${s.grant.path}/${s.name}`;
  const canUndo = done.length > 0 && !entry.steps.some(s => s.state === 'uncertain');
  return {
    kind: entry.kind, state: stateOf(entry), reasons: [...entry.reasons], message: entry.message ?? '',
    steps: entry.steps.map(s => ({ path: pathOf(s), before: s.before?.text ?? null, after: s.after?.text ?? null, state: s.state })),
    allowProperties: [...entry.allowProperties ?? []], canUndo, trashes: canUndo ? done.filter(s => !s.before).map(pathOf) : [],
  };
}

/** Counts what the record says, and nothing else. */
function summary(receipt: Receipt, stopped: boolean) {
  const entries = receipt.entries.map(e => ({ ...e, state: stateOf(e) }));
  const count = (test: (entry: Entry) => boolean) => entries.filter(test).length;
  const applied = (...kinds: Entry['kind'][]) => count(e => e.state === 'applied' && kinds.includes(e.kind));
  const say = (n: number, one: string, many: string) => n ? n === 1 ? one : many.replace('#', String(n)) : '';
  const parts = [
    stopped ? 'You stopped this run.' : '',
    say(applied('append', 'replace'), 'Changed 1 note.', 'Changed # notes.'),
    say(applied('create'), 'Created 1 note.', 'Created # notes.'),
    say(applied('move'), 'Moved 1 note.', 'Moved # notes.'),
    say(applied('delete'), 'Moved 1 note to the trash.', 'Moved # notes to the trash.'),
    say(count(e => e.state === 'held'), '1 change waits for you.', '# changes wait for you.'),
    say(count(e => e.state === 'undone'), '1 change was undone.', '# changes were undone.'),
    say(count(e => e.state === 'left-out'), '1 change was left out.', '# changes were left out.'),
    say(count(e => e.state === 'conflict' || e.state === 'stopped'), '1 change was not finished. It says why below.', '# changes were not finished. Each says why below.'),
    say(count(e => e.state === 'interrupted' || e.steps.some(s => s.state === 'uncertain')), '1 change was cut off. Check its note.', '# changes were cut off. Check their notes.'),
  ].filter(Boolean);
  return entries.length ? parts.join(' ') : 'The agent found nothing to change.';
}

const UNREADABLE = 'The list of agents on this computer cannot be read, so agents stay off. Nothing in it was changed.';

/** The file can be damaged or changed by hand. If one agent in it is not whole, none is used. The gate checks each folder again before use. */
function isAgent(value: unknown): value is Agent {
  const a = value as Agent, text = (...all: unknown[]) => all.every(s => typeof s === 'string');
  return !!a && typeof a === 'object' && text(a.id, a.revision, a.name, a.job, a.instructions, a.model, a.tool) && !!a.id && !!a.revision && typeof a.enabled === 'boolean'
    && (!a.model || isModelName(a.model)) && Array.isArray(a.grants) && a.grants.length > 0
    && a.grants.every(g => !!g && text(g.path, g.identity) && typeof g.edit === 'boolean' && typeof g.create === 'boolean');
}
