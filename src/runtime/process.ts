import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import type { ExecResult } from '../providers/types';

export const posix = process.platform !== 'win32';

/** Every process starts here: fixed file and argument list, never a shell string. */
export function start(file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): ChildProcess {
  // On macOS and Linux each run leads its own process group, so stopping it reaches its helpers too.
  return spawn(file, args, { cwd, env, shell: false, detached: posix, windowsHide: true, stdio: 'pipe' });
}

export function signalTree(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    if (posix) process.kill(-pid, signal);
    else execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } catch { /* already gone */ }
}

/** For short status commands. Always resolves, and never outlives its time limit. */
export function exec(file: string, args: string[], env: NodeJS.ProcessEnv, cwd: string, ms: number): Promise<ExecResult> {
  return new Promise(resolve => {
    let child: ChildProcess;
    const out = { stdout: '', stderr: '' };
    try { child = start(file, args, env, cwd); }
    catch (error) { resolve({ code: null, stdout: '', stderr: String(error) }); return; }
    let done = false, exited = false;
    // Once it has exited, its number may belong to another program.
    const kill = () => { if (!exited) signalTree(child.pid, 'SIGKILL'); };
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      kill();
      resolve({ code, ...out });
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
    // A background helper can hold the pipes open after the command itself is done.
    child.on('exit', code => { kill(); exited = true; setTimeout(() => finish(code), 300); });
  });
}
