import { randomUUID } from 'node:crypto';
import { closeSync, fstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fillModel, plain, type AnyAi } from '../providers/own';
import { isModelName, type FailureReason, type Input, type Model, type Outcome, type Provider, type ProviderEvent, type Session } from '../providers/types';
import { RUN_FOLDER, type Leftovers } from './leftovers';
import { NO_CONTACT, type Vault } from './key';
import { envFor, host, locate, runnable, type Host } from './locate';
import { exec, isGone, refusal, signalTree, start, stopRunning, unlessStopped, whileOpen } from './process';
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
  /** For Perplexity with notes or memory: the verified executable at approval. Empty means not verified. */
  expectedFile?: string;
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

/** Everything a tool may print in one run, in bytes. An answer can be sent again and again as it grows, so this is far above its own limit. */
const MAX_PRINTED = 32 * 1024 * 1024;

export type Health =
  | { state: 'missing' | 'bad-setting' | 'signed-out' | 'broken' | 'failed'; message: string; file?: string }
  /** Signed in is not the same as working. Only an answered run proves that. */
  | { state: 'signed-in' | 'unknown'; message: string; file?: string; version?: string; models?: Model[]; resolvedFile?: string };

function resolved(file: string) {
  try { return realpathSync.native(file); } catch { return undefined; }
}

