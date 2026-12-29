import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/** What is kept about a run besides the gate's receipt. `revision` is that of the agent when it ran. */
export interface SavedRun {
  id: string; agentId: string; revision: string; agent: string; task: string; model: string; started: number;
  /** Written before each stage begins, so a run that was cut off can be told from one that ended. */
  stage: 'working' | 'changing' | 'answered' | 'stopped' | 'failed' | 'interrupted';
  message: string;
}

/** A private folder on this computer, outside the vault: it must not sync, and must outlive the plugin. */
export function privateFolder(vault: string, env = process.env, home = homedir()): string {
  const base = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Crosscheck')
    : path.join(env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local/state'), 'crosscheck');
  const folder = path.join(base, createHash('sha256').update(vault).digest('hex').slice(0, 16));
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return realpathSync.native(folder);
}

const text = (value: unknown) => typeof value === 'string';
const STAGES = ['working', 'changing', 'answered', 'stopped', 'failed', 'interrupted'];

/** Every run ever started here, in one small file. Unlike the note texts it is not signed: it only labels receipts and never allows anything. */
export class AgentLog {
  private file: string;
  constructor(folder: string) { this.file = path.join(folder, 'runs.json'); }

  load(): SavedRun[] {
    let raw: string;
    try {
      if (!lstatSync(this.file).isFile()) throw new Error();
      raw = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error(UNREADABLE);
    }
    let runs: unknown;
    try { runs = JSON.parse(raw); } catch { throw new Error(UNREADABLE); }
    if (!Array.isArray(runs) || !runs.every(r => r && [r.id, r.agentId, r.revision, r.agent, r.task, r.model, r.message].every(text)
      && typeof r.started === 'number' && STAGES.includes(r.stage))) throw new Error(UNREADABLE);
    return runs as SavedRun[];
  }

  /** Throws when it cannot be written: a run that leaves no trace must not start. */
  save(runs: SavedRun[]) {
    const next = `${this.file}.${randomUUID()}`;
    writeFileSync(next, JSON.stringify(runs), { mode: 0o600, flag: 'wx' });
    renameSync(next, this.file);
  }
}

const UNREADABLE = 'The list of earlier agent runs on this computer cannot be read, so agents stay off. Nothing in it was changed.';
