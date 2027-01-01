import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { NoteBehind } from './earlier-notes';

/** What is kept about a run besides the gate's receipt. `revision` is that of the agent when it ran. */
export interface SavedRun {
  id: string; agentId: string; revision: string; agent: string; task: string; model: string; started: number; /** The AI it ran on. Absent for Codex. */ ai?: string;
  /** Written before each stage begins, so a run that was cut off can be told from one that ended. */
  stage: 'working' | 'changing' | 'answered' | 'stopped' | 'failed' | 'interrupted';
  message: string;
  /** What the agent said, without characters nobody can see. Like `from`, not in runs of 0.3.0 and before, which keep both as they are. */
  reply?: string;
  /** Set once the reply is in a file of its own: its SHA-256. With no `reply` beside it, that file is gone or was changed. */
  replyHash?: string;
  /** How long the reply was, if it was cut. */
  replyLength?: number;
  /** The user keeps this run out of later tasks. Not checked on loading: anything here but `false` keeps it out. */
  leftOut?: unknown;
  /** Every folder that what was sent came from, also through earlier messages. A later task gets this run only if the agent may still read them all. */
  from?: { path: string; identity: string }[];
  /**
   * Every note whose text was sent, also the ones behind earlier messages, so a list is passed on and never gets shorter. For checks only, never sent.
   * Anything else a note holds here is kept and passed on as it is.
   */
  notes?: NoteBehind[];
  /** The notes this run itself was sent, each with the SHA-256 of its text as it was sent, so with likely keys hidden. The text is not kept here. Without it, as in runs from before, nobody can tell whether a note was changed since. */
  sent?: { path: string; print: string }[];
  /** The IDs of the earlier runs that went along. If one of them is out of date, so is this one. */
  took?: string[];
  /** Those of `took` whose reply went along, not only the task and the record. Without it, as in runs from before, each of them that had a reply counts. */
  quoted?: string[];
  /** The SHA-256 of each memory line that went with this run, never the words. Its reply can quote them. Empty if none went. Absent in runs from before: nobody can tell what they got. */
  memory?: string[];
  /**
   * Set when the run began with another agent's reply: that run, how often the work had been passed on, and the SHA-256 of the reply that was passed.
   * `own`: the task is the user's question. Without it the task is that reply, which is not written here: `task` is read from the file of the source run,
   * and is empty when that file no longer holds what was passed.
   */
  handoff?: { run: string; step: number; own?: boolean; hash?: string };
}

