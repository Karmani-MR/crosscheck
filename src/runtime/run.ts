import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { FailureReason, Model, Outcome, Provider, ProviderEvent, Session } from '../providers/types';
import { RUN_FOLDER, type Leftovers } from './leftovers';
import { envFor, host, locate, type Host } from './locate';
import { exec, signalTree, start } from './process';

export interface RunInput {
  provider: Provider;
  prompt: string;
  /** JSON Schema for the reply. Used only by providers that support one. */
  schema?: object;
  model?: string;
  /** Path chosen in settings, if any. */
  file?: string;
  timeoutSeconds: number;
  /** Aborting it stops the run. */
  signal?: AbortSignal;
  onEvent?(event: ProviderEvent): void;
  leftovers?: Leftovers;
  host?: Host;
  /** Pauses between SIGINT, SIGTERM and SIGKILL. */
  graceMs?: number;
}

const MAX_LINE = 8 * 1024 * 1024;
const live = new Set<number>();
/** Every run from its first check on, so that closing also stops one that has not started its tool yet. */
const runs = new Set<AbortController>();

export type Health =
  | { state: 'missing' | 'bad-setting' | 'signed-out' | 'broken'; message: string; file?: string }
  /** Signed in is not the same as working. Only an answered run proves that. */
  | { state: 'signed-in' | 'unknown'; message: string; file: string; version: string };

export async function check(provider: Provider, setting = '', on: Host = host): Promise<Health> {
  const located = await locate(provider, setting, on);
  if (!located.found) return { state: located.reason, message: located.message };
  const { file } = located;
  const env = await envFor(file, on);
  const [version, auth] = await Promise.all([
    exec(file, ['--version'], env, tmpdir(), 15000), exec(file, provider.auth.args, env, tmpdir(), 15000),
  ]);
  if (version.code !== 0) return { state: 'broken', file, message: `${provider.name} was found but did not start. ${tidy(version.stderr)}` };
  if (!provider.identity.test(version.stdout + version.stderr)) {
    return { state: 'unknown', file, version: '', message: `The program at this path does not say it is ${provider.name}. Check the path.` };
  }
  const state = provider.auth.read(auth);
  if (state === 'signed-out') return { state, file, message: signInMessage(provider) };
  return {
    state, file, version: tidy(version.stdout.split('\n')[0] ?? ''),
    message: state === 'signed-in' ? 'Signed in. Not tested with a question yet.' : 'Found, but its sign-in could not be checked.',
  };
}

/** Empty when the tool is missing or cannot list its models. */
export async function listModels(provider: Provider, setting = '', on: Host = host): Promise<readonly Model[]> {
  if (!provider.models) return [];
  if (!('args' in provider.models)) return provider.models;
  const located = await locate(provider, setting, on);
  if (!located.found) return [];
  const result = await exec(located.file, provider.models.args, await envFor(located.file, on), tmpdir(), 15000);
  try { return provider.models.read(result); } catch { return []; }
}

const signInMessage = (provider: Provider) =>
  `${provider.name} is signed out. Run "${provider.signInCommand}" in a terminal, then check again.`;

export async function run(input: RunInput): Promise<Outcome> {
  const control = new AbortController();
  const abort = () => control.abort();
  runs.add(control);
  input.signal?.addEventListener('abort', abort);
  if (input.signal?.aborted) abort();
  try { return await attempt({ ...input, signal: control.signal }); }
  finally { runs.delete(control); input.signal?.removeEventListener('abort', abort); }
}

async function attempt(input: RunInput): Promise<Outcome> {
  const { provider, signal } = input;
  const on = input.host ?? host;
  const early = (status: Exclude<Outcome['status'], 'answered'>, message: string): Outcome =>
    ({ status, message, partial: '', mayStillBeRunning: false });

  if (input.model && !/^[\w][\w./:@-]*$/.test(input.model)) return early('failed', 'That model name has characters that are not allowed.');
  const located = await locate(provider, input.file, on);
  if (!located.found) return early('missing', located.message);
  const env = await envFor(located.file, on);
  if (signal?.aborted) return early('stopped', 'Stopped before it started.');
  const auth = provider.auth.read(await exec(located.file, provider.auth.args, env, tmpdir(), 15000));
  if (auth === 'signed-out') return early('signed-out', signInMessage(provider));
  if (signal?.aborted) return early('stopped', 'Stopped before it started.');

  // An empty folder, so tools do not pick up instruction files from the vault.
  const cwd = await mkdtemp(path.join(tmpdir(), RUN_FOLDER));
  try {
    const schemaFile = input.schema && provider.structure === 'schema' ? path.join(cwd, 'reply.schema.json') : undefined;
    if (schemaFile) await writeFile(schemaFile, JSON.stringify(input.schema));
    // Nothing may be waited for between this check and the start.
    if (signal?.aborted) return early('stopped', 'Stopped before it started.');
    return await supervise(input, located.file, env, cwd, schemaFile);
  }
  catch (error) { return early('failed', `${provider.name} could not start. ${tidy(String(error))}`); }
  finally { await rm(cwd, { recursive: true, force: true }).catch(() => {}); }
}

