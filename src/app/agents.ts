import { SWITCH_NONE_NOW, type MemoryHook } from '../memory/wire';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { CHANGE_SCHEMA, parseReply, type Control, type Entry, type FileGate, type Grant, type Preview, type Receipt, type RecoveryControl, type Review } from '../agent-files';
import { covers, fold, folderOf, joinPath, TOP } from '../agent-files/guard';
import { noNotes, notSent, safePath, vaultProblem } from '../agent-files/permission';
import { expectedFor } from '../agent-files/send-check';
import { countHidden, hiddenCharacters } from '../hidden';
import { claude } from '../providers/claude';
import { codex } from '../providers/codex';
import { isModelName, type Outcome, type Provider } from '../providers/types';
import type { RunInput } from '../runtime/run';
import { fingerprint, Freshness, type Seen } from './agent-fresh';
import { AgentLog, digest, readFile, saveFile, type SavedRun } from './agent-log';
import { agentText, mayChange, type Earlier } from './agent-packet';
import type { AgentChange, AgentDraft, AgentRun, Agents, AgentsView, EarlierMessage, HiddenIn, Plan } from './agents-contract';
import { folderLabel } from './agents-contract';
import { noteProblem, notShared, shared, type NoteBehind, type NoteNow } from './earlier-notes';
import { firstRefusal, type LastCheck } from './last-check';
import type { Result } from './store';

/** The AIs an agent can run on. Only those whose tools Crosscheck can switch off (`limits` is empty). */
const AGENT_AIS: readonly Provider[] = [codex, claude];
const aiOf = ({ ai }: { ai?: string }) => AGENT_AIS.find(it => it.id === (ai ?? codex.id)) ?? codex;
/** An AI that cannot be held to a schema can put a code fence around its answer. */
const unfenced = (text: string) => /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/.exec(text.trim())?.[1] ?? text;
const RUN_SECONDS = 600;
/** Agents that can work at the same time. Each is a process of its own. */
export const MOST_AT_ONCE = 3;
/**
 * How often one piece of work can be passed from agent to agent, so that no chain goes on without end.
 * It counts handoffs only: a task the user writes starts at none, also with a handed run among its earlier messages. Every step still takes a press.
 */
export const MOST_HANDOFFS = 3;
const LONGEST = { name: 60, job: 300, instructions: 20000, ask: 2000, task: 20000 };
/** A reply is asked to be short. A longer one is kept up to here. */
const LONGEST_REPLY = 20000;
/** In characters: for the task and the reply of one earlier message each, and for all earlier messages in a text. */
const EARLIER = { part: 4000, all: 24000 };
/** How many of them go along unless the user chooses. */
const LATEST = 5;
/** In every message of a run that changed nothing, and in no other. Runs of 0.3.0 have it too, so it tells them apart. */
const UNCHANGED = 'No notes were changed';
/** Nothing here compares the task with the changes, so without a reply only this is known. */
const UNSAID = "The teammate didn't say whether it finished everything.";
const CLOSED = 'Crosscheck is closing.';
const NO_ROOM = 'The history of changes on this computer has no room for this run, so it cannot start. Nothing was sent. Pick fewer notes, or make room in the history first.';
const OFF = 'Turn teammates on in the settings first.';
const CHANGED = 'The teammate was changed or turned off.';
const NOT_SENT = 'Nothing was sent.';
const NOWHERE: Seen = { identity: '', prints: [] };

/** What agents need from the rest of the app. */
export interface Around {
  /** A private folder on this computer, for the agents, the log and the history. Throws when there can be none. Without `make`, an empty text if it is not there. */
  folder(make: boolean): string;
  gate(history: string): FileGate;
  /** The path set for an AI's program, or an empty text. */
  tool(ai: string): string;
  ask(input: Omit<RunInput, 'provider'> & { provider: Provider }): Promise<Outcome>;
  tree(): { folders: string[]; notes: string[] };
  closed(): boolean;
}

