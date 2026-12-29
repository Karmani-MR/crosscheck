import { createHash } from 'node:crypto';
import { MAX_PROPOSALS, MAX_RECORD_BYTES } from './contract';
import type { AnswerFile, CheckedProposal, NewTurn } from './contract';
import type { ItemId, Proposal, ProposalId, RunMark, Turn, TurnId, TurnState } from './model';
import { noteLine } from './markdown';

type Suggestion = CheckedProposal & { id: ProposalId; accepted?: string };
export interface Saved extends NewTurn {
  id: TurnId;
  state: TurnState;
  run?: RunMark;
  reply: string;
  message?: string;
  proposals: Suggestion[];
}

function nameOf(body: string) {
  return createHash('sha256').update(body, 'utf8').digest('hex') + '.json';
}

export function record(data: Saved | { title: string; goal: string }): AnswerFile {
  const body = JSON.stringify({ version: 2, ...data });
  return { name: nameOf(body), body };
}

export const minute = /^\d{4}-\d\d-\d\d \d\d:\d\d$/;
export const fileName = /^[a-f0-9]{64}\.json$/;
const item = (v: unknown) => typeof v === 'string' && /^[dqn]\d+$/.test(v);
const shape = (obj: object, keys: string[]) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(k => keys.includes(k));

function valid(p: Suggestion) {
  return shape(p, ['id', 'kind', 'text', 'target', 'source', 'restsOn', 'accepted']) &&
    typeof p.id === 'string' && /^p\d+$/.test(p.id) && typeof p.text === 'string' && !!p.text.trim() &&
    (p.accepted === undefined || (typeof p.accepted === 'string' && !!p.accepted.trim())) &&
    (p.source === undefined || typeof p.source === 'string') && Array.isArray(p.restsOn) && p.restsOn.every(item) &&
    (p.kind === 'challenge' ? item(p.target) && p.target?.startsWith('d')
      : p.kind === 'close' ? item(p.target) && p.target?.startsWith('q')
      : ['decide', 'open', 'next'].includes(p.kind) && p.target === null);
}

// Don't trust a record merely because its name matches the digest.
function json(name: string, body?: string | null) {
  if (!body || Buffer.byteLength(body) > MAX_RECORD_BYTES || nameOf(body) !== name) return;
  try { return JSON.parse(body); } catch { return; }
}

export function exact(name: string, body?: string | null): { title: string; goal: string } | undefined {
  const data = json(name, body);
  if (shape(data, ['version', 'title', 'goal']) && data.version === 2 &&
      typeof data.title === 'string' && typeof data.goal === 'string') return data;
}

export function decode(name: string, body?: string | null): Saved | undefined {
  const t: Saved & { version: number } = json(name, body);
  if (!shape(t, ['version', 'id', 'at', 'by', 'model', 'question', 'state', 'run', 'message', 'reply', 'proposals']) ||
      t.version !== 2 || typeof t.id !== 'string' || !/^t\d+$/.test(t.id) ||
      typeof t.at !== 'string' || !minute.test(t.at) || typeof t.by !== 'string' ||
      (t.model !== undefined && typeof t.model !== 'string') ||
      typeof t.question !== 'string' || typeof t.reply !== 'string' ||
      !Array.isArray(t.proposals) || t.proposals.length > MAX_PROPOSALS || !t.proposals.every(valid) ||
      (t.state !== 'answered' && t.proposals.length) || (t.state !== 'waiting' && t.run !== undefined)) return;
  switch (t.state) {
    case 'waiting':
      if (t.reply || !t.run || !shape(t.run, ['device', 'until']) ||
          typeof t.run.device !== 'string' || typeof t.run.until !== 'string') return;
      break;
    case 'answered': break;
    case 'pasted': if (t.question) return; break;
    case 'failed': case 'stopped': case 'interrupted':
      if (typeof t.message !== 'string') return;
      return t;
    default: return;
  }
  if (t.message === undefined) return t;
}

export function display(t: Saved, file: string): Turn {
  const { id, at, by, state, question, reply, message, model, run } = t;
  return { id, at, by, state, question, reply, file,
    ...(model ? { model } : {}), ...(message !== undefined ? { message } : {}), ...(run ? { run } : {}),
    proposals: t.proposals.map(({ id, kind, target, text, source, restsOn }) =>
      ({ id, kind, target, text, restsOn, state: 'pending', ...(source ? { source } : {}) })) };
}

export function indexLine(t: Saved, file: string) {
  const by = t.state === 'pasted' ? 'Pasted chat' : noteLine(t.by) + (t.model ? ' (' + noteLine(t.model) + ')' : '');
  return '- ' + t.at + ' · ' + by + ' · ' + t.state + ' · ' + file + ' ^' + t.id;
}

export function receipt(p: Pick<Proposal, 'kind' | 'target' | 'restsOn' | 'id'>, state = 'Pending', became?: ItemId) {
  const refs = [p.target, ...p.restsOn].filter(Boolean).map(id => '[[#^' + id + ']]');
  const label = { decide: 'Decision', open: 'Question', close: 'Answer', next: 'Next step', challenge: 'Challenge' }[p.kind];
  return '  - ' + label + ', ' + state.toLowerCase() + (refs.length ? ' · ' + refs.join(', ') : '') +
    (became ? ' → [[#^' + became + ']]' : '') + ' ^' + p.id;
}
