import { closeSync, fstatSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fillModel, plain, type AnyAi } from '../providers/own';
import { isModelName, type FailureReason, type Model, type Outcome, type Provider, type ProviderEvent, type Session } from '../providers/types';
import { RUN_FOLDER, type Leftovers } from './leftovers';
import { NO_CONTACT, type Vault } from './key';
import { envFor, host, locate, runnable, type Host } from './locate';
import { exec, refusal, signalTree, start, unlessStopped } from './process';
import { askServer, reachServer } from './server';
import { MAX_ANSWER, tidy } from './text';

export interface RunInput {
  provider: AnyAi;
  prompt: string;
  /** JSON Schema for the reply. Used only by providers that support one. */
  schema?: object;
  model?: string;
  /** Lets a built-in tool use the memory it keeps by itself. */
  memory?: boolean;
  /** Path chosen in settings, if any. */
  file?: string;
  timeoutSeconds: number;
  /** Aborting it stops the run. */
  signal?: AbortSignal;
  /** Asked right before the text leaves, with nothing waited for in between. Undefined means go. A text is the sentence that says why not. */
  stillAllowed?(): string | undefined;
  onEvent?(event: ProviderEvent): void;
  leftovers?: Leftovers;
  /** Where Obsidian keeps keys, if it does so safely. */
  vault?: Vault;
  host?: Host;
  /** Pauses between SIGINT, SIGTERM and SIGKILL. */
  graceMs?: number;
}

/** Everything a tool may print in one run, in characters. An answer can be sent again and again as it grows, so this is far above its own limit. */
const MAX_PRINTED = 32 * 1024 * 1024;

export type Health =
  | { state: 'missing' | 'bad-setting' | 'signed-out' | 'broken' | 'failed'; message: string; file?: string }
  /** Signed in is not the same as working. Only an answered run proves that. */
  | { state: 'signed-in' | 'unknown'; message: string; file?: string; version?: string; models?: Model[] };

/**
 * Looks, and never asks anything. An added program is not started, because nobody knows what it would do.
 * A service online is contacted only when the user pressed a button, which is what `online` stands for.
 */
