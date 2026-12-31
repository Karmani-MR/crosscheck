// Stands in for an Obsidian that crashes during a run. Arguments: the vault, the tool, the system, and when: 'before' the program starts, or 'after' it answered in part.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

const [vault, file, system, when] = process.argv.slice(2) as [string, string, NodeJS.Platform, 'before' | 'after'];
const { spawn } = childProcess, crash = () => process.kill(process.pid, 'SIGKILL');
let started = 0;
// The first one is the sign-in check.
childProcess.spawn = ((...args: Parameters<typeof spawn>) => { if (when === 'before' && started++) crash(); return spawn(...args); }) as typeof spawn;
syncBuiltinESMExports();
// Only what the plugin does on Windows. Windows itself is not tried here.
Object.defineProperty(process, 'platform', { value: system });
const { codex } = await import('../../src/providers/codex');
const { crashFile } = await import('../../src/app/crash-file');
const { Leftovers } = await import('../../src/runtime/leftovers');
const { run } = await import('../../src/runtime/run');
void run({
  provider: codex, prompt: 'hello', file, timeoutSeconds: 60, leftovers: new Leftovers(crashFile('crosscheck', vault)),
  host: { env: process.env, home: '/', shellPath: async () => '' }, onEvent: event => { if (event.type === 'answer') crash(); },
});
