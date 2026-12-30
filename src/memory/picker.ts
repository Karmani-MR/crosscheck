// Which approved memories go with a question. Local, fixed rules, no AI call.
import { hasPersonalDetails } from './checks';
import { isUntrusted, sourceLabel } from './lifecycle';
import type { AiId, LeftOut, Memory, Picked } from './types';

export const MEMORY_SHARE = 6000;
/** AIs whose memory switch can't be turned on in this version. */
export const LOCKED_OFF = new Set(['perplexity']);

const BROAD = [
  /\b(tell me )?(everything|all|what)( do)? you know about me\b/i, /\bwhat do you (know|remember) about me\b/i,
  /\bwho am i\b/i, /\btell me about (me|myself)\b/i, /\bwhat do you remember\b/i, /\bsummari[sz]e (me|what you know about me)\b/i,
];
/** A broad question about Marc himself. If the rule is unsure, it says no. */
export const isBroadAboutMe = (q: string) => BROAD.some(r => r.test(q));

const STOP = new Set('about after again also and any are been before being both but can could did does doing done each from have having her here hers him his how into its just like more most much must not now off once only other our out over own same she should some such than that the their them then there these they this those through too under until very was were what when where which while who whom why will with would you your yours tell know everything me my mine'.split(' '));
const words = (t: string) => new Set((t.toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) ?? []).filter(w => !STOP.has(w)));

export interface PickInput {
  question: string; memories: Memory[]; ai: AiId;
  /** Each AI's own memory switch, off unless set. Permission for notes doesn't count. */
  memoryOn: (ai: AiId) => boolean;
  /** Ids Marc removed or added above Send. */
  removed?: Set<string>; added?: Set<string>;
  share?: number;
}
export interface PickResult { picked: Picked[]; leftOut: LeftOut[]; used: number }

export function pick(i: PickInput): PickResult {
  const none = { picked: [], leftOut: [], used: 0 };
  if (LOCKED_OFF.has(i.ai.toLowerCase()) || !i.memoryOn(i.ai)) return none;
  const broad = isBroadAboutMe(i.question), q = words(i.question), share = i.share ?? MEMORY_SHARE;
  const candidates = i.memories
    .map(m => ({ m, hits: [...words(m.text)].filter(w => q.has(w)) }))
    .filter(c => !i.removed?.has(c.m.id) && (i.added?.has(c.m.id) || broad || c.hits.length > 0))
    .sort((a, b) => b.m.record.approved.localeCompare(a.m.record.approved));
  const picked: Picked[] = [], leftOut: LeftOut[] = [];
  let used = 0;
  for (const { m, hits } of candidates) {
    if (hasPersonalDetails(m.text) && !i.added?.has(m.id)) { leftOut.push({ id: m.id, path: m.path, why: 'personal-details' }); continue; }
    if (used + m.text.length > share) { leftOut.push({ id: m.id, path: m.path, why: 'too-long' }); continue; }
    used += m.text.length;
    const reason = i.added?.has(m.id) ? 'You added it' : hits.length ? `Matches "${hits.slice(0, 3).join('", "')}"` : 'Broad question about you';
    picked.push({ id: m.id, path: m.path, text: m.text, sourceLabel: sourceLabel(m.record.source), approved: m.record.approved, untrusted: isUntrusted(m.record.source), reason });
  }
  return { picked, leftOut, used };
}

/** Agents get only the memories Marc picked for that agent or run, never by folder access or matching. */
export function pickForAgent(i: { memories: Memory[]; chosen: Set<string>; ai: AiId; memoryOn: (ai: AiId) => boolean; share?: number }): PickResult {
  if (LOCKED_OFF.has(i.ai.toLowerCase()) || !i.memoryOn(i.ai)) return { picked: [], leftOut: [], used: 0 };
  return pick({ question: '', memories: i.memories.filter(m => i.chosen.has(m.id)), ai: i.ai, memoryOn: () => true, added: i.chosen, share: i.share });
}
