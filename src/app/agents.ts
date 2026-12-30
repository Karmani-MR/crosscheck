import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { CHANGE_SCHEMA, parseReply, type Control, type Entry, type FileGate, type Grant, type Preview, type Receipt, type RecoveryControl } from '../agent-files';
import { countHidden, hiddenCharacters } from '../hidden';
import { codex } from '../providers/codex';
import { isModelName, type Outcome } from '../providers/types';
import type { RunInput } from '../runtime/run';
import { fingerprint, Freshness, type Seen } from './agent-fresh';
import { AgentLog, readFile, saveFile, type SavedRun } from './agent-log';
import { agentText, mayChange, type Earlier } from './agent-packet';
import type { AgentChange, AgentDraft, AgentRun, Agents, AgentsView, EarlierMessage, HiddenIn, Plan } from './agents-contract';
import type { Result } from './store';

const RUN_SECONDS = 600;
const LONGEST = { name: 60, job: 300, instructions: 20000, task: 20000 };
/** A reply is asked to be short. A longer one is kept up to here. */
const LONGEST_REPLY = 20000;
/** In characters: for the task and the reply of one earlier message each, and for all earlier messages in a text. */
const EARLIER = { part: 4000, all: 24000 };
/** How many of them go along unless the user chooses. */
const LATEST = 5;
/** In every message of a run that changed nothing, and in no other. Runs of 0.3.0 have it too, so it tells them apart. */
const UNCHANGED = 'No notes were changed';
/** Nothing here compares the task with the changes, so without a reply only this is known. */
const UNSAID = "The agent didn't say whether it finished everything.";
const CLOSED = 'Crosscheck is closing.';
const NO_ROOM = 'The history of changes on this computer has no room for this run, so it cannot start. Nothing was sent. Pick fewer notes, or make room in the history first.';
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
interface Job { agent: Agent; task: string; text: string; preview: Preview; earlier: string[]; addBack: AddBack }
/** Runs that are out of date and that the user added back, each as it was on screen. */
type AddBack = { run: string; changed: string }[];
/** One look at the disk, so nothing is read twice for one text. */
interface Look { folders: Map<string, string>; note(path: string): Seen; fresh: Freshness }
interface Active { run: SavedRun; job: Job; control: AbortController; activity: string; written: string[] }

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });
const why = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Runs one agent at a time: Codex gets a text and gives back a reply and a list of changes, and the file gate alone touches the notes.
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
    if (!on) { this.on = false; this.active?.control.abort(); this.acting?.abort(); }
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
        if (run.stage === 'working') run.message = `This run ended before its answer was saved here, for example because Obsidian closed. Your task may or may not have been sent. Nothing was sent again. ${UNCHANGED}.`;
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

  prepare(ask: { agent: string; task: string; notes: string[]; earlier?: string[]; addBack?: AddBack }): Result<Plan> {
    const agent = this.agent(ask.agent), task = ask.task.trim(), { gate } = this;
    if (!this.on || !gate) return no(OFF);
    if (!agent) return no('Choose an agent first.');
    const problem = this.cannot(agent);
    if (problem) return no(problem);
    if (!task) return no('Write a task first.');
    if (task.length > LONGEST.task) return no(`The task is too long. It can have ${LONGEST.task.toLocaleString('en')} characters.`);
    try {
      const preview = gate.preview(agent.grants, ask.notes);
      if (ask.notes.length && !preview.files.length) return no(`None of the chosen notes can be used. ${preview.skipped?.[0]?.message ?? ''}`.trim());
      if (!gate.hasRoom(preview)) return no(NO_ROOM);
      const ids = [...new Set(ask.earlier)], addBack = (ask.addBack ?? []).map(({ run, changed }) => ({ run, changed })), look = this.look(agent), earlier = this.earlier(agent, ids, addBack, look);
      if (!earlier) return no('Choose only earlier messages of this agent.');
      const { text, at } = agentText(agent, task, gate.packet(preview, this.control(agent)), earlier);
      const place = (part: HiddenIn['part'], path = '') => ({ part, path }), nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
      const plan: Plan = {
        invisible: countHidden([
          [place('task'), task], [place('instructions'), agent.instructions], [place('role'), `${agent.name}. ${agent.job}`],
          ...preview.folders.map(f => [place('folder', f.path), nameOf(f.path)] as const), ...preview.files.map(f => [place('note', f.path), `${nameOf(f.path)}\n${f.text}`] as const),
          ...earlier.texts.map(e => [place('earlier', e.run), e.body] as const).reverse(),
        ]),
        text, files: preview.files.map(({ path, edit }) => ({ path, edit })), folders: preview.folders.map(f => f.path), skipped: preview.skipped ?? [],
        noChanges: mayChange(preview) ? '' : 'It may change nothing.', 
        earlier: earlier.messages.map(m => ({ ...m, at: at.get(m.run) ?? null })), omitted: this.omitted(agent, ids, look),
      };
      this.plans.set(plan, { agent, task, text, preview, earlier: ids, addBack });
      return ok(plan);
    } catch (error) { return no(why(error)); }
  }

  run(plan: Plan): Result<string> {
    const job = this.plans.get(plan), { gate, log } = this;
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !gate || !log) return no(OFF);
    if (this.active) return no('Another agent is working. Wait for it or stop it first.');
    if (this.acting) return no('Notes are being changed. Try again in a moment.');
    if (!job) return no('This text was already used. Look at the new one first.');
    this.plans.delete(plan);
    const { agent } = job, control = new AbortController();
    let from: Origin, notes: Origin, took: string[];
    try {
      const earlier = this.recheck(job, gate);
      if (typeof earlier === 'string') return no(`${earlier} Look at the text again.`);
      took = earlier.texts.map(e => e.run);
      if (!gate.hasRoom(job.preview)) return no(NO_ROOM);
      from = this.origin(job.preview, earlier.from);
      notes = distinct([...earlier.behind, ...job.preview.files.map(({ path }) => ({ path, identity: gate.identify(agent.grants, path) }))]);
    } catch (error) { return no(`${why(error)} Look at the text again.`); }
    const run: SavedRun = { id: randomUUID(), agentId: agent.id, revision: agent.revision, agent: agent.name, task: job.task, model: agent.model, started: Date.now(), stage: 'working', message: '', from, notes,
      sent: job.preview.files.map(({ path, text }) => ({ path, print: fingerprint(text) })), took };
    try { log.ready(); log.save([...this.runs, run]); }
    catch (error) { return no(`The run could not be recorded, so it was not started. ${why(error)}`); }
    this.runs = [...this.runs, run];
    const active: Active = { run, job, control, activity: '', written: [] };
    this.active = active;
    this.emit();
    void this.work(active, gate);
    return ok(run.id);
  }

  /** Whether everything is still as it was on screen: the agent, its rights, the notes, and the notes behind each earlier message. If not, a sentence that says so. It can also throw one. */
  private recheck(job: Job, gate: FileGate) {
    const { agent, preview } = job;
    if (!this.allowed(agent)) return 'The agent was changed or turned off.';
    // Also the folders that no chosen note is in.
    gate.preview(agent.grants, [], []);
    const earlier = this.earlier(agent, job.earlier, job.addBack);
    return earlier && agentText(agent, job.task, gate.packet(preview, this.control(agent)), earlier).text === job.text ? earlier
      : `A note ${job.earlier.length ? 'or an earlier message ' : ''}was changed.`;
  }

  stop(id: string) {
    if (this.active?.run.id !== id) return;
    this.active.control.abort();
    this.emit();
  }

  private async work(active: Active, gate: FileGate) {
    const { run, job, control } = active, { agent, text, preview } = job;
    // Codex can name what it is doing thousands of times a second.
    let due: ReturnType<typeof setTimeout> | undefined;
    const outcome = await this.around.ask({
      provider: codex, prompt: text, schema: CHANGE_SCHEMA, model: agent.model || undefined, memory: false, file: agent.tool || undefined,
      timeoutSeconds: RUN_SECONDS, signal: control.signal,
      // The sign-in check before the start can take seconds.
      stillAllowed: () => {
        let problem: ReturnType<AgentRuns['recheck']>;
        try { problem = this.recheck(job, gate); } catch (error) { problem = why(error); }
        return typeof problem === 'string' ? `${problem} That was right before Codex started, so nothing was sent.` : undefined;
      },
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
    if (control.signal.aborted) return end('stopped', `You stopped this run. ${UNCHANGED}.`);
    if (outcome.status !== 'answered') return end('failed', `${outcome.message.replace(/[^.!?]$/, '$&.')} ${UNCHANGED}.`);
    if (!this.allowed(agent)) return end('failed', `The agent or its settings changed while it worked, so its answer was not used. ${UNCHANGED}.`);
    // Without a sound reply nothing in the answer is used. With one, the gate still decides on the changes alone, from the same answer.
    try {
      const reply = visible(parseReply(outcome.text));
      run.reply = cut(reply, LONGEST_REPLY);
      if (run.reply !== reply) run.replyLength = reply.length;
    } catch (error) { return end('failed', `${why(error)} ${UNCHANGED}.`); }
    run.stage = 'changing';
    active.activity = '';
    // Without this record a run cut off now would be taken for one that changed nothing.
    try { this.log!.save(this.runs); }
    catch (error) {
      delete run.reply; delete run.replyLength;
      return end('failed', `The run could not be recorded, so its answer was not used. ${UNCHANGED}. ${why(error)}`);
    }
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
      end(stopped ? 'stopped' : 'failed', `${stopped ? 'You stopped this run.' : why(error)} ${happened ? 'Some notes may have changed. Check them.' : `${UNCHANGED}.`}`);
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

  // Earlier messages

  /** What earlier runs add to a text, from how things are right now. Nothing if one of them is not a run of this agent. */
  private earlier(agent: Agent, ids: string[], addBack: AddBack, look = this.look(agent)): Earlier & { messages: Omit<EarlierMessage, 'at'>[]; from: Origin; behind: Origin } | undefined {
    const runs = this.runs.filter(r => r.agentId === agent.id && ids.includes(r.id)).sort((a, b) => b.started - a.started);
    if (runs.length !== ids.length) return undefined;
    const texts: Earlier['texts'] = [], messages: Omit<EarlierMessage, 'at'>[] = [], from: Origin = [], behind: Origin = [];
    let room = EARLIER.all, full = false;
    for (const run of runs) {
      const { problem, changed } = this.outcome(agent, run, look);
      // Only as the user saw it when he added it back. After one more change it is out again.
      if (problem && !(changed && addBack.some(a => a.run === run.id && a.changed === changed))) { messages.push(leftOut(run, problem, changed)); continue; }
      const { body, reply, notes, cuts } = this.retell(run);
      // No older one jumps the queue, so what the agent gets has no hidden gap.
      if (full ||= body.length > room) { messages.push(leftOut(run, `earlier messages can have ${EARLIER.all.toLocaleString('en')} characters together. Leave out a newer one to make room.`)); continue; }
      room -= body.length;
      from.push(...run.from!);
      behind.push(...run.notes!);
      texts.unshift({ run: run.id, date: minute(run.started), body, reply });
      messages.push({ ...named(run), included: true, reply: !!run.reply, notes, size: body.length, changed, message: [problem && `You added it back. ${problem}`, ...cuts].filter(Boolean).join(' ') });
    }
    return { texts, left: messages.filter(m => !m.included).length, messages, from, behind };
  }

  /** The recent ones that stay out by themselves. The user has to learn of them without looking for them. */
  private omitted(agent: Agent, asked: string[], look: Look): EarlierMessage[] {
    const omitted: EarlierMessage[] = [];
    let good = 0;
    for (const run of this.runs.filter(r => r.agentId === agent.id && r !== this.active?.run && !keptOut(r)).sort((a, b) => b.started - a.started)) {
      const { problem, changed } = this.outcome(agent, run, look);
      if (!problem) good++;
      else if (!asked.includes(run.id)) omitted.push({ ...leftOut(run, problem, changed), at: null });
      if (good === LATEST || omitted.length === LATEST) break;
    }
    return omitted;
  }

  private look(agent: Agent): Look {
    const notes = new Map<string, Seen>(), note = (path: string) => {
      let seen = notes.get(path);
      if (!seen) {
        try { seen = this.gate!.fingerprint(agent.grants, path); } catch { seen = { identity: '', prints: [] }; }
        notes.set(path, seen);
      }
      return seen;
    };
    const runs = this.runs.filter(r => r.agentId === agent.id && r !== this.active?.run);
    return { folders: new Map(), note, fresh: new Freshness(runs, this.receipts, note, run => unclear(run, this.receipts.get(run.id))) };
  }

  /** `problem` is empty if a run may go along. With `changed`, all that is wrong is that it is out of date, and the user can add it back. */
  private outcome(agent: Agent, run: SavedRun, look: Look): { problem: string; changed: string } {
    const problem = this.mayNotGo(agent, run, look), stale = problem ? undefined : look.fresh.of(run);
    return stale ? { problem: `${stale.what} This ${run.reply ? 'reply' : 'message'} can quote ${stale.quotes}.`, changed: stale.state } : { problem, changed: '' };
  }

  /** Why a run may not go into a new task of its agent now, whatever the user says. Empty if it may: then every folder and note behind it is known, still the same, and open to this agent. */
  private mayNotGo(agent: Agent, run: SavedRun, look: Look): string {
    if (this.active?.run === run) return 'this run is still working.';
    if (keptOut(run)) return 'you keep this message out.';
    if (!run.from || !run.notes) return 'there is no record of the notes and folders behind it.';
    const closed = run.from.find(folder => !this.reads(agent, folder, look.folders));
    if (closed) return `the agent may no longer read ${closed.path}.`;
    const gone = run.notes.find(note => look.note(note.path).identity !== note.identity);
    if (!gone) return '';
    const trashed = this.runs.some(r => this.receipts.get(r.id)?.entries.some(e => e.kind === 'delete' && e.steps.some(s =>
      s.state === 'done' && `${s.grant.path}/${s.name}` === gone.path && s.before?.stamp.startsWith(`${gone.identity}:`))));
    return `${gone.path} ${look.note(gone.path).identity ? 'is not the same file as then.' : trashed ? 'was moved to the trash.' : 'was moved or deleted, or the agent can no longer read it.'}${run.reply ? ' Its reply can quote words from it.' : ''}`;
  }

  latest(id: string) {
    const agent = this.agent(id), ids: string[] = [];
    if (!this.on || !agent) return ids;
    const look = this.look(agent);
    for (const run of this.runs.filter(r => r.agentId === id).sort((a, b) => b.started - a.started)) {
      if (ids.length === LATEST) break;
      if (!this.outcome(agent, run, look).problem) ids.push(run.id);
    }
    return this.earlier(agent, ids, [], look)!.messages.filter(m => m.included).map(m => m.run);
  }

  keepOut(id: string, out: boolean): Result {
    const run = this.runs.find(r => r.id === id);
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !this.log) return no(OFF);
    if (!run) return no('This message is not in the list of runs.');
    run.leftOut = out;
    let problem = '';
    try { this.log.save(this.runs); }
    catch (error) {
      // When in doubt it stays out.
      run.leftOut = true;
      problem = `${out ? 'This message is out now, but that could not be saved, so it can be back after a restart.' : 'This message stays out, because the change could not be saved.'} ${why(error)}`;
    }
    this.emit();
    return problem ? no(problem) : ok(undefined);
  }

  /** One run in words: Crosscheck's own record first, so nothing in a reply can pass for it. No text of a note, and no path. */
  private retell(run: SavedRun) {
    const { state, noteChanges } = this.show(run), entries = this.receipts.get(run.id)?.entries ?? [], cuts: string[] = [], notes = new Set<string>();
    const part = (name: string, text: string, length = text.length) => {
      const kept = cut(text, EARLIER.part);
      if (kept === text) return `${name}:\n${text}`;
      const size = `${EARLIER.part.toLocaleString('en')} of ${length.toLocaleString('en')} characters`;
      cuts.push(`Of its ${name.toLowerCase()}, only the first ${size} are included.`);
      return `${name}:\n${kept}\n[Cut here. Only the first ${size} are included.]`;
    };
    const lines = entries.map(entry => {
      // The new place of a moved note comes first in its steps.
      const names = entry.steps.map(s => s.name).reverse();
      for (const name of names) notes.add(name);
      return `- ${[entry.kind, names.join(' to ')].filter(Boolean).join(' ')}: ${told(entry)}`;
    });
    const changes = lines.length ? `Changes, from the record:\n${lines.join('\n')}` : noteChanges === 'none' ? 'No notes were changed.' : 'There is no record of its changes.';
    if (lost(run)) cuts.push('The reply could not be read, so it is not included.');
    const task = part('Task', run.task), reply = run.reply ? part('Reply', run.reply, run.replyLength) : lost(run) ? 'The reply could not be read.' : 'There was no reply.';
    const body = [`How it ended: ${ENDED[state]}`, changes, task, reply].join('\n\n');
    return { body, reply: run.reply ? body.length - reply.length + 'Reply:\n'.length : body.length, notes: [...notes], cuts };
  }

  /** The folders a new run draws on: those of its notes and for new ones, and all that its earlier messages drew on. */
  private origin({ files, folders }: Preview, earlier: Origin): Origin {
    const own = [...new Set([...files.map(f => f.path.slice(0, f.path.lastIndexOf('/'))), ...folders.map(f => f.path)])].map(path => this.gate!.bind(path));
    return distinct([...earlier, ...own.map(({ path, identity }) => ({ path, identity }))]);
  }

  /** Whether the agent may read this very folder now: allowed, still there, and not another one of that name. */
  private reads(agent: Agent, { path, identity }: Origin[number], known: Map<string, string>) {
    if (!known.has(path)) try { known.set(path, this.gate!.bind(path).identity); } catch { known.set(path, ''); }
    return known.get(path) === identity && agent.grants.some(g => `${path}/`.startsWith(`${g.path}/`) && `${identity}/`.startsWith(`${g.identity}/`));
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
    const waits = entries.some(e => e.state === 'held'), noteChanges = active ? run.stage === 'changing' ? 'unknown' : 'none' : changed(run, receipt);
    const spoke = run.reply || lost(run);
    // Nothing the agent wanted could be done. Its reply may well say otherwise, so this must not look like a success.
    const refused = noteChanges === 'none' && entries.length > 0 && entries.every(e => e.state === 'conflict');
    const state: AgentRun['state'] = active ? run.stage === 'changing' ? 'changing' : 'working'
      : run.stage === 'interrupted' || entries.some(e => stateOf(e) === 'interrupted') ? 'interrupted'
      : waits ? 'needs-you' : run.stage === 'answered' && !refused ? 'done' : run.stage === 'stopped' ? 'stopped' : 'failed';
    return {
      id: run.id, agentId: run.agentId, agent: run.agent, task: run.task, model: run.model, startedAt: run.started, state,
      message: active ? '' : [
        run.message, receipt && (entries.length || !spoke) && summary(receipt, run.stage === 'stopped' && !run.message),
        (refused || (receipt && !entries.length && spoke)) && `${UNCHANGED}.`,
        // Runs of 0.3.0 and before have no `from`: those agents were never asked to say it.
        run.stage === 'answered' && run.from && run.agentId && !spoke && !refused && UNSAID,
        lost(run) ? 'The reply could not be read.' : run.replyLength && `The reply had ${run.replyLength.toLocaleString('en')} characters, so only its beginning was kept.`,
      ].filter(Boolean).join(' '),
      reply: active ? '' : run.reply ?? '', noteChanges, leftOut: keptOut(run), took: [...run.took ?? []],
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

/** From the gate's record. Without one, only a run that said so changed nothing. */
function changed(run: SavedRun, receipt?: Receipt): AgentRun['noteChanges'] {
  if (!receipt) return run.message.includes(UNCHANGED) ? 'none' : 'unknown';
  return receipt.entries.some(e => e.steps.some(s => s.state === 'done' || s.state === 'undone')) ? 'some' : cutOff(receipt) ? 'unknown' : 'none';
}
/** Whether nobody knows what became of one of its steps. */
const cutOff = (receipt: Receipt) => receipt.entries.some(e => e.steps.some(({ state }) => ['uncertain', 'writing', 'undoing'].includes(state) || (e.state === 'interrupted' && state === 'conflict')));
/** What is known of one change says nothing about another in the same run. */
const unclear = (run: SavedRun, receipt?: Receipt) => receipt ? cutOff(receipt) : changed(run) === 'unknown';

/** It said something, and the file with that is gone or was changed. */
const lost = (run: SavedRun) => !!run.replyHash && !run.reply;

const keptOut = (run: SavedRun) => run.leftOut !== undefined && run.leftOut !== false;

type Origin = NonNullable<SavedRun['from']>;
/** The same folder or note counts once, but not if anything recorded about it differs. */
const distinct = (list: Origin) => [...new Map(list.map(it => [JSON.stringify(it), it])).values()];

/** How a run ended and what became of a change, as a later task is told. */
const ENDED: Record<AgentRun['state'], string> = {
  working: 'still working', changing: 'still working', done: 'finished', 'needs-you': 'finished, and a change waits for the user',
  stopped: 'stopped by the user', failed: 'failed', interrupted: 'cut off',
};
const TOLD: Record<Entry['state'], string> = {
  applied: 'made', held: 'waits for the user', undone: 'undone by the user', 'left-out': 'left out by the user',
  ready: 'not made', conflict: 'not made', stopped: 'not made', interrupted: 'cut off, so it is not clear whether it was made',
};
function told(entry: Entry) {
  if (entry.steps.some(s => s.state === 'uncertain')) return TOLD.interrupted;
  const state = stateOf(entry);
  // A move that stopped halfway, or an Undo that failed.
  return (state === 'conflict' || state === 'stopped') && entry.steps.some(s => s.state === 'done') ? 'made, at least in part' : TOLD[state];
}

/** Without the characters that do not show, which could hide text from the user, and without halves of characters. What emoji and some scripts need stays. */
function visible(text: string) {
  let clean = text.replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/\p{Cs}/gu, '').trim();
  // Again until none is left: without the one between them, two others can stand together and count.
  for (let found = hiddenCharacters(clean); found.length; found = hiddenCharacters(clean)) {
    let rest = '', from = 0;
    for (const { index, length } of found) { rest += clean.slice(from, index); from = index + length; }
    clean = (rest + clean.slice(from)).trim();
  }
  return clean;
}
const signs = new Intl.Segmenter('en');
/** At most this long, never through the middle of what shows as one character, and with nothing hidden in it that was not hidden in the whole text. */
export function cut(text: string, length: number) {
  if (text.length <= length) return text;
  const { index } = signs.segment(text).containing(length)!;
  // Someone can pile up marks on one letter without end, or on the first one. Then the cut goes between two of them.
  let kept = text.slice(0, index && length - index < 100 ? index : length).replace(/[\ud800-\udbff]$/, '');
  const known = new Set(hiddenCharacters(text).map(it => it.index));
  for (let torn; (torn = hiddenCharacters(kept).find(it => !known.has(it.index)));) kept = text.slice(0, torn.index);
  return kept;
}
/** A run by its time and the first words of its task. */
function named(run: SavedRun) {
  const words = run.task.replace(/\s+/g, ' ');
  return { run: run.id, startedAt: run.started, task: words.length > 80 ? `${cut(words, 79)}…` : words };
}
const leftOut = (run: SavedRun, problem: string, changed = '') => ({ ...named(run), included: false, reply: false, notes: [], size: 0, message: `Left out: ${problem}`, changed });
const minute = (time: number) => new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ');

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
  return entries.length ? parts.join(' ') : 'The agent proposed no change.';
}

const UNREADABLE = 'The list of agents on this computer cannot be read, so agents stay off. Nothing in it was changed.';

/** The file can be damaged or changed by hand. If one agent in it is not whole, none is used. The gate checks each folder again before use. */
function isAgent(value: unknown): value is Agent {
  const a = value as Agent, text = (...all: unknown[]) => all.every(s => typeof s === 'string');
  return !!a && typeof a === 'object' && text(a.id, a.revision, a.name, a.job, a.instructions, a.model, a.tool) && !!a.id && !!a.revision && typeof a.enabled === 'boolean'
    && (!a.model || isModelName(a.model)) && Array.isArray(a.grants) && a.grants.length > 0
    && a.grants.every(g => !!g && text(g.path, g.identity) && typeof g.edit === 'boolean' && typeof g.create === 'boolean');
}