function supervise(input: RunInput, file: string, env: NodeJS.ProcessEnv, cwd: string, schemaFile?: string): Promise<Outcome> {
  const { provider, signal } = input;
  const grace = input.graceMs ?? 4000;
  return new Promise((resolve, reject) => {
    const child = start(file, provider.args({ model: input.model, timeoutSeconds: input.timeoutSeconds, schemaFile }), env, cwd);
    const parse = provider.parser();
    const decoder = new StringDecoder('utf8');
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number, act: () => void) => { timers.push(setTimeout(act, ms)); };
    let buffer = '', stderr = '', answer = '';
    let session: Session | undefined;
    let end: Extract<ProviderEvent, { type: 'end' }> | undefined;
    let remoteEnded = false, settled = false, exited = false;
    let why: 'stopped' | 'timed-out' | 'flooded' | undefined;

    const pid = child.pid;
    if (pid) { live.add(pid); input.leftovers?.add(pid, cwd); }

    // Once it has exited, its number may belong to another program.
    const kill = (name: NodeJS.Signals) => { if (!exited) signalTree(pid, name); };

    const stop = (reason: NonNullable<typeof why>) => {
      if (why || settled) return;
      why = reason;
      kill('SIGINT');
      after(grace, () => kill('SIGTERM'));
      after(grace * 2, () => kill('SIGKILL'));
      // Even a process that cannot be killed must not leave the UI waiting.
      after(grace * 2 + 1000, () => finish(null));
    };
    const aborted = () => stop('stopped');

    const read = (line: string) => {
      // One odd line from a tool must not take the app down with it.
      try { return parse(line.trim()); } catch { return []; }
    };
    const take = (line: string) => {
      for (const event of read(line)) {
        if (event.type === 'answer') answer = event.text;
        if (event.type === 'session') session = { id: event.id, url: event.url };
        if (event.type === 'remote-ended') remoteEnded = true;
        if (event.type === 'end' && !end) {
          end = event;
          // It said it is done. Do not wait forever for it to exit.
          after(grace, () => kill('SIGTERM'));
          after(grace * 2, () => finish(null));
        }
        try { input.onEvent?.(event); } catch { /* a display error must not lose the run */ }
      }
    };

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      buffer += decoder.end();
      if (buffer) take(buffer);
      // After the last line, which can set timers of its own.
      timers.forEach(clearTimeout);
      signal?.removeEventListener('abort', aborted);
      kill('SIGKILL');
      // The question may have arrived before the tool said a word, so only its own word ends the doubt.
      const mayStillBeRunning = provider.runsIn === 'cloud' && !remoteEnded;
      const fail = (status: Exclude<Outcome['status'], 'answered'>, message: string) => resolve({
        status, message, partial: answer, session, mayStillBeRunning,
      });
      // A finished answer wins over a stop that arrived a moment too late.
      if (end?.ok && answer.trim()) return resolve({ status: 'answered', text: answer, session });
      if (why === 'stopped') return fail('stopped', mayStillBeRunning ? 'You stopped waiting for this answer.' : 'You stopped this run.');
      if (why === 'timed-out' || code === 124) return fail('timed-out', `${provider.name} did not finish in ${input.timeoutSeconds} seconds.`);
      if (why === 'flooded') return fail('failed', `${provider.name} sent more output than can be handled.`);
      if (end && !end.ok) {
        const status: FailureReason = end.reason;
        return fail(status, status === 'signed-out' ? signInMessage(provider) : tidy(end.message));
      }
      if (end) return fail('failed', `${provider.name} finished without an answer.`);
      fail('failed', `${provider.name} ended before finishing its answer${code === null ? '' : ` (exit ${code})`}. ${tidy(stderr)}`.trim());
    };

    child.on('error', error => { if (pid) finish(null); else { settled = true; timers.forEach(clearTimeout); reject(error); } });
    child.stdout!.on('data', (chunk: Buffer) => {
      if (settled) return;
      buffer += decoder.write(chunk);
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      lines.forEach(take);
      if (buffer.length > MAX_LINE) { buffer = ''; stop('flooded'); }
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('close', finish);
    child.on('exit', code => {
      // Helpers it left behind are reached now or not at all. Later its number may belong to another program.
      kill('SIGKILL');
      exited = true;
      if (pid) { live.delete(pid); input.leftovers?.remove(pid); }
      if (!settled) after(500, () => finish(code));
    });
    // The program may exit before reading everything. That shows up as its exit code.
    child.stdin!.on('error', () => {});
    child.stdin!.end(input.prompt);

    signal?.addEventListener('abort', aborted);
    if (signal?.aborted) aborted();
    // The provider gets the first chance to time out cleanly.
    after(input.timeoutSeconds * 1000 + (provider.runsIn === 'cloud' ? 5000 : 0), () => { if (!end) stop('timed-out'); });
  });
}

/** For plugin unload and app quit, where there is no time to wait. */
export function stopAllNow() {
  for (const control of runs) control.abort();
  for (const pid of live) signalTree(pid, 'SIGKILL');
  live.clear();
}

/** Short, single-purpose error text: no colour codes, keys, tokens or home folder. */
export function tidy(text: string, home = host.home): string {
  return text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\b(sk|pplx|xai|ghp|gho|github_pat)[-_][\w-]{8,}/g, '[hidden]')
    .replace(/(bearer\s+|(?:api[-_ ]?key|token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',]+/gi, '$1[hidden]')
    .split(home).join('~')
    .trim().slice(0, 500);
}
