import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { readAnswer, readModels, type OwnAi } from '../providers/own';
import type { Model, Outcome } from '../providers/types';
import { forgetKey, readKey, type Vault } from './key';
import { refusal, unlessStopped, whileOpen } from './process';
import { MAX_ANSWER, tidy } from './text';
import { watchWindows } from './windows';

type Server = Extract<OwnAi, { kind: 'server' }>;
/** `unsure`: a piece can be missing without a sign of it. */
type Reply = { status: number; body: string; unsure: boolean } | { problem: 'not-sent' | 'refused' | 'no-key' | 'stopped' | 'timed-out' | 'broken'; message: string };

/** The answer is JSON, where one character can take six. */
const MAX_BODY = MAX_ANSWER * 6 + 1024 * 1024;

/** "localhost" is this computer, whatever a hosts file or name server says. */
const lookup: LookupFunction = (_name, options, done) => {
  const here = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
  if (options.all) done(null, here); else done(null, '127.0.0.1', 4);
};

/** Always resolves. Redirects are not followed, so the text and the key go to the address in the settings and nowhere else. */
async function call(server: Server, path: string, body: string | undefined, seconds: number, vault?: Vault, signal?: AbortSignal, stillAllowed?: () => string | undefined): Promise<Reply> {
  if (!server.key) return send(server, path, body, seconds, undefined, signal, stillAllowed);
  // The key is not read for a text that may not leave. Asked once more right before the request.
  const refused = signal?.aborted ? undefined : refusal(stillAllowed);
  if (refused !== undefined) return { problem: 'not-sent', message: refused };
  // Reading it can mean waiting for a login shell. Once stopped, it is not read at all.
  const key = signal?.aborted ? undefined : await unlessStopped(readKey(server.key, vault), signal);
  if (!key) return { problem: 'stopped', message: 'Stopped before it started.' };
  if (!key.ok) return { problem: 'no-key', message: key.message };
  const reply = await send(server, path, body, seconds, key.value, signal, stillAllowed), clean = (text: string) => text.split(key.value).join('[hidden]');
  if ('problem' in reply) return { ...reply, message: clean(reply.message) };
  if (reply.status !== 401 && reply.status !== 403) return { ...reply, body: decoded(reply.body, clean) };
  forgetKey(server);
  // What it says about the key can hold a part of it, so none of that is shown.
  return { problem: 'no-key', message: `${server.name} did not accept the key, or the key may not do this (error ${reply.status}).` };
}

/** JSON has several ways to write one text, so the key is looked for in what they stand for. What is not JSON is no answer, and is dropped. */
function decoded(body: string, clean: (text: string) => string): string {
  try { return JSON.stringify(JSON.parse(body, (_name, value) => typeof value === 'string' ? clean(value) : value)); } catch { return ''; }
}

function send(server: Server, path: string, body: string | undefined, seconds: number, key: string | undefined, signal?: AbortSignal, stillAllowed?: () => string | undefined): Promise<Reply> {
  return new Promise(resolve => {
    let forget = () => {}, windows: ReturnType<typeof watchWindows> | undefined, timer: ReturnType<typeof setTimeout> | undefined, request: http.ClientRequest | undefined;
    /** From here on, Stop and the time limit no longer count. */
    const settle = () => { clearTimeout(timer); signal?.removeEventListener('abort', stopped); forget(); };
    const finish = (reply: Reply) => {
      settle();
      windows?.stop();
      resolve(reply);
      request?.destroy();
    };
    const stopped = () => finish({ problem: 'stopped', message: `You stopped this run.${key === undefined ? '' : ` ${server.name} may still finish and charge for it.`}` });
    const broken = (error: Error & { code?: string }) =>
      finish({ problem: error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || (error as AggregateError).errors ? 'refused' : 'broken', message: tidy(error.message) });
    if (signal?.aborted) { stopped(); return; }
    // Nothing is waited for between this and the request.
    const refused = refusal(stillAllowed);
    if (refused !== undefined) { finish({ problem: 'not-sent', message: refused }); return; }
    try {
      forget = whileOpen(stopped);
      const secure = server.url.startsWith('https://');
      // Checked when it was saved. Checked again here, where the key would leave.
      if (key !== undefined && !secure) throw new Error('A key is only sent to an address that starts with https://.');
      const options = secure ? { rejectUnauthorized: true } : { lookup };
      request = (secure ? https : http).request(`${server.url}${path}`, {
        ...options, method: body === undefined ? 'GET' : 'POST', agent: false,
        headers: { accept: 'application/json', ...(key === undefined ? {} : { authorization: `Bearer ${key}` }), ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }) },
      });
    } catch (error) { broken(error as Error); return; }
    signal?.addEventListener('abort', stopped);
    timer = setTimeout(() => finish({ problem: 'timed-out', message: `${server.name} did not finish in ${seconds} seconds.${key === undefined ? '' : ' It may still charge for it.'}` }), seconds * 1000);
    request.on('error', broken);
    request.on('response', response => {
      const chunks: Buffer[] = [], said = response.headers['content-length'];
      // With a stated length, a missing piece shows by itself.
      if (said === undefined) windows?.arriving(); else windows?.stop();
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > MAX_BODY) finish({ problem: 'broken', message: `${server.name} sent more output than can be handled.` });
      });
      response.on('error', broken);
      response.on('close', async () => {
        // Part of an answer must never pass for all of it.
        if (!response.complete || (said !== undefined && Number(said) !== size)) finish({ problem: 'broken', message: `${server.name} ended before finishing its answer.` });
        else {
          // All of it is here, so nothing may take it away while the windows are looked at.
          settle();
          finish({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), unsure: said === undefined && await windows?.closed() === true });
        }
      });
    });
    // Only an answer can get the mark, not a list of models.
    if (body !== undefined) windows = watchWindows();
    request.end(body);
  });
}

