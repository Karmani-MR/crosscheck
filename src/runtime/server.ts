import http from 'node:http';
import type { LookupFunction } from 'node:net';
import { readAnswer, readModels, type OwnAi } from '../providers/own';
import type { Model, Outcome } from '../providers/types';
import { whileOpen } from './process';
import { MAX_ANSWER, tidy } from './text';

type Server = Extract<OwnAi, { kind: 'server' }>;
type Reply = { status: number; body: string } | { problem: 'refused' | 'stopped' | 'timed-out' | 'broken'; message: string };

/** The answer is JSON, where one character can take six. */
const MAX_BODY = MAX_ANSWER * 6 + 1024 * 1024;

/** "localhost" is this computer, whatever a hosts file or name server says. */
const lookup: LookupFunction = (_name, options, done) => {
  const here = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
  if (options.all) done(null, here); else done(null, '127.0.0.1', 4);
};

/** Always resolves. Redirects are not followed, so the text goes to the address in the settings and nowhere else. */
function call(server: Server, path: string, body: string | undefined, seconds: number, signal?: AbortSignal): Promise<Reply> {
  return new Promise(resolve => {
    let forget = () => {}, timer: ReturnType<typeof setTimeout> | undefined, request: http.ClientRequest | undefined;
    const finish = (reply: Reply) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stopped);
      forget();
      resolve(reply);
      request?.destroy();
    };
    const stopped = () => finish({ problem: 'stopped', message: 'You stopped this run.' });
    const broken = (error: Error & { code?: string }) =>
      finish({ problem: error.code === 'ECONNREFUSED' || (error as AggregateError).errors ? 'refused' : 'broken', message: tidy(error.message) });
    if (signal?.aborted) { stopped(); return; }
    try {
      forget = whileOpen(stopped);
      request = http.request(`${server.url}${path}`, {
        method: body === undefined ? 'GET' : 'POST', lookup, agent: false,
        headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }) },
      });
    } catch (error) { broken(error as Error); return; }
    signal?.addEventListener('abort', stopped);
    timer = setTimeout(() => finish({ problem: 'timed-out', message: `${server.name} did not finish in ${seconds} seconds.` }), seconds * 1000);
    request.on('error', broken);
    request.on('response', response => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > MAX_BODY) finish({ problem: 'broken', message: `${server.name} sent more output than can be handled.` });
      });
      response.on('error', broken);
      response.on('close', () => {
        const said = response.headers['content-length'];
        // Part of an answer must never pass for all of it.
        if (!response.complete || (said !== undefined && Number(said) !== size)) finish({ problem: 'broken', message: `${server.name} ended before finishing its answer.` });
        else finish({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    request.end(body);
  });
}

const absent = (server: Server) => `${server.name} did not answer at ${new URL(server.url).host}. Start it, then check again.`;

/** Asks only for the list of models. No text from a page is sent. */
export async function reachServer(server: Server): Promise<{ found: boolean; models: Model[]; message: string }> {
  const reply = await call(server, '/models', undefined, 10);
  if ('problem' in reply) return { found: false, models: [], message: reply.problem === 'refused' ? absent(server) : reply.message };
  const models = reply.status === 200 ? readModels(reply.body) : undefined;
  return { found: true, models: models ?? [], message: models?.length ? 'Found. Not tested with a question yet.' : 'Something answers there, but it lists no models. Not tested with a question yet.' };
}

export async function askServer(server: Server, prompt: string, model: string, seconds: number, signal?: AbortSignal): Promise<Outcome> {
  const fail = (status: 'missing' | 'failed' | 'timed-out' | 'stopped', message: string, partial = ''): Outcome => ({ status, message, partial, mayStillBeRunning: false });
  const reply = await call(server, '/chat/completions', JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false }), seconds, signal);
  if ('problem' in reply) return reply.problem === 'refused' ? fail('missing', absent(server)) : fail(reply.problem === 'broken' ? 'failed' : reply.problem, reply.message);
  if (reply.status >= 300 && reply.status < 400) return fail('failed', `${server.name} pointed to another address. Crosscheck does not follow it.`);
  if (reply.status !== 200) return fail('failed', `${server.name} refused the question (error ${reply.status}). ${tidy(complaint(reply.body))}`.trim());
  const { text, problem } = readAnswer(reply.body);
  const kept = text.slice(0, MAX_ANSWER);
  if (problem) return fail('failed', `${server.name}: ${problem}`, kept);
  if (!text.trim()) return fail('failed', `${server.name} finished without an answer.`);
  if (kept !== text) return fail('failed', `${server.name} sent more output than can be handled.`, kept);
  return { status: 'answered', text };
}

function complaint(body: string): string {
  try {
    const { error } = JSON.parse(body), said = typeof error === 'string' ? error : error?.message;
    return typeof said === 'string' ? said : '';
  } catch { return ''; }
}