/**
 * Looks, and never asks anything. An added program is not started, because nobody knows what it would do.
 * A service online or a manual-check CLI is contacted only when the user pressed a button.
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
  if (provider.manualCheck && !online) return { state: 'unknown', file, message: 'Found. Use Check in settings to verify the tool and its sign-in.' };
  const target = provider.id === 'perplexity' ? resolved(file) : undefined;
  const env = await envFor(file, on);
  // Keep the established tools' checks concurrent. New manual checks wait for identity before asking about sign-in.
  const auth = () => exec(file, provider.auth.args, env, tmpdir(), 15000);
  const [version, signed] = await Promise.all([exec(file, ['--version'], env, tmpdir(), 15000), provider.manualCheck ? undefined : auth()]);
  if (version.code !== 0) return { state: 'broken', file, message: `${provider.name} was found but did not start. ${tidy(version.stderr)}` };
  const said = provider.identityArgs ? await exec(file, provider.identityArgs, env, tmpdir(), 15000) : version;
  if (said.code !== 0 || !provider.identity.test(said.stdout + said.stderr)) {
    return { state: 'unknown', file, version: '', message: `The program at this path does not say it is ${provider.name}. Check the path.` };
  }
  const state = provider.auth.read(signed ?? await auth());
  if (state === 'signed-out') return { state, file, message: signInMessage(provider) };
  const models = provider.manualCheck ? await readModels(provider, file, env) : undefined;
  return {
    state, file, models, version: tidy(version.stdout.split('\n')[0] ?? ''),
    ...(state === 'signed-in' && target && target === resolved(file) ? { resolvedFile: target } : {}),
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
  const env = await envFor(located.file, on);
  if (provider.manualCheck && !await identified(provider, located.file, env)) return [];
  return readModels(provider, located.file, env);
}

async function identified(provider: Provider, file: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const said = await exec(file, provider.identityArgs ?? ['--version'], env, tmpdir(), 15000, signal);
  return said.code === 0 && provider.identity.test(said.stdout + said.stderr);
}

async function readModels(provider: Provider, file: string, env: NodeJS.ProcessEnv): Promise<Model[]> {
  if (!provider.models || !('args' in provider.models)) return [];
  const result = await exec(file, provider.models.args, env, tmpdir(), 15000, undefined, provider.models.input);
  try { return provider.models.read(result); } catch { return []; }
}

const noProgram = ({ name, file }: { name: string; file: string }) => `The path set for ${name} is not a program that can run: ${file}`;

const TOO_EARLY = 'Stopped before it started.';

const signInMessage = (provider: Provider) =>
  `${provider.name} is signed out. Run "${provider.signInCommand}" in a terminal, then check again.`;

export async function run(input: RunInput): Promise<Outcome> {
  const { provider, signal } = input;
  const bound = provider.kind === 'built-in' && provider.id === 'perplexity' && input.expectedFile !== undefined;
  const expected = input.expectedFile;
  const wrongTool = (): Outcome => ({
    status: 'failed', notSent: true, partial: '', mayStillBeRunning: false,
    message: 'The Perplexity program changed or could not be verified. Nothing was sent. Check Perplexity in settings and review the text again.',
  });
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
    if (bound && !expected) return wrongTool();
    const located = await unlessStopped(locate(provider, input.file, on), signal);
    if (!located) return early('stopped', TOO_EARLY);
    if (bound && (!located.found || resolved(located.file) !== expected)) return wrongTool();
    if (!located.found) return early('missing', located.message);
    file = located.file;
  }
  const env = await unlessStopped(envFor(file, on), signal);
  if (!env || signal?.aborted) return early('stopped', TOO_EARLY);
  if (provider.kind === 'built-in') {
    if (provider.manualCheck) {
      const known = await identified(provider, file, env, signal);
      if (signal?.aborted) return early('stopped', TOO_EARLY);
      if (!known) return { status: 'failed', message: `The program at this path does not say it is ${provider.name}. Nothing was sent.`, notSent: true, partial: '', mayStillBeRunning: false };
    }
    const said = await exec(file, provider.auth.args, env, tmpdir(), 15000, signal);
    if (signal?.aborted) return early('stopped', TOO_EARLY);
    if (provider.auth.read(said) === 'signed-out') return early('signed-out', signInMessage(provider));
  }

  const folder = path.join(tmpdir(), RUN_FOLDER + randomUUID());
  // What can't be removed now stays on record for the next start.
  const remove = () => { try { rmSync(folder, { recursive: true, force: true }); input.leftovers?.remove(folder); } catch { /* see above */ } };
  let closed: (() => void) | undefined;
  // Nothing here is waited for: Electron can drop the answer to that when any Obsidian window closes (electron/electron#52964).
  try {
    closed = whileOpen(remove);
    // On record before it exists, so that no crash leaves one behind that nobody knows of.
    if (input.leftovers && !input.leftovers.add(0, folder)) {
      const where = input.leftovers.record ? ` Look for ${input.leftovers.record} in this computer's temporary folder.` : '';
      return { status: 'failed', message: `Crosscheck could not make a note of its temporary file, so it wrote and sent nothing.${where}`, notSent: true, partial: '', mayStillBeRunning: false };
    }
    mkdirSync(folder, { mode: 0o700 });
    // An empty folder, so tools do not pick up instruction files from the vault, or read their own output.
    const cwd = path.join(folder, 'work'), asked = path.join(folder, 'question'), out = path.join(folder, 'answer');
    mkdirSync(cwd);
    const talk = provider.kind === 'built-in' ? provider.input?.(input.prompt, realpathSync(cwd)) : undefined;
    // A session tool must not find the question on disk while still negotiating.
    if (!talk?.next) writeFileSync(asked, talk?.first ?? input.prompt, { mode: 0o600, flag: 'wx' });
    let args: string[];
    if (provider.kind === 'program') args = fillModel(provider.args, input.model ?? '');
    else {
      const schemaFile = input.schema && provider.structure === 'schema' ? path.join(cwd, 'reply.schema.json') : undefined;
      if (schemaFile) writeFileSync(schemaFile, JSON.stringify(input.schema));
      for (const [name, text] of Object.entries(provider.files ?? {})) {
        const target = path.resolve(cwd, name);
        if (!target.startsWith(cwd + path.sep)) throw new Error('Invalid provider file.');
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, text, { mode: 0o600, flag: 'wx' });
      }
      args = provider.args({ model: input.model, timeoutSeconds: input.timeoutSeconds, memory: input.memory, schemaFile });
    }
    // Last, with the question already in its file: nothing may be waited for between this check and the start.
    const refused = refusal(input.stillAllowed);
    if (refused !== undefined) return { status: 'failed', message: refused, notSent: true, partial: '', mayStillBeRunning: false };
    if (signal?.aborted) return early('stopped', TOO_EARLY);
    // Sign-in and the final permission check may have outlived a link to the verified executable.
    if (bound && resolved(file) !== expected) return wrongTool();
    return await supervise(input, { file: bound ? expected! : file, args, env, cwd, folder, asked, out }, talk);
  }
  catch (error) { return early('failed', `${provider.name} could not start. ${tidy(String(error))}`); }
  finally { closed?.(); remove(); }
}

/** Why nothing can be sent with this model name, or an empty text. */
export function modelProblem(provider: AnyAi, model = ''): string {
  if (model && !isModelName(model)) return 'That model name has characters that are not allowed.';
  return !model && provider.model === 'needed' ? `Choose a model for ${provider.name} first.` : '';
}

/** The question comes straight from the file `asked` and the output goes into `out`, so nothing Obsidian does can lose a piece of them. */
interface Job { file: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; folder: string; asked: string; out: string }

