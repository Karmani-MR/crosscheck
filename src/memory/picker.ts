// Which approved memories go with a question. Local, fixed rules, no AI call.
import { BLOCK_OVERHEAD, memoryLine } from './block';
import { hasPersonalDetails } from './checks';
import { isUntrusted, sentSource, sourceLabel } from './lifecycle';
import type { AiId, LeftOut, Memory, Picked } from './types';

/** Fixed share of vault context's 24,000 characters, counted as sent. */
export const MEMORY_SHARE = 6000;
/** AIs whose memory switch can't be turned on in this version. */
const PPLX = /perplexity|sonar|pplx/i;
/** What Crosscheck knows about an AI beyond its id: its address, its model, and whether it is a program Marc added. */
export interface AiInfo { address?: string; model?: string; program?: boolean }
/** Perplexity, by id, address or model, and programs Marc added himself (Crosscheck can't limit what they do) stay off. */
export const isLockedOff = (ai: AiId, info?: AiInfo) => PPLX.test(ai) || PPLX.test(info?.address ?? '') || PPLX.test(info?.model ?? '') || info?.program === true;

// The whole question must be about Marc himself. Anything else is not broad.
const LEAD = String.raw`^\s*(?:(?:hey|hi|ok|okay|so)[,\s]+)?(?:please[,\s]+)?(?:can you\s+|could you\s+)?`;
const TAIL = String.raw`(?:\s+(?:please|so far))?\s*[?.!]*\s*$`;
const BROAD = [
  String.raw`(?:tell me\s+)?(?:everything|all|what)(?: do)? you (?:know|remember) about me`,
  String.raw`what do you (?:know|remember) about me`,
  String.raw`who am i`,
  String.raw`tell me about (?:me|myself)`,
  String.raw`summari[sz]e (?:me|what you know about me)`,
].map(b => new RegExp(LEAD + b + TAIL, 'i'));
/** A broad question about Marc himself. If the rule is unsure, it says no. */
export const isBroadAboutMe = (q: string) => BROAD.some(r => r.test(q));

const STOP = new Set('about after again also and any are been before being both but can could did does doing done each from have having her here hers him his how into its just like more most much must not now off once only other our out over own same she should some such than that the their them then there these they this those through too under until very was were what when where which while who whom why will with would you your yours tell know everything me my mine'.split(' '));
const words = (t: string) => new Set((t.toLowerCase().match(/[a-z0-9][a-z0-9'-]{2,}/g) ?? []).filter(w => !STOP.has(w)));

export interface PickInput {
  question: string; memories: Memory[]; ai: AiId; aiInfo?: AiInfo;
  /** Each AI's own memory switch. Permission for notes doesn't count. */
  memoryOn: (ai: AiId) => boolean;
  /** Ids Marc removed or added above Send. */
  removed?: Set<string>; added?: Set<string>;
}
export interface PickResult { picked: Picked[]; leftOut: LeftOut[]; used: number }

export function pick(i: PickInput): PickResult {
  const none = { picked: [], leftOut: [], used: 0 };
  if (isLockedOff(i.ai, i.aiInfo) || i.memoryOn(i.ai) !== true) return none;
  const broad = isBroadAboutMe(i.question), q = words(i.question);
  const seen = new Set<string>();
  const candidates = i.memories
    .filter(m => !seen.has(m.id) && (seen.add(m.id), true))
    .map(m => ({ m, hits: [...words(m.text)].filter(w => q.has(w)) }))
    .filter(c => !i.removed?.has(c.m.id) && (i.added?.has(c.m.id) || broad || c.hits.length > 0))
    .sort((a, b) => b.m.record.approved.localeCompare(a.m.record.approved));
  const picked: Picked[] = [], leftOut: LeftOut[] = [];
  let used = BLOCK_OVERHEAD;
  for (const { m, hits } of candidates) {
    if (hasPersonalDetails(m.text) && !i.added?.has(m.id)) { leftOut.push({ id: m.id, path: m.path, why: 'personal-details' }); continue; }
    const label = sourceLabel(m.record.source), sent = sentSource(m.record.source), cost = memoryLine({ text: m.text, sentSource: sent, approved: m.record.approved }).length + 1;
    if (used + cost > MEMORY_SHARE) { leftOut.push({ id: m.id, path: m.path, why: 'too-long' }); continue; }
    used += cost;
    const reason = i.added?.has(m.id) ? 'You added it' : hits.length ? `Matches "${hits.slice(0, 3).join('", "')}"` : 'Broad question about you';
    picked.push({ id: m.id, path: m.path, text: m.text, sourceLabel: label, sentSource: sent, approved: m.record.approved, untrusted: isUntrusted(m.record.source), reason });
  }
  return { picked, leftOut, used: picked.length ? used : 0 };
}

/** Agents get only the memories Marc picked for that agent or run, never by folder access or matching. */
export function pickForAgent(i: { memories: Memory[]; chosen: Set<string>; ai: AiId; aiInfo?: AiInfo; memoryOn: (ai: AiId) => boolean }): PickResult {
  if (isLockedOff(i.ai, i.aiInfo) || i.memoryOn(i.ai) !== true) return { picked: [], leftOut: [], used: 0 };
  return pick({ question: '', memories: i.memories.filter(m => i.chosen.has(m.id)), ai: i.ai, memoryOn: () => true, added: i.chosen });
}