export function privatePath(vault: string, env = process.env, home = homedir()): string {
  const base = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Crosscheck')
    : path.join(env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local/state'), 'crosscheck');
  return path.join(base, createHash('sha256').update(vault).digest('hex').slice(0, 16));
}

/** A private folder on this computer, outside the vault: it must not sync, and must outlive the plugin. Without `make`, an empty text if it is not there. */
export function privateFolder(vault: string, make = true, env = process.env, home = homedir()): string {
  const folder = privatePath(vault, env, home);
  if (!make && !existsSync(folder)) return '';
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return realpathSync.native(folder);
}

const text = (value: unknown) => typeof value === 'string';
const optional = (value: unknown, test: (value: unknown) => boolean) => value === undefined || test(value);
const STAGES = ['working', 'changing', 'answered', 'stopped', 'failed', 'interrupted'];

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/**
 * Every run ever started here, in one file, and each reply in one of its own: the first is written whole several times in each run.
 * Unlike the note texts neither is signed. They label receipts and say what was said, and never allow a change.
 */
export class AgentLog {
  private file: string;
  private replies: string;
  constructor(folder: string) { this.file = path.join(folder, 'runs.json'); this.replies = path.join(folder, 'replies'); }

  /** Never the ID itself: the list can be changed by hand, and must not lead to a file elsewhere. */
  private replyFile(id: string) { return path.join(this.replies, `${digest(id).slice(0, 32)}.json`); }

  /** Throws if replies would be read or written somewhere else, through a link. */
  ready() {
    try { if (lstatSync(this.replies).isDirectory() && realpathSync.native(this.replies) === this.replies) return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; }
    throw new Error('The place for replies on this computer is not a folder of its own, for example because it is a link. Nothing was read or written there.');
  }

  private replyOf(run: SavedRun): string | undefined {
    try {
      this.ready();
      const reply = readFile(this.replyFile(run.id), UNREADABLE, null);
      return typeof reply === 'string' && digest(reply) === run.replyHash ? reply : undefined;
    } catch { return undefined; }
  }

  /** Whether the reply with this SHA-256 is still the one this run has, read from its file now. */
  holds(run: SavedRun, hash: string | undefined) {
    const reply = run.replyHash === undefined ? run.reply : this.replyOf(run);
    return !!reply && digest(reply) === hash;
  }

  load(): SavedRun[] {
    const runs = readFile(this.file, UNREADABLE, []);
    if (!Array.isArray(runs) || !runs.every(r => r && [r.id, r.agentId, r.revision, r.agent, r.task, r.model, r.message].every(text)
      && typeof r.started === 'number' && STAGES.includes(r.stage) && optional(r.ai, text) && optional(r.reply, text) && optional(r.replyHash, text) && optional(r.replyLength, n => typeof n === 'number')
      && [r.from, r.notes].every(list => optional(list, l => Array.isArray(l) && l.every(it => it && [it.path, it.identity].every(text))))
      && optional(r.sent, l => Array.isArray(l) && l.every(it => it && [it.path, it.print].every(text))) && optional(r.took, l => Array.isArray(l) && l.every(text)) && optional(r.quoted, l => Array.isArray(l) && l.every(text)) && optional(r.memory, l => Array.isArray(l) && l.every(text))
      && optional(r.handoff, h => !!h && text((h as SavedRun['handoff'])!.run) && typeof (h as SavedRun['handoff'])!.step === 'number' && optional((h as SavedRun['handoff'])!.own, o => typeof o === 'boolean') && optional((h as SavedRun['handoff'])!.hash, text)))) throw new Error(UNREADABLE);
    for (const run of runs as SavedRun[]) {
      if (run.replyHash === undefined) continue;
      delete run.reply;
      // One lost reply is no reason to keep agents off. The run says so.
      const reply = this.replyOf(run);
      if (reply !== undefined) run.reply = reply;
    }
    this.takeUpPassed(runs as SavedRun[]);
    return runs as SavedRun[];
  }

  /** Gives each run that began with a passed reply its task again, from the source, and only if that is still what was passed. */
  private takeUpPassed(runs: SavedRun[]) {
    const byId = new Map(runs.map(r => [r.id, r]));
    let copied = false;
    for (const run of runs) {
      const { handoff } = run;
      if (!handoff) continue;
      const source = byId.get(handoff.run);
      // An earlier build of this wrote no hash, and the passed reply itself as the task. That copy is taken out of the list.
      if (handoff.hash === undefined) {
        handoff.hash = handoff.own ? source?.replyHash : digest(run.task);
        copied ||= !handoff.own;
      }
      if (!handoff.own) run.task = source?.reply && digest(source.reply) === handoff.hash ? source.reply : '';
    }
    if (copied) try { this.save(runs); } catch { /* The next save leaves it out too. */ }
  }

  /** Throws when it cannot be written: a run that leaves no trace must not start. */
  save(runs: SavedRun[]) {
    // First the new replies, so the list never names one that is not there.
    const fresh = new Map(runs.filter(r => r.reply && !r.replyHash).map(r => [r, digest(r.reply!)]));
    // Before anything that could write or clean up there.
    if (fresh.size) { this.ready(); mkdirSync(this.replies, { recursive: true, mode: 0o700 }); }
    try {
      for (const run of fresh.keys()) saveFile(this.replyFile(run.id), run.reply);
      // A passed reply is only in the file of the run that gave it, never a second time here.
      saveFile(this.file, runs.map(r => {
        const kept = r.handoff && !r.handoff.own ? { ...r, task: '' } : r;
        return r.reply ? { ...kept, reply: undefined, replyHash: r.replyHash ?? fresh.get(r) } : kept;
      }));
    } catch (error) {
      for (const run of fresh.keys()) try { rmSync(this.replyFile(run.id), { force: true }); } catch { /* The first problem is the one to report. */ }
      throw error;
    }
    for (const [run, hash] of fresh) run.replyHash = hash;
  }
}

/** `none` when there is no such file. */
export function readFile(file: string, unreadable: string, none: unknown): unknown {
  try {
    if (!lstatSync(file).isFile()) throw new Error();
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return none;
    throw new Error(unreadable);
  }
}

/** Whole or not at all, and on the disk when it returns. */
export function saveFile(file: string, value: unknown) {
  const next = `${file}.${randomUUID()}`;
  try {
    writeFileSync(next, JSON.stringify(value), { mode: 0o600, flag: 'wx', flush: true });
    renameSync(next, file);
  } catch (error) {
    try { rmSync(next, { force: true }); } catch { /* The first problem is the one to report. */ }
    // Without the path, which means nothing to the user: "EACCES: permission denied, open '/...'".
    throw new Error(`${(error as Error).message.split(', ')[0]}.`);
  }
}

const UNREADABLE = 'The list of earlier teammate runs on this computer cannot be read, so teammates stay off. Nothing in it was changed.';