/** How often that file is read while the tool works. One look takes only so much and so long, so that Obsidian does not freeze. */
const LOOK_MS = 150, LOOK_BYTES = 1024 * 1024, LOOK_LASTS_MS = 50;

function supervise(input: RunInput, { file, args, env, cwd, folder, asked, out }: Job, talk?: Input): Promise<Outcome> {
  const { provider, signal } = input;
  const grace = input.graceMs ?? 4000;
  return new Promise((resolve, reject) => {
    writeFileSync(out, '', { mode: 0o600, flag: 'wx' });
    const theirs: number[] = [], from = openSync(out, 'r');
    let child: ReturnType<typeof start>;
    try {
      const output = openSync(out, 'a');
      theirs.push(output);
      const source = talk?.next ? 'pipe' : openSync(asked, 'r');
      if (source !== 'pipe') theirs.push(source);
      child = start(file, args, env, cwd, [source, output]);
    } catch (error) { closeSync(from); throw error; }
    finally { theirs.forEach(fd => { closeSync(fd); }); }
    const parse = provider.kind === 'built-in' ? provider.parser() : undefined;
    // An added program has no way to say that its answer is complete, so all it prints is the answer.
    const most = parse ? MAX_PRINTED : MAX_ANSWER * 2;
    const decoder = new StringDecoder('utf8'), bytes = Buffer.alloc(64 * 1024);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number, act: () => void) => { timers.push(setTimeout(act, ms)); };
    let buffer = '', stderr = '', answer = '', at = 0, length = 0;
    // Put together once, at the end. Doing it for every line would freeze Obsidian when there are many.
    const parts = new Map<string, string>();
    let session: Session | undefined;
    let end: Extract<ProviderEvent, { type: 'end' }> | undefined;
    let model: string | undefined;
    let blocked: string | undefined;
    let remoteEnded = false, settled = false, exited = false, unread = false;
    let why: 'stopped' | 'timed-out' | 'flooded' | undefined;

    const pid = child.pid;
    if (pid) input.leftovers?.add(pid, folder);

    // Once it has exited, its number may belong to another program.
    const kill = (name: NodeJS.Signals) => { if (!exited) stopRunning(child, name); };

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

    const events = (line: string) => {
      // One odd line from a tool must not take the app down with it.
      try { return parse!(line.trim()); } catch { return []; }
    };
    const take = (line: string) => {
      for (const event of events(line)) {
        if (event.type === 'answer') {
          if (event.part === undefined) { parts.clear(); length = 0; }
          const part = event.part ?? '';
          length += event.text.length - (parts.get(part)?.length ?? 0);
          parts.set(part, event.text);
          if (length > MAX_ANSWER) stop('flooded');
        }
        if (event.type === 'session') session = { id: event.id, url: event.url, shortLived: event.shortLived };
        if (event.type === 'remote-ended') remoteEnded = true;
        if (event.type === 'model') model = event.id;
        if (event.type === 'end' && !end) {
          end = event;
          if (talk?.next) child.stdin!.end();
          const pause = talk && !event.ok ? 0 : grace;
          after(pause, () => kill('SIGTERM'));
          after(pause + grace, () => finish(null));
        }
        try { input.onEvent?.(event); } catch { /* a display error must not lose the run */ }
      }
      if (!talk?.next || why || end || exited || settled) return;
      try {
        const words = talk.next(line.trim());
        if (!words) return;
        // A session can take seconds to start. Check again at the actual write, not just at launch.
        blocked = refusal(input.stillAllowed);
        if (blocked === undefined) {
          if (!signal?.aborted) child.stdin!.write(words);
          return;
        }
      } catch { /* Never copy the input or a protocol exception to the chat. */ }
      end = { type: 'end', ok: false, reason: 'failed', message: 'The session could not be started.' };
      child.stdin!.end();
      kill('SIGTERM');
      after(grace, () => finish(null));
    };

    /** Reads what is new, and says whether there may be more. If it fails, it is tried again the next time. */
    const read = () => {
      const before = at, until = performance.now() + LOOK_LASTS_MS;
      let more = false;
      try {
        const { size } = fstatSync(from);
        for (let n: number; why !== 'flooded' && (n = readSync(from, bytes, 0, Math.min(bytes.length, most - at), at));) {
          const text = decoder.write(bytes.subarray(0, n));
          if (parse) {
            const lines = text.split('\n');
            lines[0] = buffer + lines[0]!;
            buffer = lines.pop()!;
            lines.some(line => { take(line); return why === 'flooded'; });
          } else buffer += text;
          at += n;
          // Only now, so that every look gets ahead, also on a disk that needs longer than this for one piece.
          if (at - before >= LOOK_BYTES || performance.now() > until) { more = true; break; }
        }
        if (fstatSync(from).size > most) { if (settled) why ??= 'flooded'; else stop('flooded'); }
        // A read can also stop short without an error.
        unread = !more && why !== 'flooded' && at < Math.min(size, most);
      } catch { unread = true; }
      return more && !unread;
    };

    /** It has ended. Helpers it left behind are reached now or not at all. Later its number may belong to another program. */
    const left = () => {
      if (exited) return;
      kill('SIGKILL');
      exited = true;
      // Without a number it never started, and its folder is gone already.
      if (pid) input.leftovers?.add(0, folder);
    };

    const watch = setInterval(() => {
      read();
      // Obsidian can drop the news that it ended. That news may also still be on its way.
      // Nobody has its number at this moment, so the signal reaches only helpers it left behind.
      if (pid && !exited && !settled && isGone(pid)) { signalTree(pid, 'SIGKILL'); left(); after(500, () => finish(undefined)); }
    }, LOOK_MS);

    /** `code` is null after a signal, and undefined if nobody knows how it ended. */
    const finish = (code: number | null | undefined) => {
      if (settled) return;
      settled = true;
      clearInterval(watch);
      timers.forEach(clearTimeout);
      kill('SIGKILL');
      signal?.removeEventListener('abort', aborted);
      rest(code);
    };
    const rest = (code: number | null | undefined) => {
      if (read()) { setTimeout(() => rest(code)); return; }
      closeSync(from);
      if (blocked !== undefined) return resolve({ status: 'failed', message: blocked, partial: '', mayStillBeRunning: false, notSent: true });
      buffer += decoder.end();
      if (parse && buffer) take(buffer);
      // After the last line, which can set timers of its own.
      timers.forEach(clearTimeout);
      answer = parse ? [...parts.values()].join('\n\n') : plain(buffer);
      if (!parse && code === 0 && !why) end = { type: 'end', ok: true };
      // The question may have arrived before the tool said a word, so only its own word ends the doubt.
      const mayStillBeRunning = provider.runsIn === 'cloud' && !remoteEnded;
      const fail = (status: Exclude<Outcome['status'], 'answered'>, message: string) => resolve({
        status, message, partial: answer, session, mayStillBeRunning,
      });
      const long = answer.length > MAX_ANSWER;
      if (long) { answer = answer.slice(0, MAX_ANSWER); why = 'flooded'; }
      // A finished answer wins over a stop that arrived a moment too late.
      if (end?.ok && answer.trim() && !long && !unread) return resolve({ status: 'answered', text: answer, session, ...model && { model } });
      if (why === 'stopped') return fail('stopped', mayStillBeRunning ? 'You stopped waiting for this answer.' : 'You stopped this run.');
      if (why === 'timed-out' || (code === 124 && parse)) return fail('timed-out', `${provider.name} did not finish in ${input.timeoutSeconds} seconds.`);
      if (why === 'flooded') return fail('failed', `${provider.name} sent more output than can be handled.`);
      if (unread) return fail('failed', `The output of ${provider.name} could not be read to its end, so this answer may be incomplete.`);
      if (end && !end.ok) {
        const status: FailureReason = end.reason;
        return fail(status, status === 'signed-out' && provider.kind === 'built-in' ? signInMessage(provider) : tidy(end.message));
      }
      if (end) return fail('failed', `${provider.name} finished without an answer.`);
      if (!parse && code === undefined) return fail('failed', `Obsidian lost track of how ${provider.name} ended, so this answer may be incomplete.`);
      fail('failed', `${provider.name} ended before finishing its answer${code == null ? '' : ` (exit ${code})`}. ${tidy(stderr)}`.trim());
    };

    child.on('error', error => { if (pid) finish(null); else { settled = true; signal?.removeEventListener('abort', aborted); clearInterval(watch); closeSync(from); timers.forEach(clearTimeout); reject(error); } });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('close', code => { left(); finish(code); });
    child.on('exit', code => {
      left();
      if (!settled) after(500, () => finish(code));
    });

    if (talk?.next) {
      child.stdin!.on('error', () => {});
      child.stdin!.write(talk.first);
    }
    signal?.addEventListener('abort', aborted);
    if (signal?.aborted) aborted();
    // The provider gets the first chance to time out cleanly.
    after(input.timeoutSeconds * 1000 + (provider.runsIn === 'cloud' ? 5000 : 0), () => { if (!end) stop('timed-out'); });
  });
}
