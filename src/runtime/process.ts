import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import type { ExecResult } from '../providers/types';

export const posix = process.platform !== 'win32';

/** Every process still running, short checks included. */
const running = new Set<ChildProcess>();
/** How to end everything else that is under way. */
const others = new Set<() => void>();
let closing = false;

/** Throws when closing. Otherwise `stop` is called on closing, until the returned function is. */
export function whileOpen(stop: () => void): () => void {
  if (closing) throw new Error('Crosscheck is closing.');
  others.add(stop);
  return () => { others.delete(stop); };
}

/** Every process starts here: fixed file and argument list, never a shell string. `out` is an open file that takes its output. */
export function start(file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, out?: number): ChildProcess {
  if (closing) throw new Error('Crosscheck is closing.');
  // On macOS and Linux each run leads its own process group, so stopping it reaches its helpers too.
  const child = spawn(file, args, { cwd, env, shell: false, detached: posix, windowsHide: true, stdio: ['pipe', out ?? 'pipe', 'pipe'] });
  if (child.pid) {
    running.add(child);
    child.on('exit', () => running.delete(child));
  }
  return child;
}

/** For plugin unload and app quit, where there is no time to wait. Nothing can start after it: a restarted plugin is loaded anew. */
export function stopAllNow() {
  closing = true;
  for (const child of running) signalTree(child.pid, 'SIGKILL');
  for (const stop of [...others]) stop();
}

export function signalTree(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    if (posix) process.kill(-pid, signal);
    else execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } catch { /* already gone */ }
}

/** Call when it is known to be gone, in case Obsidian dropped that news. Its number must not be stopped later. */
export const ended = (child: ChildProcess) => { running.delete(child); };

/** Whether no program has this number any more. */
export function isGone(pid: number): boolean {
  try { process.kill(pid, 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}

/** What `work` gives, or undefined as soon as the user stops it. */
export function unlessStopped<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stopped = () => resolve(undefined);
    if (signal.aborted) stopped(); else signal.addEventListener('abort', stopped, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stopped));
  });
}

/** For short status commands. Always resolves, and never outlives its time limit or a stop. */
export function exec(file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, ms: number, signal?: AbortSignal): Promise<ExecResult> {
  return new Promise(resolve => {
    let child: ChildProcess;
    const out = { stdout: '', stderr: '' };
    try { child = start(file, args, env, cwd); }
    catch (error) { resolve({ code: null, stdout: '', stderr: String(error) }); return; }
    let done = false, exited = false;
    const ended = new Promise<void>(end => { child.on('exit', () => end()); child.on('error', () => end()); });
    // Once it has exited, its number may belong to another program.
    const kill = () => { if (!exited) signalTree(child.pid, 'SIGKILL'); };
    const stopped = () => finish(null);
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', stopped);
      clearTimeout(timer);
      kill();
      resolve({ code, ...out, ended });
    };
    const timer = setTimeout(() => { out.stderr += '\nTimed out.'; finish(null); }, ms);
    for (const name of ['stdout', 'stderr'] as const) {
      child[name]!.setEncoding('utf8');
      child[name]!.on('data', (chunk: string) => { if (out[name].length < 4 * 1024 * 1024) out[name] += chunk; });
    }
    child.stdin!.on('error', () => {});
    child.stdin!.end();
    child.on('error', error => { out.stderr += error.message; finish(null); });
    child.on('close', finish);
    signal?.addEventListener('abort', stopped);
    if (signal?.aborted) stopped();
    // A background helper can hold the pipes open after the command itself is done.
    child.on('exit', code => { kill(); exited = true; setTimeout(() => finish(code), 300); });
  });
}