const absent = (server: Server) => `${server.name} did not answer at ${new URL(server.url).host}. ${server.key ? 'Check your connection and the address' : 'Start it, then check again'}.`;

/** Asks only for the list of models. No text from a page is sent. */
export async function reachServer(server: Server, vault?: Vault): Promise<{ found: boolean; models: Model[]; message: string }> {
  const reply = await call(server, '/models', undefined, 10, vault);
  if ('problem' in reply) return { found: false, models: [], message: reply.problem === 'refused' ? absent(server) : reply.message };
  const models = reply.status === 200 ? readModels(reply.body) : undefined;
  // Some services show their models to anyone, so a list says nothing about the key.
  if (server.key) return { found: true, models: models ?? [], message: models?.length ? 'It answers and lists its models. Whether the key works is only known after a question.' : 'Something answers there, but it lists no models. Not tested with a question yet.' };
  return { found: true, models: models ?? [], message: models?.length ? 'Found. Not tested with a question yet.' : 'Something answers there, but it lists no models. Not tested with a question yet.' };
}

export async function askServer(server: Server, prompt: string, model: string, seconds: number, vault?: Vault, signal?: AbortSignal, stillAllowed?: () => string | undefined): Promise<Outcome> {
  const fail = (status: 'missing' | 'failed' | 'timed-out' | 'stopped', message: string, partial = ''): Outcome => ({ status, message, partial, mayStillBeRunning: false });
  const reply = await call(server, '/chat/completions', JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false }), seconds, vault, signal, stillAllowed);
  if ('problem' in reply) {
    if (reply.problem === 'not-sent') return { status: 'failed', message: reply.message, notSent: true, partial: '', mayStillBeRunning: false };
    return reply.problem === 'refused' ? fail(server.key ? 'failed' : 'missing', absent(server)) : fail(reply.problem === 'broken' || reply.problem === 'no-key' ? 'failed' : reply.problem, reply.message);
  }
  if (reply.status >= 300 && reply.status < 400) return fail('failed', `${server.name} pointed to another address. Crosscheck does not follow it.`);
  if (reply.status !== 200) return fail('failed', `${server.name} refused the question (error ${reply.status}). ${tidy(complaint(reply.body))}`.trim());
  const { text, model: used, problem } = readAnswer(reply.body);
  const kept = text.slice(0, MAX_ANSWER);
  if (problem) return fail('failed', `${server.name}: ${problem}`, kept);
  if (!text.trim()) return fail('failed', `${server.name} finished without an answer.`);
  if (kept !== text) return fail('failed', `${server.name} sent more output than can be handled.`, kept);
  return { status: 'answered', text, ...used && { model: used }, ...(reply.unsure && { doubt: 'This answer may be missing text, because an Obsidian window closed while it arrived. Ask again if something is missing.' }) };
}

function complaint(body: string): string {
  try {
    const { error } = JSON.parse(body), said = typeof error === 'string' ? error : error?.message;
    return typeof said === 'string' ? said : '';
  } catch { return ''; }
}