/** `revision` is new after every change but turning it on or off. `tool` stamps the path set for its AI when it was saved. `ai` is absent for Codex. */
interface Agent { ai?: string; ask?: string; id: string; revision: string; name: string; job: string; instructions: string; model: string; enabled: boolean; tool: string; grants: Grant[] }
/** `unusable` says that notes were chosen and none of them is in the text. */
interface Job { agent: Agent; task: string; text: string; memory: string; memoryStill: () => string; preview: Preview; expected: ReturnType<typeof expectedFor>; earlier: string[]; addBack: AddBack; unusable: string; passed?: { run: string; question: string; /** Both agents as they were at the press. */ agents?: string } }
/** A handoff that waits. In memory only, so none is still there after a restart. */
interface Waiting { id: string; madeAt: number; from: string; to: string; question: string; step: number; plan: Plan; problem: string }
/** Runs that are out of date and that the user added back, each as it was on screen. */
type AddBack = { run: string; changed: string }[];
type Watched = ReturnType<FileGate['watch']>;
/** One look at the disk, so nothing is read twice for one text. `note` is one that was sent, `own` one that the agent wrote. `gone` are notes that only their name is left of. */
interface Look { gone: Set<string>; folders: Map<string, string>; names: Map<string, string>; watched?: Watched; blocked?: string; /** Which reply files were found whole in this look. */ replies: Map<string, boolean>; note(path: string): NoteNow; own(path: string): Seen; fresh: Freshness }
interface Active { run: SavedRun; job: Job; control: AbortController; activity: string; written: string[] }

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });
const why = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Runs up to MOST_AT_ONCE agents, one run each: Codex gets a text and gives back a reply and a list of changes, and the file gate alone touches the notes, one run at a time.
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
  private waiting = new Map<string, Waiting>();
  /** The runs that are not over, by their ID. */
  private live = new Map<string, Active>();
  /** The last place in the line of those that wait to change notes. */
  private queue: Promise<void> = Promise.resolve();
  /** Set while a run changes notes. */
  private writing = false;
  /** Set while an approval or an undo is under way. */
  private acting?: AbortController;
  /** Set while an AI writes a draft of an agent. */
  private drafting?: AbortController;
  private problem = '';
  private logProblem = '';
  /** The text each run sent, to look back at until Obsidian closes. It holds notes, so it is never written to a file. */
  private texts = new Map<string, string>();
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
    if (!on) { this.on = false; this.live.forEach(a => a.control.abort()); this.acting?.abort(); this.drafting?.abort(); this.cancel(() => true); }
    else if (!this.gate) this.open();
    if (!this.problem && this.file) {
      try { this.keep(this.agents, on); this.on = on; }
      catch (error) { this.problem = `${on ? 'Teammates stay off, because this could not be saved.' : 'Teammates are off now, but this could not be saved, so they can be on again after a restart.'} ${why(error)}`; }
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

  folders(refused?: (path: string, reason: string) => void) {
    const { gate } = this;
    if (!gate) return [];
    return gate.selectableFolders(this.around.tree().folders, refused).sort();
  }

  notes(id: string) {
    const agent = this.agent(id);
    if (!agent) return [];
    const notes = this.around.tree().notes;
    if (!agent.grants.some(g => g.scope === 'vault')) return notes.filter(path => agent.grants.some(g => path.startsWith(`${g.path}/`))).sort();
    return this.gate?.listable(agent.grants, notes, by(agent)).sort() ?? [];
  }

  notesOff(id: string) {
    const agent = this.agent(id), any = this.around.tree().notes[0];
    return agent && any !== undefined ? noNotes(this.gate?.refusal(agent.grants, any, by(agent)) ?? '', aiOf(agent).name) : '';
  }

  memoryNote(id: string) {
    const agent = this.agent(id);
    // Memory words this itself, as for a chat. Every preview lists what goes, either way.
    try {
      const { memory } = this, inUse = !!memory?.list?.().length;
      // No memory was ever held: nothing to say about it.
      if (!agent || !memory?.explain || !(inUse || memory.held?.())) return '';
      const { id, name } = aiOf(agent), { gets, why } = memory.explain(id, { model: agent.model }, name);
      return gets && !inUse ? SWITCH_NONE_NOW : why;
    } catch { return ''; }
  }

  sentText(run: string) { return this.texts.get(run) ?? ''; }

  saveAgent(draft: AgentDraft, id?: string): Result<string> {
    const { gate } = this, before = id === undefined ? undefined : this.agent(id);
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !gate) return no(OFF);
    if (id !== undefined && !before) return no('This teammate was removed.');
    if (before && this.working(before.id)) return no('This teammate is working. Stop it first.');
    const name = draft.name.trim().replace(/\s+/g, ' '), job = draft.job.trim().replace(/\s+/g, ' '), instructions = draft.instructions.trim(), model = draft.model.trim(), ask = draft.ask?.trim() ?? before?.ask ?? '';
    if (!name) return no('Give the teammate a name.');
    for (const [part, text] of Object.entries({ name, job, instructions, ask })) {
      if (text.length > LONGEST[part as keyof typeof LONGEST]) return no(`The ${part === 'ask' ? '“ask me first” text' : part === 'job' ? 'role' : part} is too long. It can have ${LONGEST[part as keyof typeof LONGEST].toLocaleString('en')} characters.`);
    }
    if (model && !isModelName(model)) return no('That model name has characters that are not allowed.');
    const ai = draft.ai ?? before?.ai ?? codex.id;
    if (!AGENT_AIS.some(it => it.id === ai)) return no('Teammates cannot run on that AI.');
    if (this.agents.some(a => a.id !== id && a.name.toLowerCase() === name.toLowerCase())) return no('Another teammate has this name.');
    if (!draft.folders.length) return no('Choose at least one folder.');
    if (draft.folders.length > 32) return no('Choose at most 32 folders.');
    // The whole vault needs both its field and its path. One without the other is a mistake, never a wider right.
    if (draft.folders.some(f => f.whole !== undefined && f.whole !== true || (f.whole === true) !== (f.path === TOP))) return no('Check the folders of this teammate.');
    let grants: Grant[];
    // Bound again only because the user pressed Save. A folder that was replaced is never taken over silently.
    try { grants = draft.folders.map(f => gate.bind(f.path, f.edit, f.create)); gate.preview(grants, [], []); }
    catch (error) { return no(why(error)); }
    const agent: Agent = { id: id ?? randomUUID(), revision: '', name, job, instructions, model, enabled: draft.enabled, tool: this.stamp(ai), grants, ...ai !== codex.id && { ai }, ...ask && { ask } };
    const same = (a: Agent) => JSON.stringify({ ...a, revision: '', enabled: true });
    agent.revision = before && same(before) === same(agent) ? before.revision : randomUUID();
    const agents = before ? this.agents.map(a => a === before ? agent : a) : [...this.agents, agent];
    try { this.keep(agents); } catch (error) { return no(`The teammate could not be saved, so nothing about it changed. ${why(error)}`); }
    this.saves.set(agent.id, (this.saves.get(agent.id) ?? 0) + 1);
    this.cancel(this.involves(agent.id));
    this.emit();
    return ok(agent.id);
  }

  switchAi(id: string, to: { ai: string; model: string }): Result {
    const before = this.agent(id), model = to.model.trim();
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !this.gate) return no(OFF);
    if (!before) return no('This teammate was removed.');
    if (this.working(id)) return no('This teammate is working. Stop it first.');
    if (!AGENT_AIS.some(it => it.id === to.ai)) return no('Teammates cannot run on that AI.');
    if (model && !isModelName(model)) return no('That model name has characters that are not allowed.');
    if (aiOf(before).id === to.ai && before.model === model && before.tool === this.stamp(to.ai)) return ok(undefined);
    // Its folders are copied as they are. Nothing is bound again, so a replaced folder is not taken over here.
    const agent: Agent = { ...before, ai: to.ai === codex.id ? undefined : to.ai, model, tool: this.stamp(to.ai), revision: randomUUID() };
    try { this.keep(this.agents.map(a => a === before ? agent : a)); } catch (error) { return no(`The switch could not be saved, so nothing changed. ${why(error)}`); }
    this.saves.set(id, (this.saves.get(id) ?? 0) + 1);
    this.cancel(this.involves(id));
    this.emit();
    return ok(undefined);
  }

  /** Also tells apart the AI, so that a version from before agents had one asks to save it again and does not run it on Codex. */
  private stamp(ai: string) { return ai === codex.id ? this.around.tool(ai) : `${ai}:${this.around.tool(ai)}`; }

  removeAgent(id: string): Result {
    if (this.around.closed()) return no(CLOSED);
    if (this.working(id)) return no('This teammate is working. Stop it first.');
    if (!this.agent(id)) return ok(undefined);
    try { this.keep(this.agents.filter(a => a.id !== id)); } catch (error) { return no(`The teammate could not be removed. ${why(error)}`); }
    this.saves.delete(id);
    this.cancel(this.involves(id));
    this.emit();
    return ok(undefined);
  }

  // Running

  prepare(ask: { agent: string; task: string; notes: string[]; earlier?: string[]; addBack?: AddBack; added?: readonly Review[] }): Result<Plan> {
    return this.build(ask);
  }

  /**
   * Who a "yes" was given for: this teammate, on this AI and model, as it is saved now. A left-out note that the user added,
   * or an out-of-date reply that he added back, goes to nobody else. Switching back gives a new one too.
   */
  private toOf(agent: Agent) { return JSON.stringify([agent.id, aiOf(agent).id, agent.model, agent.revision, this.saves.get(agent.id) ?? 0]); }
  private offered = new WeakMap<Review, string>();

  private build(ask: Parameters<Agents['prepare']>[0], passed?: Job['passed']): Result<Plan> {
    const agent = this.agent(ask.agent), { gate } = this, source = passed && this.runs.find(r => r.id === passed.run);
    const task = passed ? passed.question || source?.reply || '' : ask.task.trim();
    if (!this.on || !gate) return no(OFF);
    if (!agent) return no('Choose a teammate first.');
    const problem = this.cannot(agent);
    if (problem) return no(problem);
    if (!passed && !task) return no('Write a task first.');
    if (task.length > LONGEST.task) return no(`The task is too long. It can have ${LONGEST.task.toLocaleString('en')} characters.`);
    try {
      const to = this.toOf(agent), preview = gate.preview(agent.grants, ask.notes, undefined, ask.added?.filter(review => this.offered.get(review) === to), by(agent));
      for (const { review } of preview.skipped ?? []) if (review) this.offered.set(review, to);
      const unusable = ask.notes.length && !preview.files.length ? `None of the chosen notes can be used. ${(preview.skipped ?? [])
        .filter(row => ask.notes.includes(row.path)).map(row => notSent(row.path, row.message)).join(' ')}`.trim() : '';
      // One the user can still add is shown first. Without it nothing runs either.
      if (unusable && !preview.skipped?.some(s => s.review)) return no(unusable);
      // Every place for new notes is refused. It was not meant as a plain question.
      if (!ask.notes.length && !preview.folders.length && preview.skipped?.length) return no(preview.skipped[0]!.message);
      if (!gate.hasRoom(preview)) return no(NO_ROOM);
      const ids = [...new Set(ask.earlier)], addBack = (ask.addBack ?? []).map(({ run, changed }) => ({ run, changed })), look = this.look(agent, undefined, passed && [passed.run]), earlier = this.earlier(agent, ids, addBack, look);
      if (!earlier) return no('Choose only earlier messages of this teammate.');
      // The reply of the other agent draws on everything behind its run, so all of that is checked for this agent and carried on.
      if (passed) {
        const problem = this.mayNotPass(agent, source, look);
        if (problem) return no(problem);
        earlier.from.push(...source!.from!);
        earlier.behind.push(...source!.notes!);
      }
      if (look.blocked) return no(look.blocked);
      const mem = this.memoryFor(task, agent);
      const { text, at } = agentText(agent, task, gate.packet(preview, this.control(agent)), earlier, mem.block, passed && passedOn(source!, passed));
      const named = [...this.written([...earlier.texts.map(e => e.run), ...passed ? [passed.run] : []])];
      const expected = expectedFor(preview, [...earlier.behind.map(n => n.path), ...named.filter(path => !look.gone.has(path))],
        earlier.from.map(f => f.path), named.filter(path => look.gone.has(path)));
      const place = (part: HiddenIn['part'], path = '') => ({ part, path }), nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
      const plan: Plan = {
        invisible: countHidden([
          [place('task'), task], [place('task'), passed?.question ? source!.reply! : ''], [place('instructions'), agent.instructions], [place('instructions'), agent.ask ?? ''], [place('role'), `${agent.name}. ${agent.job}`],
          ...preview.folders.map(f => [place('folder', safePath(f.path)), safePath(nameOf(f.path))] as const), ...preview.files.map(f => [place('note', safePath(f.path)), `${safePath(nameOf(f.path))}\n${f.text}`] as const),
          ...earlier.texts.map(e => [place('earlier', e.run), e.body] as const).reverse(),
        ]),
        text, files: preview.files.map(({ path, edit, reason }) => ({ path: safePath(path), edit, ...(reason && { reason }) })),
        folders: preview.folders.map(f => folderLabel(safePath(f.path))), skipped: (preview.skipped ?? []).map(s => ({ ...s, path: safePath(s.path) })),
        noChanges: mayChange(preview) ? '' : 'It may change nothing.',
        memories: memoryLines(mem.block),
        earlier: earlier.messages.map(m => ({ ...m, at: at.get(m.run) ?? null })), omitted: passed ? [] : this.omitted(agent, ids, look),
      };
      this.plans.set(plan, { agent, task, text, memory: mem.block, memoryStill: mem.still, preview, expected, earlier: ids, addBack, unusable, passed });
      return ok(plan);
    } catch (error) { return no(why(error)); }
  }

  async openReview(review: Review) {
    const { gate } = this;
    if (!this.on || !gate || this.around.closed()) return false;
    try { return await gate.openReview(review); } catch { return false; }
  }

  // Handoffs

  handoff(ask: { from: string; to: string; question?: string; notes?: string[]; added?: readonly Review[] }): Result<string> {
    if (this.around.closed()) return no(CLOSED);
    if (!this.on) return no(OFF);
    const question = ask.question?.trim() ?? '';
    const made = this.build({ agent: ask.to, task: question, notes: ask.notes ?? [], added: ask.added }, { run: ask.from, question });
    if (!made.ok) return made;
    this.cancel(w => w.from === ask.from && w.to === ask.to);
    const id = randomUUID(), step = this.step(this.runs.find(r => r.id === ask.from)!);
    this.waiting.set(id, { id, madeAt: Date.now(), from: ask.from, to: ask.to, question, step, plan: made.value, problem: '' });
    this.emit();
    return ok(id);
  }

  cancelHandoff(id: string) {
    if (!this.waiting.has(id)) return;
    this.cancel(w => w.id === id);
    this.emit();
  }

  /** Without emitting. A plan that is taken away can't be run any more. */
  private cancel(which: (waiting: Waiting) => boolean) {
    for (const waiting of this.waiting.values()) if (which(waiting)) { this.plans.delete(waiting.plan); this.waiting.delete(waiting.id); }
  }

  private involves(agent: string) {
    return ({ from, to }: Waiting) => to === agent || this.runs.find(r => r.id === from)?.agentId === agent;
  }

  private step(source: SavedRun) { return (source.handoff?.step ?? 0) + 1; }

  /** The agent that gets the passed reply, and the one that gave it. */
  private bothOf({ agent, passed }: Job) { return [agent.id, this.runs.find(r => r.id === passed!.run)!.agentId]; }

  private handedBy({ run, question }: { run: string; question: string }) {
    const source = this.runs.find(r => r.id === run)!;
    return { run, step: this.step(source), hash: digest(source.reply!), ...question && { own: true } };
  }

  /** Why the reply of `source` may not be passed to `agent`, as a sentence. Empty if it may. */
  private mayNotPass(agent: Agent, source: SavedRun | undefined, look: Look): string {
    if (!source) return 'That run is not in the list of runs any more.';
    if (source.agentId === agent.id) return 'Choose another teammate. This one wrote the reply itself.';
    if (this.live.has(source.id)) return `${source.agent} is still working.`;
    if (source.stage !== 'answered' || !source.reply) return `${source.agent} gave no reply to pass on.`;
    if (this.step(source) > MOST_HANDOFFS) return `This work was already passed on ${MOST_HANDOFFS} times, which is the most. To go on, give a teammate a new task yourself.`;
    const cannot = `The reply of ${source.agent} can't go to ${agent.name}:`;
    if (!this.log!.holds(source, digest(source.reply))) return `${cannot} it can no longer be read or was changed.`;
    const closed = source.from?.find(folder => !this.reads(agent, folder, look.folders));
    if (closed) return `${cannot} ${agent.name} may not read ${folderLabel(safePath(closed.path))}, and the reply can draw on it.`;
    const { problem } = this.outcome(agent, source, look);
    return problem && `${cannot} ${problem}`;
  }

  /**
   * Why a run can't be used for what went into it, at any distance: a message behind it is kept out or gone,
   * or a reply that went into it, passed on or as an earlier message, can't be read any more or is not the one that went. Empty if neither.
   * The files are read now. `read` keeps what was found, for one look at many runs.
   */
  private behindProblem(id: string, read = new Map<string, boolean>()) {
    const holds = (run: SavedRun, hash = run.replyHash ?? (run.reply ? digest(run.reply) : undefined)) => {
      const key = `${run.id} ${hash}`;
      if (!read.has(key)) read.set(key, this.log!.holds(run, hash));
      return read.get(key)!;
    };
    for (const at of this.lineage([id])) {
      const run = this.runs.find(r => r.id === at);
      if (!run) return 'it draws on a message that is not in the list of runs any more.';
      if (at !== id && keptOut(run)) return 'it draws on a message you keep out.';
      const source = run.handoff && this.runs.find(r => r.id === run.handoff!.run);
      // The passed reply is read once, at the start. A file that is back since then leaves the task empty until the next start.
      if (source && (!run.handoff!.own && !run.task || !holds(source, run.handoff!.hash))) return `it draws on a reply of ${source.agent} that can no longer be read or was changed.`;
      for (const prior of run.quoted ?? run.took ?? []) {
        const before = this.runs.find(r => r.id === prior);
        // One that never had a reply gave only its task and record.
        if (before && (run.quoted || before.replyHash !== undefined) && !holds(before)) return `it draws on a reply of ${before.agent} that can no longer be read or was changed.`;
      }
    }
    return '';
  }

  /**
   * A reply can quote the memory its run was given, also through later messages. It goes on only to an AI that is given
   * each of those memories now, for the same words: not with memory off or locked for it, and not once one is forgotten.
   * A run with no list at all is from a version that did not write one, which is not the same as a run that got none. It goes to nobody.
   */
  private quotesMemory(agent: Agent, run: SavedRun) {
    for (const at of this.lineage([run.id])) {
      const past = this.runs.find(r => r.id === at);
      // A run that is gone from the list is refused by `behindProblem`.
      if (!past) continue;
      if (!past.memory) return `${at === run.id ? 'it is' : 'it draws on a message'} from an earlier version of Crosscheck, which did not record what memory went with it, so it could quote memory that must not go out.`;
      if (!past.memory.length) continue;
      const now = new Set(memoryLines(this.memoryFor(past.task, agent).block).map(digest));
      if (!past.memory.every(line => now.has(line))) return `it can quote memory that ${aiOf(agent).name} does not get now.`;
    }
    return '';
  }

  /** New after every save of one of these agents, and after it is removed. */
  private asSaved(...ids: string[]) { return ids.map(id => `${!!this.agent(id)} ${this.saves.get(id) ?? 0}`).join(); }

  run(plan: Plan): Result<string> {
    const result = this.launch(plan);
    // A plan that was used up without a run is no longer one to approve. Its handoff stays, and says so.
    const waiting = [...this.waiting.values()].find(w => w.plan === plan);
    if (waiting && !result.ok && !this.plans.has(plan)) { waiting.problem = result.message; this.emit(); }
    return result;
  }

  private launch(plan: Plan): Result<string> {
    const job = this.plans.get(plan), { gate, log } = this;
    if (this.around.closed()) return no(CLOSED);
    if (!this.on || !gate || !log) return no(OFF);
    if (this.acting || this.writing) return no('Notes are being changed. Try again in a moment.');
    if (this.drafting) return no('An AI is writing a draft of a teammate. Wait for it or stop it first.');
    if (!job) return no('This text was already used. Look at the new one first.');
    // Refused before the plan is used up, so the same text can be run later.
    if (this.live.size >= MOST_AT_ONCE) return no(`${MOST_AT_ONCE} teammates are working, which is the most at once. Wait for one or stop one first.`);
    if (this.working(job.agent.id)) return no('This teammate is working. Wait for it or stop it first.');
    const clash = this.clash(job.agent, job.preview);
    if (clash) return no(clash);
    // Room for the records of the running ones too, which are not written yet.
    const all = { ...job.preview, files: [...[...this.live.values()].flatMap(a => a.job.preview.files), ...job.preview.files] };
    this.plans.delete(plan);
    // What was on the screen is what goes, or nothing does.
    if (plan.text !== job.text) return no('The text on the screen is not the one that was made. Look at the text again.');
    const { agent } = job, control = new AbortController();
    if (!this.allowed(agent)) return no(`${CHANGED} Look at the text again.`);
    if (job.unusable) return no(job.unusable);
    let watched: Watched, from: Origin, notes: NoteBehind[], took: string[], quoted: string[], gone: Set<string>;
    try {
      // Before any question about a note, so that nothing taken away and given back in between goes unnoticed.
      watched = gate.watch(job.preview, job.expected);
      const earlier = this.recheck(job, gate, watched);
      if (!earlier) return no(changedSince(job));
      if (!gate.hasRoom(all)) return no(NO_ROOM);
      took = earlier.texts.map(e => e.run);
      quoted = earlier.messages.filter(m => m.included && m.reply).map(m => m.run);
      gone = earlier.gone;
      from = this.origin(job.preview, earlier.from);
      notes = distinct([...earlier.behind, ...gate.sources(job.preview)]);
    } catch { return no(changedSince(job)); }
    if (!gate.takeAdditions(job.preview)) return no('Check the left-out notes again.');
    const run: SavedRun = { id: randomUUID(), agentId: agent.id, revision: agent.revision, agent: agent.name, task: job.task, model: agent.model, started: Date.now(), ...agent.ai && { ai: agent.ai }, stage: 'working', message: '', from, notes,
      sent: job.preview.files.map(({ path, text }) => ({ path, print: fingerprint(text) })), took, quoted, memory: memoryLines(job.memory).map(digest),
      ...job.passed && { handoff: this.handedBy(job.passed) } };
    try { log.ready(); log.save([...this.runs, run]); }
    catch (error) { return no(`The run could not be recorded, so it was not started. ${why(error)}`); }
    this.runs = [...this.runs, run];
    const active: Active = { run, job, control, activity: '', written: [] };
    this.live.set(run.id, active);
    if (job.passed) job.passed.agents = this.asSaved(...this.bothOf(job));
    this.cancel(w => w.plan === plan);
    this.emit();
    void this.work(active, gate, watched, gone);
    return ok(run.id);
  }

  /**
   * At Run: whether everything is still as it was on screen, with every note read again and every permission asked again. What it reads is watched from here on.
   * Gives the earlier messages, or nothing if something changed. It can also throw.
   */
  private recheck(job: Job, gate: FileGate, watched?: Watched) {
    const { agent, task, text, preview, earlier: ids, addBack, memory, passed } = job;
    const source = passed && this.runs.find(r => r.id === passed.run);
    /** What the earlier messages draw on, and the passed reply too. Nothing if that reply may not go now. */
    const carried = (look: Look, ids: string[]) => {
      const earlier = this.earlier(agent, ids, addBack, look);
      if (!earlier || !passed) return earlier;
      if (this.mayNotPass(agent, source, look)) return undefined;
      earlier.from.push(...source!.from!);
      earlier.behind.push(...source!.notes!);
      return earlier;
    };
    // Also the folders that no chosen note is in.
    gate.preview(agent.grants, [], []);
    const first = this.look(agent, undefined, passed && [passed.run]), earlier = carried(first, ids);
    // Memory as it is now must give the same block that was shown, or nothing runs.
    const fresh = this.memoryFor(task, agent);
    if (first.blocked || !earlier || fresh.block !== memory || agentText(agent, task, gate.packet(preview, this.control(agent), watched), earlier, memory, passed && passedOn(source!, passed)).text !== text) return undefined;
    // Once more for those that go, because only their notes may be watched. A change between the two reads shows here.
    // From here on the last checks use this fresh memory's own check.
    job.memoryStill = fresh.still;
    const look = this.look(agent, watched, passed && [passed.run]), again = carried(look, earlier.texts.map(e => e.run));
    return !look.blocked && again && again.texts.length === earlier.texts.length ? { ...earlier, gone: look.gone } : undefined;
  }

  /**
   * Right before Codex starts, after the sign-in check, which can take seconds. The last thing before the start, so nothing may be waited for in it or after it.
   * Anything else that goes into a text adds its own check to this list. No permission is asked again here: the watch knows of any change since Run, also one that was taken back.
   */
  /** Shared memory: the same function chats use, with the task as the question. With the agent's own AI, so another AI gets only what it may. Never for the drafter. */
  memory?: MemoryHook;
  private memoryFor(task: string, agent: Agent) {
    return this.memory?.prepare({ question: task, ai: aiOf(agent).id, info: { model: agent.model } }) ?? { block: '', picked: [], lead: (l: string | undefined) => l, still: () => '' };
  }

  private lastChecks(job: Job, gate: FileGate, watched: Watched, gone: Set<string>, run: SavedRun): LastCheck[] {
    const { agent } = job, folders = new Map<string, string>(), since = changedSince(job);
    return [
      () => gate === this.gate && this.allowed(agent) || `${CHANGED} Look at the text again.`,
      // The same rule as for a handoff that still waits: neither agent was saved or removed.
      () => !job.passed || job.passed.agents === this.asSaved(...this.bothOf(job)) || `${CHANGED} Look at the text again.`,
      // A note that is back was never asked about, and could not be watched.
      () => !this.behindProblem(run.id) && run.from!.every(folder => this.reads(agent, folder, folders)) && [...gone].every(path => gate.absent(agent.grants, path)) || since,
      // What the watch says stays out of the record: it could tell what was found in a note.
      () => watched.changed(gone) === undefined || since,
      // A memory forgotten, paused or changed since Run.
      () => { const again = this.memoryFor(job.task, agent); return again.block !== job.memory ? since : !job.memoryStill() || job.memoryStill(); },
      // The same for memory that only an earlier or passed reply can quote: this task may be given none itself.
      () => [...run.took!, ...job.passed ? [job.passed.run] : []].every(id => { const past = this.runs.find(r => r.id === id); return !!past && !this.quotesMemory(agent, past); }) || since,
    ];
  }

  /** One thing at a time: no run starts while a draft is written, and no draft during a run. Turning agents off stops both. Call what it returns when the draft is done. */
  holdForDraft(control: AbortController): Result<() => void> {
    if (this.around.closed()) return no(CLOSED);
    if (!this.on) return no(OFF);
    if (this.live.size) return no('A teammate is working. Wait for it or stop it first.');
    if (this.drafting) return no('Another draft is being written. Wait for it or stop it first.');
    this.drafting = control;
    return ok(() => { if (this.drafting === control) this.drafting = undefined; });
  }

  stop(id: string) {
    const active = this.live.get(id), agent = this.runs.find(r => r.id === id)?.agentId;
    const waits = this.waiting.size;
    if (agent) this.cancel(this.involves(agent));
    active?.control.abort();
    if (active || waits !== this.waiting.size) this.emit();
  }

  private working(agent: string) { return [...this.live.values()].some(a => a.run.agentId === agent); }

  /**
   * Why this run can't start beside the running ones: two runs never have the same note to change.
   * An agent that may edit the whole vault counts as able to change any note, so it changes notes only by itself.
   */
  private clash(agent: Agent, preview: Preview) {
    const writes = ({ files, folders }: Preview) => folders.length > 0 || files.some(f => f.edit);
    const anywhere = ({ grants }: Agent) => grants.some(g => g.scope === 'vault' && g.edit);
    if (!writes(preview)) return '';
    const mine = new Set(preview.files.filter(f => f.edit).map(f => fold(f.path)));
    for (const { run, job } of this.live.values()) {
      if (!writes(job.preview)) continue;
      const same = job.preview.files.find(f => f.edit && mine.has(fold(f.path)));
      if (same) return `${run.agent} is working and may change ${safePath(same.path)}. Wait for it or stop it first.`;
      if (anywhere(agent) || anywhere(job.agent)) return `${run.agent} is working. A teammate that may edit the whole vault changes notes only by itself. Wait for ${run.agent} or stop it first.`;
    }
    return '';
  }

  /** The turn to change notes: the gate does one thing to the files at a time. Call what it gives when done. After Stop it comes at once, only to end. */
  private async turnToWrite(signal: AbortSignal) {
    let done!: () => void;
    const mine = new Promise<void>(resolve => { done = resolve; }), before = this.queue;
    this.queue = before.then(() => mine);
    await this.ready(before, signal);
    return done;
  }

  /** Lets the connector catch up before the start. What it says if it fails could hold words of a note, so that is not kept. */
  private ready(asked: Promise<void>, signal: AbortSignal) {
    return Promise.race([asked.then(() => true, () => false), new Promise<boolean>(done => {
      if (signal.aborted) done(true); else signal.addEventListener('abort', () => done(true), { once: true });
    })]);
  }

  private async work(active: Active, gate: FileGate, watched: Watched, gone: Set<string>) {
    const { run, job, control } = active, { agent, text, preview } = job;
    const ai = aiOf(agent);
    // The AI can name what it is doing thousands of times a second.
    let due: ReturnType<typeof setTimeout> | undefined;
    const ready = !watched.ready || await this.ready(watched.ready(), control.signal);
    const outcome: Outcome = !ready ? { status: 'failed', message: `The notes could not be checked once more. ${NOT_SENT}`, partial: '', mayStillBeRunning: false } : await this.around.ask({
      provider: ai, prompt: text, schema: CHANGE_SCHEMA, model: agent.model || undefined, memory: false, file: this.around.tool(ai.id) || undefined,
      timeoutSeconds: RUN_SECONDS, signal: control.signal,
      stillAllowed: () => {
        const problem = firstRefusal(this.lastChecks(job, gate, watched, gone, run), changedSince(job));
        if (!problem) this.texts.set(run.id, text);
        return problem && `${NOT_SENT} ${problem}`;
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
    const end = (stage: SavedRun['stage'], message = '') => { Object.assign(run, { stage, message }); this.live.delete(run.id); this.keepLog(); this.emit(); };
    if (control.signal.aborted) return end('stopped', `You stopped this run. ${UNCHANGED}.`);
    if (outcome.status !== 'answered') return end('failed', `${outcome.message.replace(/[^.!?]$/, '$&.')} ${UNCHANGED}.`);
    if (!this.allowed(agent)) return end('failed', `The teammate or its settings changed while it worked, so its answer was not used. ${UNCHANGED}.`);
    const answer = ai.structure === 'schema' ? outcome.text : unfenced(outcome.text);
    // Without a sound reply nothing in the answer is used. With one, the gate still decides on the changes alone, from the same answer.
    let reply: string;
    try { reply = visible(parseReply(answer)); }
    catch (error) { return end('failed', `${why(error)} ${UNCHANGED}.`); }
    // Until it is its turn, the record still says 'working': a crash now changed nothing.
    active.activity = 'Waiting for another teammate to finish writing';
    if (this.writing) this.emit();
    const done = await this.turnToWrite(control.signal);
    try {
      if (this.around.closed()) return;
      if (control.signal.aborted) return end('stopped', `You stopped this run. ${UNCHANGED}.`);
      if (!this.allowed(agent)) return end('failed', `The teammate or its settings changed while it worked, so its answer was not used. ${UNCHANGED}.`);
      this.writing = true;
      try { await this.write(active, gate, answer, reply, end); }
      finally { this.writing = false; }
    } finally { done(); }
  }

  private async write(active: Active, gate: FileGate, raw: string, reply: string, end: (stage: SavedRun['stage'], message?: string) => void) {
    const { run, job, control } = active, { agent, preview } = job;
    run.reply = cut(reply, LONGEST_REPLY);
    if (run.reply !== reply) run.replyLength = reply.length;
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
      const receipt = await gate.apply(preview, raw, {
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
    return !agent.enabled ? 'This teammate is turned off.'
      : agent.tool !== this.stamp(aiOf(agent).id) ? `The path set for ${aiOf(agent).name} has changed. Open this teammate, check it and save it again.` : '';
  }

  // Earlier messages

  /** What earlier runs add to a text, from how things are right now. Nothing if one of them is not a run of this agent. */
  private earlier(agent: Agent, ids: string[], addBack: AddBack, look = this.look(agent)): Earlier & { messages: Omit<EarlierMessage, 'at'>[]; from: Origin; behind: NoteBehind[] } | undefined {
    const runs = this.runs.filter(r => r.agentId === agent.id && ids.includes(r.id)).sort((a, b) => b.started - a.started);
    if (runs.length !== ids.length) return undefined;
    const texts: Earlier['texts'] = [], messages: Omit<EarlierMessage, 'at'>[] = [], from: Origin = [], behind: NoteBehind[] = [];
    let room = EARLIER.all, full = false;
    for (const run of runs) {
      const { problem, changed } = this.outcome(agent, run, look);
      // Only as the user saw it when he added it back. After one more change it is out again.
      if (problem && !(changed && addBack.some(a => a.run === run.id && a.changed === changed))) { messages.push(leftOut(run, problem, changed)); continue; }
      const { body, reply, quotes, notes, cuts } = this.retell(run);
      // No older one jumps the queue, so what the agent gets has no hidden gap.
      if (full ||= body.length > room) { messages.push(leftOut(run, `earlier messages can have ${EARLIER.all.toLocaleString('en')} characters together. Leave out a newer one to make room.`)); continue; }
      room -= body.length;
      from.push(...run.from!);
      behind.push(...run.notes!);
      texts.unshift({ run: run.id, date: minute(run.started), body, reply });
      messages.push({ ...named(run), included: true, reply: quotes, notes, size: body.length, changed, message: [problem && `You added it back. ${problem}`, ...cuts].filter(Boolean).join(' ') });
    }
    return { texts, left: messages.filter(m => !m.included).length, messages, from, behind };
  }

  /** The recent ones that stay out by themselves. The user has to learn of them without looking for them. */
  private omitted(agent: Agent, asked: string[], look: Look): EarlierMessage[] {
    const omitted: EarlierMessage[] = [];
    let good = 0;
    for (const run of this.runs.filter(r => r.agentId === agent.id && !this.live.has(r.id) && !keptOut(r)).sort((a, b) => b.started - a.started)) {
      const { problem, changed } = this.outcome(agent, run, look);
      if (!problem) good++;
      else if (!asked.includes(run.id)) omitted.push({ ...leftOut(run, problem, changed), at: null });
      if (good === LATEST || omitted.length === LATEST) break;
    }
    return omitted;
  }

  /** With `watched`, each note and folder it is asked about is watched from then on. Only for messages that go along, or one that stays out could stop the run. */
  private look(agent: Agent, watched?: Watched, passed: string[] = []): Look {
    const gate = this.gate!, sent = new Map<string, NoteNow>(), written = new Map<string, Seen>();
    const note = (path: string) => {
      if (!sent.has(path)) {
        let now: NoteNow;
        try { now = gate.recall(agent.grants, path, by(agent), watched); } catch { /* Gone, or no longer a note the agent can have. */ }
        sent.set(path, now);
      }
      return sent.get(path);
    };
    const own = (path: string) => {
      let seen = written.get(path);
      if (!seen) {
        try { seen = gate.fingerprint(agent.grants, path, watched); } catch { seen = NOWHERE; }
        written.set(path, seen);
      }
      return seen;
    };
    // Also the runs of other agents that its own go back to, so their notes are looked at too.
    const behind = this.lineage([...this.runs.filter(r => r.agentId === agent.id).map(r => r.id), ...passed]);
    const runs = this.runs.filter(r => behind.has(r.id) && !this.live.has(r.id));
    const seen = (path: string) => { const now = note(path); return !now || 'refused' in now ? NOWHERE : now; };
    return { gone: new Set(), folders: new Map(), names: new Map(), replies: new Map(), watched, note, own, fresh: new Freshness(runs, this.receipts, seen, own, run => unclear(run, this.receipts.get(run.id))) };
  }

  /** `problem` is empty if a run may go along. With `changed`, all that is wrong is that it is out of date, and the user can add it back. */
  private outcome(agent: Agent, run: SavedRun, look: Look): { problem: string; changed: string } {
    const problem = this.mayNotGo(agent, run, look), stale = problem ? undefined : look.fresh.of(run);
    return stale ? { problem: `${stale.what} This ${run.reply ? 'reply' : 'message'} can quote ${stale.quotes}.`, changed: `${stale.state} ${this.toOf(agent)}` } : { problem, changed: '' };
  }

  /** A later reply can repeat a note name from an earlier record of changes, even when no note text went along. */
  private written(ids: string[]) {
    const paths = new Set<string>();
    for (const id of this.lineage(ids)) {
      for (const entry of this.receipts.get(id)?.entries ?? []) for (const { grant, name } of entry.steps) paths.add(joinPath(grant.path, name));
    }
    return paths;
  }

  /** These runs and every run whose words went into one of them, as an earlier message or passed by another agent. */
  private lineage(ids: string[]) {
    const seen = new Set(ids);
    for (const id of seen) {
      const run = this.runs.find(r => r.id === id);
      for (const prior of [...run?.took ?? [], ...run?.handoff ? [run.handoff.run] : []]) seen.add(prior);
    }
    return seen;
  }

  /** Why a run may not go into a new task of its agent now, whatever the user says. Empty if it may: then every folder and note behind it is known, still the same, and open to this agent and the AI. */
  private mayNotGo(agent: Agent, run: SavedRun, look: Look): string {
    if (this.live.has(run.id)) return 'this run is still working.';
    if (keptOut(run)) return 'you keep this message out.';
    // Its words can repeat what went into it, so keeping a message out holds for all that came of it.
    const behind = this.behindProblem(run.id, look.replies);
    if (behind) return behind;
    if (!run.from || !run.notes) return 'there is no record of the notes and folders behind it.';
    const unshared = this.quotesMemory(agent, run);
    if (unshared) return unshared;
    const closed = run.from.find(folder => !this.reads(agent, folder, look.folders));
    if (closed) return `the teammate may no longer read ${folderLabel(safePath(closed.path))}.`;
    const refusal = (why: string) => { if (vaultProblem(why)) look.blocked = why; return why; };
    const current = (path: string) => {
      const now = look.note(path);
      if (now && 'refused' in now) refusal(now.refused);
      return now;
    };
    for (const note of run.notes) {
      const now = current(note.path);
      // A note that is not there is refused like one that is kept out. Only the words differ: the message stays out either way.
      const gone = !!now && 'refused' in now && this.gate!.maySayWhatBecame(agent.grants, note.path, by(agent), true);
      if (!now && !this.gate!.maySayWhatBecame(agent.grants, note.path, by(agent))) return notShared(note.path);
      const trash = gone ? this.trashed(note, run.id) : !now && this.gate!.absent(agent.grants, note.path) && this.trashed(note);
      const problem = noteProblem(note, gone ? undefined : now, !!run.reply, trash ? 'was moved to the trash.' : '');
      if (problem) return problem;
    }
    // Names go out too: those of folders for new notes, and of notes it made or moved, though their text never did.
    for (const { path } of run.from) {
      if (!look.names.has(path)) look.names.set(path, this.gate!.refusalName(agent.grants, path, by(agent), look.watched));
      if (refusal(look.names.get(path)!)) return notShared(path);
    }
    for (const path of this.written([run.id])) {
      const now = current(path);
      // Of a note that is surely gone, only the path is left to ask about. One that merely cannot be read could be anything.
      if (now ? !shared(now) : !this.gate!.absent(agent.grants, path) || refusal(this.gate!.refusal(agent.grants, path, by(agent)))) return notShared(path);
      if (!now) look.gone.add(path);
    }
    return '';
  }

  /** Whether a run put this very file into the trash: the named one, or any. */
  private trashed({ path, identity }: NoteBehind, by?: string) {
    return this.runs.some(r => (!by || r.id === by) && this.receipts.get(r.id)?.entries.some(e => e.kind === 'delete' && e.steps.some(s =>
      s.state === 'done' && joinPath(s.grant.path, s.name) === path && s.before?.stamp.startsWith(`${identity}:`))));
  }

  latest(id: string) {
    const agent = this.agent(id), ids: string[] = [];
    if (!this.on || !agent || !this.gate) return ids;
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
    const part = (name: string, text: string, length = text.length, noun = name.toLowerCase()) => {
      const kept = cut(text, EARLIER.part);
      // It can have been cut before, when it was kept or passed on.
      if (kept === text && length === text.length) return `${name}:\n${text}`;
      const size = `${kept.length === text.length ? text.length.toLocaleString('en') : EARLIER.part.toLocaleString('en')} of ${length.toLocaleString('en')} characters`;
      cuts.push(`Of its ${noun}, only the first ${size} are included.`);
      return `${name}:\n${kept}\n[Cut here. Only the first ${size} are included.]`;
    };
    const lines = entries.map(entry => {
      // The new place of a moved note comes first in its steps.
      const names = entry.steps.map(s => safePath(s.name)).reverse();
      for (const name of names) notes.add(name);
      return `- ${[entry.kind, names.join(' to ')].filter(Boolean).join(' ')}: ${told(entry)}`;
    });
    const changes = lines.length ? `Changes, from the record:\n${lines.join('\n')}` : noteChanges === 'none' ? 'No notes were changed.' : 'There is no record of its changes.';
    // Its file is read now: a reply that is only still in memory does not go out.
    const gone = lost(run) || !!run.reply && !this.log!.holds(run, run.replyHash ?? digest(run.reply)), said = gone ? '' : run.reply;
    if (gone) cuts.push('The reply could not be read, so it is not included.');
    // Words of another agent are never shown as a task the user wrote.
    const passer = run.handoff && this.passedBy(run.handoff.run), others = run.handoff && !run.handoff.own;
    const task = others ? part(`Message from another agent, ${passer?.agent ?? 'Unknown teammate'}, which the user passed on`, run.task, passer?.replyLength ?? run.task.length, 'message from another agent')
      : part('Task', run.task), reply = said ? part('Reply', said, run.replyLength) : gone ? 'The reply could not be read.' : 'There was no reply.';
    const body = [`How it ended: ${ENDED[state]}`, changes, task, reply].join('\n\n');
    return { body, reply: said ? body.length - reply.length + 'Reply:\n'.length : body.length, quotes: !!said, notes: [...notes], cuts };
  }

  /** The folders a new run draws on: those of its notes and for new ones, and all that its earlier messages drew on. */
  private origin({ files, folders }: Preview, earlier: Origin): Origin {
    const own = [...new Set([...files.map(f => folderOf(f.path)), ...folders.map(f => f.path)])].map(path => this.gate!.bind(path));
    return distinct([...earlier, ...own.map(({ path, identity }) => ({ path, identity }))]);
  }

  /** Whether the agent may read this very folder now: allowed, still there, and not another one of that name. */
  private reads(agent: Agent, { path, identity }: Origin[number], known: Map<string, string>) {
    if (!known.has(path)) try { known.set(path, this.gate!.bind(path).identity); } catch { known.set(path, ''); }
    return known.get(path) === identity && agent.grants.some(g => covers(g, path) && `${identity}/`.startsWith(`${g.identity}/`));
  }

  // After a run

  async approve(id: string, version: string, change: number, allow: string[] = []): Promise<Result> {
    return this.act(id, version, change, async (gate, receipt, signal) => {
      const run = this.runs.find(r => r.id === id), agent = run && this.agent(run.agentId);
      const problem = this.noApproval(run);
      if (problem || !agent) throw new Error(problem);
      return gate.approve(receipt, { ...this.control(agent, signal), runId: id }, [change], allow, agent.grants, by(agent));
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
    if (this.live.size || this.acting) return no('Notes are being changed. Try again in a moment.');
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
    return !agent ? 'The teammate of this run was removed, so what still waits can only be left out.'
      : agent.revision !== run.revision ? 'The teammate was changed after this run, so what still waits can only be left out.' : this.cannot(agent);
  }

  // Showing

  private agent(id: string) { return this.agents.find(a => a.id === id); }
  /** Throws, and changes nothing, when it cannot be saved. */
  private keep(agents: Agent[], on = this.on) { saveFile(this.file, { on, agents }); this.agents = agents; }
  /** The notes and the gate's own record are right even if this fails, so it is only said. */
  private keepLog() { try { this.log!.save(this.runs); this.logProblem = ''; } catch (error) { this.logProblem = `The list of runs could not be saved. ${why(error)}`; } }

  /** Memory was read again: plans are made again, so the screen shows what would go now. */
  memoryChanged() { this.emit(); }
  private emit() { this.refresh(); for (const listener of [...this.listeners]) listener(); }

  private refresh() {
    const { gate } = this;
    const named = new Set(this.runs.map(r => r.id));
    // A receipt nobody remembers is still shown, with everything it changed.
    const lost = [...this.receipts.values()].filter(r => !named.has(r.id)).map((r): SavedRun =>
      ({ id: r.id, agentId: '', revision: '', agent: 'Unknown teammate', task: '', model: '', started: r.started, stage: 'answered', message: '' }));
    this.view = {
      on: this.on, problem: this.problem,
      historyProblems: [...new Set([...gate?.historyProblems ?? [], gate?.propertyProblem ?? '', this.logProblem])].filter(Boolean),
      ais: AGENT_AIS.map(({ id, name, adds, where }) => ({ id, name, adds, where })), seconds: RUN_SECONDS, most: MOST_AT_ONCE,
      agents: this.agents.map(({ id, name, job, instructions, model, enabled, grants, ...agent }) => ({
        ...agent.ask && { ask: agent.ask }, id, ai: aiOf(agent).id, version: this.saves.get(id) ?? 0, name, job, instructions, model, enabled, folders: grants.map(({ path, edit, create, scope }) => ({ path, edit, create, ...(scope && { whole: true as const }) })),
        problem: this.cannot({ id, name, job, instructions, model, enabled, grants, ...agent }),
      })),
      runs: this.on ? [...this.runs, ...lost].map(run => this.show(run)).sort((a, b) => b.startedAt - a.startedAt) : [],
      handoffs: this.on ? [...this.waiting.values()].reverse().map(w => this.showWaiting(w)) : [],
    };
  }

  private showWaiting({ id, madeAt, from, to, question, step, plan, problem }: Waiting) {
    const source = this.runs.find(r => r.id === from)!;
    return { id, madeAt, from, fromAgentId: source.agentId, fromAgent: source.agent, to, toAgent: this.agent(to)!.name, question, step, plan, problem: problem || this.stale(plan, from) };
  }

  /** Why a waiting plan would be refused now: the checks of a press, with nothing watched or sent. */
  private stale(plan: Plan, from: string) {
    const job = this.plans.get(plan), { gate } = this;
    if (!job || !gate) return '';
    if (plan.text !== job.text) return 'The text is not the one that was made.';
    try {
      return this.mayNotPass(job.agent, this.runs.find(r => r.id === from), this.look(job.agent, undefined, [from]))
        || (this.allowed(job.agent) && this.recheck(job, gate) ? '' : changedSince(job));
    } catch { return changedSince(job); }
  }

  private passedBy(id: string) { return this.runs.find(r => r.id === id); }

  private show(run: SavedRun): AgentRun {
    const active = this.live.get(run.id);
    const receipt = active ? undefined : this.receipts.get(run.id), entries = receipt?.entries ?? [];
    const waits = entries.some(e => e.state === 'held'), noteChanges = active ? run.stage === 'changing' ? 'unknown' : 'none' : changed(run, receipt);
    const spoke = run.reply || lost(run);
    // Nothing the agent wanted could be done. Its reply may well say otherwise, so this must not look like a success.
    const refused = noteChanges === 'none' && entries.length > 0 && entries.every(e => e.state === 'conflict');
    const state: AgentRun['state'] = active ? run.stage === 'changing' ? 'changing' : 'working'
      : run.stage === 'interrupted' || entries.some(e => stateOf(e) === 'interrupted') ? 'interrupted'
      : waits ? 'needs-you' : run.stage === 'answered' && !refused ? 'done' : run.stage === 'stopped' ? 'stopped' : 'failed';
    return {
      id: run.id, agentId: run.agentId, agent: run.agent, by: aiOf(run).name, task: run.task, model: run.model, startedAt: run.started, state,
      message: active ? '' : [
        run.message, receipt && (entries.length || !spoke) && summary(receipt, run.stage === 'stopped' && !run.message),
        (refused || (receipt && !entries.length && spoke)) && `${UNCHANGED}.`,
        // Runs of 0.3.0 and before have no `from`: those agents were never asked to say it.
        run.stage === 'answered' && run.from && run.agentId && !spoke && !refused && UNSAID,
        run.handoff && !run.handoff.own && !run.task && `The message of ${this.passedBy(run.handoff.run)?.agent ?? 'another teammate'} that it was given cannot be read.`,
        lost(run) ? 'The reply could not be read.' : run.replyLength && `The reply had ${run.replyLength.toLocaleString('en')} characters, so only its beginning was kept.`,
      ].filter(Boolean).join(' '),
      reply: active ? '' : run.reply ?? '', noteChanges, leftOut: keptOut(run), took: [...run.took ?? []],
      handoff: run.handoff ? { run: run.handoff.run, step: run.handoff.step, agent: this.passedBy(run.handoff.run)?.agent ?? 'Unknown teammate' } : null,
      activity: active?.activity ?? '', stopping: active?.control.signal.aborted ?? false, written: [...active?.written ?? []],
      version: receipt ? versionOf(receipt) : '', changes: entries.map(changeOf), noApproval: this.noApproval(run),
    };
  }
}

/** Whose permission to ask for. Codex's is just the model, as before there was a choice. */
const by = (agent: Agent) => agent.ai ? { ai: agent.ai, model: agent.model } : agent.model;

/** How a passed reply goes into the text: as information beside a question, or as the task itself. */
const passedOn = (source: SavedRun, { question }: { question: string }) => ({ from: source.agent, ...question && { reply: source.reply! },
  // The AI that gets it, and the user who approves it, have to see that this is not the whole of it.
  ...source.replyLength && { note: `\n[Cut here. Only the first ${source.reply!.length.toLocaleString('en')} of ${source.replyLength.toLocaleString('en')} characters are included.]` } });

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

/** One line for each memory, without the two lines around them. */
const memoryLines = (block: string) => block ? block.split('\n').slice(1, -1) : [];
const keptOut = (run: SavedRun) => run.leftOut !== undefined && run.leftOut !== false;

type Origin = NonNullable<SavedRun['from']>;
/** The same folder or note counts once, but not if anything recorded about it differs. */
const distinct = <T>(list: T[]): T[] => [...new Map(list.map(it => [JSON.stringify(it), it])).values()];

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
const changedSince = ({ earlier }: Job) => `${earlier.length ? 'A note, its permissions or an earlier message' : 'A note or its permissions'} changed. Look at the text again.`;
const minute = (time: number) => new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, 16).replace('T', ' ');

function changeOf(entry: Entry): AgentChange {
  const done = entry.steps.filter(s => s.state === 'done'), pathOf = (s: Entry['steps'][number]) => joinPath(s.grant.path, s.name);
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
  return entries.length ? parts.join(' ') : 'The teammate proposed no change.';
}

const UNREADABLE = 'The list of teammates on this computer cannot be read, so teammates stay off. Nothing in it was changed.';

/** The file can be damaged or changed by hand. If one agent in it is not whole, none is used. The gate checks each folder again before use. */
function isAgent(value: unknown): value is Agent {
  const a = value as Agent, text = (...all: unknown[]) => all.every(s => typeof s === 'string');
  return !!a && typeof a === 'object' && text(a.id, a.revision, a.name, a.job, a.instructions, a.model, a.tool) && !!a.id && !!a.revision && typeof a.enabled === 'boolean'
    && (!a.model || isModelName(a.model)) && (a.ask === undefined || text(a.ask)) && (a.ai === undefined || AGENT_AIS.some(it => it.id === a.ai)) && Array.isArray(a.grants) && a.grants.length > 0
    && a.grants.every(g => !!g && text(g.path, g.identity) && typeof g.edit === 'boolean' && typeof g.create === 'boolean'
      && (g.scope === undefined ? g.path !== TOP : g.scope === 'vault' && g.path === TOP));
}
