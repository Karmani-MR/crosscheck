import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** What is kept about a run besides the gate's receipt. `revision` is that of the agent when it ran. */
export interface SavedRun {
  id: string; agentId: string; revision: string; agent: string; task: string; model: string; started: number;
  /** Written before each stage begins, so a run that was cut off can be told from one that ended. */
  stage: 'working' | 'changing' | 'answered' | 'stopped' | 'failed' | 'interrupted';
  message: string;
  /** What the agent said, without characters nobody can see. Like `from`, not in runs of 0.3.0 and before, which keep both as they are. */
  reply?: string;
  /** How long the reply was, if it was cut. */
  replyLength?: number;
  /** Every folder that what was sent came from, also through earlier messages. A later task gets this run only if the agent may still read them all. */
  from?: { path: string; identity: string }[];
}

/** A private folder on this computer, outside the vault: it must not sync, and must outlive the plugin. Without `make`, an empty text if it is not there. */
export function privateFolder(vault: string, make = true, env = process.env, home = homedir()): string {
  const base = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Crosscheck')
    : path.join(env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local/state'), 'crosscheck');
  const folder = path.join(base, createHash('sha256').update(vault).digest('hex').slice(0, 16));
  if (!make && !existsSync(folder)) return '';
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return realpathSync.native(folder);
}

const text = (value: unknown) => typeof value === 'string';
const optional = (value: unknown, test: (value: unknown) => boolean) => value === undefined || test(value);
const STAGES = ['working', 'changing', 'answered', 'stopped', 'failed', 'interrupted'];

/** Every run ever started here, in one small file. Unlike the note texts it is not signed: it labels receipts and says what was said, and never allows a change. */
export class AgentLog {
  private file: string;
  constructor(folder: string) { this.file = path.join(folder, 'runs.json'); }

  load(): SavedRun[] {
    const runs = readFile(this.file, UNREADABLE, []);
    if (!Array.isArray(runs) || !runs.every(r => r && [r.id, r.agentId, r.revision, r.agent, r.task, r.model, r.message].every(text)
      && typeof r.started === 'number' && STAGES.includes(r.stage) && optional(r.reply, text) && optional(r.replyLength, n => typeof n === 'number')
      && optional(r.from, f => Array.isArray(f) && f.every(g => g && [g.path, g.identity].every(text))))) throw new Error(UNREADABLE);
    return runs as SavedRun[];
  }

  /** Throws when it cannot be written: a run that leaves no trace must not start. */
  save(runs: SavedRun[]) { saveFile(this.file, runs); }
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

const UNREADABLE = 'The list of earlier agent runs on this computer cannot be read, so agents stay off. Nothing in it was changed.';
