import { MAX_PROPOSALS, REPLY_FENCE, REPLY_SCHEMA } from './contract';
import type { CheckedProposal, CheckedReply, RawProposal, RawReply } from './contract';
import type { ItemId, Page } from './model';
import { newlines, fenceStart, fenceEnd } from './markdown';

function hasKeys(value: unknown, keys: readonly string[]): boolean {
  return !!value && typeof value === 'object' && Object.keys(value).length === keys.length &&
    keys.every(k => Object.hasOwn(value, k));
}

const schema = REPLY_SCHEMA.properties.proposals.items;
function valid(p: RawProposal): boolean {
  return hasKeys(p, schema.required) && schema.properties.kind.enum.includes(p.kind) &&
    typeof p.text === 'string' && (p.target === null || typeof p.target === 'string') &&
    (p.source === null || typeof p.source === 'string') &&
    Array.isArray(p.restsOn) && p.restsOn.every(id => typeof id === 'string');
}

function json(raw: string): RawReply | undefined {
  try { return JSON.parse(raw); } catch { return undefined; }
}

function unpack(raw: string): RawReply | undefined {
  const content = raw.trim();
  if (content.startsWith('{')) {
    const data = json(content);
    if (data) return hasKeys(data, REPLY_SCHEMA.required) && typeof data.reply === 'string' ? data : undefined;
  }
  const rows = raw.split(/\r\n?|\n/);
  while (rows.length && /^[ \t]*$/.test(rows.at(-1)!)) rows.pop();
  let fence: string | undefined;
  let start = 0;
  for (const [i, row] of rows.entries()) {
    if (!fence) {
      fence = fenceStart(row);
      start = i;
    } else if (fenceEnd(row, fence)) {
      if (i === rows.length - 1 && rows[start]!.trim() === fence + REPLY_FENCE) {
        const data = json(rows.slice(start + 1, i).join('\n'));
        if (data && hasKeys(data, ['proposals'])) {
          return { reply: rows.slice(0, start).join('\n').trimEnd(), proposals: data.proposals };
        }
      }
      fence = undefined;
    }
  }
}

const LABEL = { decide: 'Decision', open: 'Question', close: 'Answer', next: 'Next step', challenge: 'Challenge' };
function inWords({ kind, text, target, source }: RawProposal | CheckedProposal) {
  return `${LABEL[kind]}${target ? ` to ${target}` : ''}: ${text.trim()}${source?.trim() ? ` (source given by the model, not checked: ${source.trim()})` : ''}`;
}

/**
 * What cannot be a proposal goes into `comments`, so none of the answer is lost.
 * Run again at write time: the note may have changed since the reply was read.
 */
export function check(page: Page, candidates: (RawProposal | CheckedProposal)[], comments: string[]) {
  const items = [...page.decisions, ...page.questions, ...page.next];
  const ids = new Set<string | null>(items.map(item => item.id));
  const open = new Set<string | null>(page.questions.filter(q => q.state === 'open').map(q => q.id));
  const standing = new Set<string | null>(page.decisions.filter(d => d.state !== 'reopened').map(d => d.id));
  const challenges: CheckedProposal[] = [], others: CheckedProposal[] = [];
  for (const p of candidates) {
    const text = p.text.trim();
    if (!text) continue;
    let target: ItemId | null = null;
    if (p.kind === 'close' || p.kind === 'challenge') {
      if (!p.target || !(p.kind === 'close' ? open : standing).has(p.target)) {
        comments.push(inWords(p));
        continue;
      }
      target = p.target as ItemId;
    }
    const restsOn = [...new Set<string>(p.restsOn)].filter((id): id is ItemId => ids.has(id));
    const source = p.source?.trim();
    const group = p.kind === 'challenge' ? challenges : others;
    group.push({ kind: p.kind, text, target, restsOn, ...(source ? { source } : {}) });
  }
  const all = [...challenges, ...others];
  comments.push(...all.splice(MAX_PROPOSALS).map(inWords));
  return all;
}

function read(raw: string): RawReply | undefined {
  const data = unpack(raw);
  return data && Array.isArray(data.proposals) && data.proposals.every(valid) ? data : undefined;
}

export function readReply(raw: string, page: Page): CheckedReply {
  const data = read(raw), comments: string[] = [];
  if (!data) return { format: 'none', reply: newlines(raw), proposals: [], comments };
  return { format: 'ok', reply: newlines(data.reply), proposals: check(page, data.proposals, comments), comments };
}

/** What arrived from a run that then failed or was stopped. Nothing in it can be accepted, so proposals are only words. */
export function partText(raw: string): string {
  const data = read(raw);
  return data ? [newlines(data.reply), ...data.proposals.filter(p => p.text.trim()).map(inWords)].filter(Boolean).join('\n\n') : raw;
}