export async function check(provider: AnyAi, setting = '', on: Host = host, online?: { vault?: Vault }): Promise<Health> {
  if (provider.kind === 'server') {
    if (provider.key && !online) return { state: 'unknown', message: NO_CONTACT };
    const { found, message, models } = await reachServer(provider, online?.vault);
    return found ? { state: 'unknown', message, models } : { state: provider.key ? 'failed' : 'missing', message };
  }
  if (provider.kind === 'program') return runnable(provider.file)
    ? { state: 'unknown', message: 'Found. Not tested with a question yet.', file: provider.file } : { state: 'bad-setting', message: noProgram(provider) };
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
export async function listModels(provider: AnyAi, setting = '', on: Host = host): Promise<readonly Model[]> {
  // A service online is not contacted for this. Its list comes from the last check the user asked for.
  if (provider.kind === 'server') return provider.key ? [] : (await reachServer(provider)).models;
  if (provider.kind === 'program') return [];
  if (!provider.models) return [];
  if (!('args' in provider.models)) return provider.models;
  const located = await locate(provider, setting, on);
  if (!located.found) return [];
  const result = await exec(located.file, provider.models.args, await envFor(located.file, on), tmpdir(), 15000);
  try { return provider.models.read(result); } catch { return []; }
}

const noProgram = ({ name, file }: { name: string; file: string }) => `The path set for ${name} is not a program that can run: ${file}`;

const TOO_EARLY = 'Stopped before it started.';

const signInMessage = (provider: Provider) =>
  `${provider.name} is signed out. Run "${provider.signInCommand}" in a terminal, then check again.`;

export async function run(input: RunInput): Promise<Outcome> {
  const { provider, signal } = input;
  const on = input.host ?? host;
  const early = (status: Exclude<Outcome['status'], 'answered'>, message: string): Outcome =>
    ({ status, message, partial: '', mayStillBeRunning: false });

  const problem = modelProblem(provider, input.model);
  if (problem) return early('failed', problem);
  if (provider.kind === 'server') return askServer(provider, input.prompt, input.model!, input.timeoutSeconds, input.vault, signal, input.stillAllowed);
  let file: string;
  if (provider.kind === 'program') {
    file = provider.file;
    if (!runnable(file)) return early('missing', noProgram(provider));
  } else {
    const located = await unlessStopped(locate(provider, input.file, on), signal);
    if (!located) return early('stopped', TOO_EARLY);
    if (!located.found) return early('missing', located.message);
    file = located.file;
  }
  const env = await unlessStopped(envFor(file, on), signal);
  if (!env || signal?.aborted) return early('stopped', TOO_EARLY);
  if (provider.kind === 'built-in') {
    const said = await exec(file, provider.auth.args, env, tmpdir(), 15000, signal);
    if (signal?.aborted) return early('stopped', TOO_EARLY);
    if (provider.auth.read(said) === 'signed-out') return early('signed-out', signInMessage(provider));
  }

  let folder: string | undefined;
  try {
    folder = await mkdtemp(path.join(tmpdir(), RUN_FOLDER));
    // An empty folder, so tools do not pick up instruction files from the vault.
    let cwd = folder, args: string[], out: string | undefined;
    if (provider.kind === 'program') {
      cwd = path.join(folder, 'work');
      out = path.join(folder, 'answer');
      await mkdir(cwd);
      args = fillModel(provider.args, input.model ?? '');
    } else {
      const schemaFile = input.schema && provider.structure === 'schema' ? path.join(cwd, 'reply.schema.json') : undefined;
      if (schemaFile) await writeFile(schemaFile, JSON.stringify(input.schema));
      args = provider.args({ model: input.model, timeoutSeconds: input.timeoutSeconds, memory: input.memory, schemaFile });
    }
    // Nothing may be waited for between these checks and the start.
    if (signal?.aborted) return early('stopped', TOO_EARLY);
    const refused = refusal(input.stillAllowed);
    if (refused !== undefined) return { status: 'failed', message: refused, notSent: true, partial: '', mayStillBeRunning: false };
    return await supervise(input, { file, args, env, cwd, folder, out });
  }
  catch (error) { return early('failed', `${provider.name} could not start. ${tidy(String(error))}`); }
  // Not waited for: Electron can drop a pending callback when any Obsidian window closes (electron/electron#52964), and the answer with it.
  finally { try { if (folder) rmSync(folder, { recursive: true, force: true }); } catch { /* tried again after a crash, and otherwise left to the system */ } }
}

/** Why nothing can be sent with this model name, or an empty text. */
export function modelProblem(provider: AnyAi, model = ''): string {
  if (model && !isModelName(model)) return 'That model name has characters that are not allowed.';
  return !model && provider.model === 'needed' ? `Choose a model for ${provider.name} first.` : '';
}

/**
 * `out` is for a program that has no way to say that its answer is complete. Its output goes straight into that file,
 * so nothing Obsidian does can lose a piece of it, and it counts only if the program ends well by itself.
 */
interface Job { file: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; folder: string; out?: string }

function supervise(input: RunInput, { file, args, env, cwd, folder, out }: Job): Promise<Outcome> {
  const { provider, signal } = input;
  const grace = input.graceMs ?? 4000;
  return new Promise((resolve, reject) => {
    const into = out === undefined ? undefined : openSync(out, 'wx', 0o600);
    let child: ReturnType<typeof start>;
    try { child = start(file, args, env, cwd, into); } finally { if (into !== undefined) closeSync(into); }
    const parse = provider.kind === 'built-in' ? provider.parser() : () => [];
    const decoder = new StringDecoder('utf8');
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number, act: () => void) => { timers.push(setTimeout(act, ms)); };
    let buffer = '', stderr = '', answer = '', printed = 0, length = 0;
    // Put together once, at the end. Doing it for every line would freeze Obsidian when there are many.
    const parts = new Map<string, string>();
    let session: Session | undefined;
    let end: Extract<ProviderEvent, { type: 'end' }> | undefined;
    let remoteEnded = false, settled = false, exited = false;
    let why: 'stopped' | 'timed-out' | 'flooded' | undefined;

    const pid = child.pid;
    if (pid) input.leftovers?.add(pid, folder);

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
        if (event.type === 'answer') {
          if (event.part === undefined) { parts.clear(); length = 0; }
          const part = event.part ?? '';
          length += event.text.length - (parts.get(part)?.length ?? 0);
          parts.set(part, event.text);
          if (length > MAX_ANSWER) stop('flooded');
        }
        if (event.type === 'session') session = { id: event.id, url: event.url, shortLived: event.shortLived };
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
      clearInterval(watch);
      answer = [...parts.values()].join('\n\n');
      if (out !== undefined) {
        const { text, whole } = readOutput(out);
        answer = text;
        if (!whole) why ??= 'flooded';
        if (code === 0 && !why) end = { type: 'end', ok: true };
      }
      // The question may have arrived before the tool said a word, so only its own word ends the doubt.
      const mayStillBeRunning = provider.runsIn === 'cloud' && !remoteEnded;
      const fail = (status: Exclude<Outcome['status'], 'answered'>, message: string) => resolve({
        status, message, partial: answer, session, mayStillBeRunning,
      });
      const long = answer.length > MAX_ANSWER;
      if (long) { answer = answer.slice(0, MAX_ANSWER); why = 'flooded'; }
      // A finished answer wins over a stop that arrived a moment too late.
      if (end?.ok && answer.trim() && !long) return resolve({ status: 'answered', text: answer, session });
      if (why === 'stopped') return fail('stopped', mayStillBeRunning ? 'You stopped waiting for this answer.' : 'You stopped this run.');
      if (why === 'timed-out' || (code === 124 && !out)) return fail('timed-out', `${provider.name} did not finish in ${input.timeoutSeconds} seconds.`);
      if (why === 'flooded') return fail('failed', `${provider.name} sent more output than can be handled.`);
      if (end && !end.ok) {
        const status: FailureReason = end.reason;
        return fail(status, status === 'signed-out' && provider.kind === 'built-in' ? signInMessage(provider) : tidy(end.message));
      }
      if (end) return fail('failed', `${provider.name} finished without an answer.`);
      fail('failed', `${provider.name} ended before finishing its answer${code === null ? '' : ` (exit ${code})`}. ${tidy(stderr)}`.trim());
    };

    // Only there to stop a program that would fill the disk.
    const watch = out === undefined ? undefined : setInterval(() => { if (sizeOf(out) > MAX_OUTPUT) stop('flooded'); }, 500);
    child.on('error', error => { if (pid) finish(null); else { settled = true; signal?.removeEventListener('abort', aborted); clearInterval(watch); timers.forEach(clearTimeout); reject(error); } });
    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      // After a flood nothing more is read, so what is left cannot freeze Obsidian either.
      if (why === 'flooded') return;
      const text = decoder.write(chunk);
      printed += text.length;
      const lines = text.split('\n');
      lines[0] = buffer + lines[0]!;
      buffer = lines.pop()!;
      lines.some(line => { take(line); return why === 'flooded'; });
      if (printed > MAX_PRINTED) { buffer = ''; stop('flooded'); }
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('close', finish);
    child.on('exit', code => {
      // Helpers it left behind are reached now or not at all. Later its number may belong to another program.
      kill('SIGKILL');
      exited = true;
      if (pid) input.leftovers?.remove(pid);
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

/** In bytes, with room for characters that take several. */
const MAX_OUTPUT = MAX_ANSWER * 2;
const sizeOf = (file: string) => { try { return statSync(file).size; } catch { return 0; } };

function readOutput(file: string): { text: string; whole: boolean } {
  try {
    const from = openSync(file, 'r');
    try {
      const { size } = fstatSync(from), bytes = Buffer.alloc(Math.min(size, MAX_OUTPUT));
      const text = plain(bytes.subarray(0, readSync(from, bytes)).toString('utf8'));
      return { text: text.slice(0, MAX_ANSWER), whole: size <= MAX_OUTPUT && text.length <= MAX_ANSWER };
    } finally { closeSync(from); }
  } catch { return { text: '', whole: true }; }
}
