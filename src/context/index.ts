import { digest } from '../agent-files/guard';
import { Gate, judge, opening, type Bounds, type Kind } from './gate';
import { chooseParts, type Part } from './parts';
import { hideKeys, personalDetails, unseen, type Detail } from './private';
import { WordIndex } from './word-index';
import { asked, stopped, words } from './words';

export type { Bounds } from './gate';
export type { Part } from './parts';
export type { Detail } from './private';
export { diskReader } from './disk';

/**
 * Finds the notes that fit a question. It works for chats and for agents, and draws nothing, saves nothing and sends nothing.
 * Every note counts as untrusted: its text can bring it into the list, and cannot do anything else.
 */
export interface Shelf {
  /** Paths of the Markdown files. */
  notes(): string[];
  folders(): string[];
  /** Where a note links to, and how often. Only asked for notes that may be used, and for the chat itself. */
  links(path: string): Record<string, number>;
  /** Reads the opening properties first, and the rest only if `may` agrees. Null if it does not. */
  read(path: string, may: (properties: string | null | undefined) => boolean): Promise<string | null>;
}

/** A note, and the print of the text of it that he had on screen. */
export interface Picked { path: string; print?: string }

export interface Ask {
  question: string;
  chat?: string;
  /** Notes he marked as always relevant, with the text he saw then. */
  always: { path: string; print: string }[];
  last: Picked[];
  added: Picked[];
  removed: string[];
  /** Links that Crosscheck wrote into the chat because a note was sent, and how often. They do not count. */
  written: Record<string, number>;
  /** For an agent: only these folders, and no always relevant notes. */
  agent?: { folders: string[] };
  /** Characters for all notes together, if something else needs some of the room. Never more than LIMITS.all. */
  room?: number;
}

export type From = 'always' | 'added' | 'last' | 'named' | 'linked' | 'words';
export interface Found {
  /** For this computer only. */
  path: string;
  name: string;
  from: From;
  reason: string;
  state: 'included' | 'left-out';
  why?: 'personal' | 'changed' | 'unreadable' | 'no-room';
  personal: Detail[];
  parts: Part[];
  /** What would be sent, with the headings of its parts and marks where something is missing. */
  text: string;
  size: number;
  /** The size of the whole note. */
  whole: number;
  shortened: boolean;
  /** How many likely keys were replaced in the whole note. */
  hidden: number;
  /** Whether the note has characters that do not show. */
  unseen: boolean;
  origin: 'website' | 'ai' | 'unknown';
  /** The fingerprint of the whole note as he can see it, with its keys hidden. */
  print: string;
}

export interface Findings {
  /** Nothing chosen yet, or an exclusion that names nothing any more and has to be confirmed. */
  state: 'off' | 'confirm' | 'ready';
  /** The exclusions to confirm. For the screen only, never for an AI. */
  missing: string[];
  building: boolean;
  /** A question about himself, and no note about him is marked. */
  broad: boolean;
  notes: Found[];
  /** For the screen only, never for an AI: of the paths the caller handed in, those that may not be used. Nothing else about excluded notes is ever told. */
  refused: string[];
}

export const LIMITS = { suggested: 5, always: 3, notes: 10, note: 6000, all: 24000 };
const LEAST = 300, SLICE = 8;
const LINKED = 0.6, LINKING = 0.5, STEP = 0.2, HUB = 25;
const WEAK_SHARE = 0.34, WEAK_SCORE = 0.5;

interface Read { name: string; text: string; hidden: number }
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');
const about = /\b(?:about|know) (?:me|myself)\b|\bwho am i\b|\b(?:über|ueber) mich\b|\bwer bin ich\b/i;

function originOf(text: string): Found['origin'] {
  const properties = opening(text) ?? '';
  const source = /^(?:source|url|link|author|created-by|created_by|via|from|quelle)\s*:.*(?:\r?\n[ \t]*- .*)*/gim;
  const said = (properties.match(source) ?? []).join('\n');
  if (/\b(?:chatgpt|openai|claude|anthropic|gemini|perplexity|copilot|grok|deepseek|mistral)\b/i.test(said) || /^(?:#+ |\*\*)(?:chatgpt|claude|gemini|perplexity|copilot|grok)\b[^\n]{0,20}:/im.test(text)) return 'ai';
  return /https?:\/\/|\bwww\./i.test(said) ? 'website' : 'unknown';
}

export class Finder {
  private index = new WordIndex();
  private gate?: Gate;
  private run = 0;
  private waiting = new Set<string>();
  private work?: Promise<void>;

  constructor(private shelf: Shelf, private options: { parseYaml?: (text: string) => unknown; pause?: () => Promise<void> } = {}) {}

  /** What may be used from now on. Without it the finder is off and forgets everything. */
  use(bounds?: Bounds) {
    this.run++;
    this.index = new WordIndex();
    this.waiting.clear();
    this.gate = bounds && new Gate(structuredClone(bounds));
    if (!this.gate?.chosen || this.unsure().length) return;
    for (const path of this.shelf.notes()) if (this.gate.allows(path)) this.waiting.add(path);
    this.start();
  }

  close() { this.use(); }

  /** A note is new, changed or gone. A renamed one is both gone and new. */
  changed(path: string) {
    if (!this.gate?.chosen) return;
    if (this.unsure().length) { this.forget(); return; }
    if (!this.gate.allows(path)) { this.index.drop(path, true); return; }
    this.waiting.add(path);
    this.start();
  }

  /** Resolves when everything known so far is in the index. */
  async ready() { while (this.work) await this.work; }

  /** The whole text of one note as he may see it, for the moment before he adds or marks it. For an agent, only from its folders. */
  async open(path: string, only?: string[]): Promise<{ name: string; text: string; print: string; hidden: number; unseen: boolean; personal: Detail[] } | undefined> {
    const run = this.run, read = await this.look(path, only);
    if (run !== this.run || typeof read === 'string') return;
    return { ...read, print: digest(read.text), unseen: unseen(read.name + read.text), personal: personalDetails(`${read.name}\n${read.text}`) };
  }

  private unsure() { return this.gate!.unsure([...this.shelf.folders(), ...this.shelf.notes()]); }

  private forget() {
    this.run++;
    this.index = new WordIndex();
    this.waiting.clear();
  }

  private start() {
    if (this.work) return;
    const work = this.fill().finally(() => {
      if (this.work === work) this.work = undefined;
      if (this.waiting.size) this.start();
    });
    this.work = work;
  }

  /** One note after another, and never for long, so that typing stays smooth. */
  private async fill() {
    const pause = this.options.pause ?? (() => new Promise<void>(done => setTimeout(done)));
    let since = performance.now();
    for (let path = this.first(); path !== undefined; path = this.first()) {
      this.waiting.delete(path);
      const run = this.run, read = await this.look(path);
      if (run === this.run) {
        if (typeof read !== 'string') this.index.put(path, read.name, read.text);
        else this.index.drop(path, true);
      }
      if (performance.now() - since > SLICE) { await pause(); since = performance.now(); }
    }
  }
  private first(): string | undefined { return this.waiting.values().next().value; }

  /** The only place where a note is read. Its path decides first, then its properties, and its keys are gone before anything else sees it. */
  private async look(path: string, only?: string[]): Promise<Read | 'excluded' | 'unreadable'> {
    const gate = this.gate;
    let kind: Kind = 'unreadable';
    const may = (properties: string | null | undefined) => { kind = judge(properties, this.options.parseYaml); return kind === 'note' || (kind === 'chat' && !!gate?.chats); };
    try {
      if (!gate?.allows(path, only) || this.unsure().length) return 'excluded';
      const text = await this.shelf.read(path, may);
      // Judged again by the text itself, in case the shelf looked at something else.
      if (text === null || !may(opening(text))) return (kind as Kind) === 'unreadable' ? 'unreadable' : 'excluded';
      const name = hideKeys(nameOf(path)), body = hideKeys(text);
      return { name: name.text, text: body.text, hidden: name.keys + body.keys };
    } catch { return 'unreadable'; }
  }

  async find(ask: Ask): Promise<Findings> {
    const none: Findings = { state: 'off', missing: [], building: false, broad: false, notes: [], refused: [] };
    if (!this.gate?.chosen) return none;
    const missing = this.unsure();
    if (missing.length) { this.forget(); return { ...none, state: 'confirm', missing }; }
    // Everything was forgotten while an exclusion was missing. It is back, so start again.
    if (!this.index.size && !this.waiting.size && !this.work) for (const path of this.shelf.notes()) if (this.gate.allows(path)) { this.waiting.add(path); this.start(); }

    const run = this.run, building = !!this.work, only = ask.agent?.folders, may = (path: string) => this.gate!.allows(path, only);
    const terms = asked(ask.question), weights = new Map([...terms.keys()].map(term => [term, this.index.weight(term)]));
    const removed = new Set(ask.removed), seen = new Set<string>(ask.chat ? [ask.chat] : []), notes: Found[] = [], refused: string[] = [];
    let left = Math.max(0, Math.min(ask.room ?? LIMITS.all, LIMITS.all));

    const take = async (path: string, from: From, reason: string, saw?: string, shown?: (read: Read) => boolean): Promise<boolean> => {
      if (seen.has(path) || removed.has(path)) return false;
      seen.add(path);
      const read = await this.look(path, only), handed = from === 'always' || from === 'added' || from === 'last';
      if (run !== this.run) return false;
      if (typeof read === 'string') {
        // A note outside an agent's folders may still be used in chats.
        if (may(path)) this.index.drop(path, true);
        if (!handed) return false;
        if (read === 'excluded') { refused.push(path); return false; }
        notes.push({ path, name: hideKeys(nameOf(path)).text, from, reason, state: 'left-out', why: 'unreadable', personal: [], parts: [], text: '', size: 0, whole: 0, shortened: false, hidden: 0, unseen: false, origin: 'unknown', print: '' });
        return true;
      }
      if (shown && !shown(read)) return false;
      const print = digest(read.text), personal = personalDetails(`${read.name}\n${read.text}`), known = saw === print;
      const full = notes.length >= LIMITS.notes || left < Math.min(LEAST, read.text.length);
      const why = from === 'always' && !known ? 'changed' as const : personal.length && !known ? 'personal' as const : full ? 'no-room' as const : undefined;
      const chosen = chooseParts(read.text, Math.min(LIMITS.note, why ? LIMITS.note : left), weights);
      if (!why) left -= chosen.text.length;
      notes.push({ path, name: read.name, from, reason, state: why ? 'left-out' : 'included', ...(why && { why }), personal, ...chosen, size: chosen.text.length, whole: read.text.length, hidden: read.hidden, unseen: unseen(read.name + read.text), origin: originOf(read.text), print });
      return true;
    };

    if (!ask.agent) for (const { path, print } of ask.always.slice(0, LIMITS.always)) await take(path, 'always', 'always included', print);
    const marked = notes.length > 0;
    for (const { path, print } of ask.added) await take(path, 'added', 'added by you', print);
    for (const { path, print } of ask.last) await take(path, 'last', 'sent with your last question', print);

    // A question about himself names no subject, so a search could only guess.
    const self = !terms.size && about.test(ask.question);
    if (!self) {
      let taken = 0;
      for (const { path, from, reason, terms: found } of await this.candidates(ask, terms, may)) {
        if (run !== this.run || taken >= LIMITS.suggested || notes.length >= LIMITS.notes) break;
        // The note may have changed since it was indexed. Then its reason may no longer hold.
        const holds = ({ name, text }: Read) => from !== 'words' || (now => found.some(term => now.has(term)))(new Set(asked(`${name}\n${text}`).keys()));
        if (await take(path, from, reason, undefined, holds)) taken++;
      }
    }
    // What may be used changed in the meantime, so nothing from before counts.
    if (run !== this.run) return this.find(ask);
    return { state: 'ready', missing: [], building, broad: self && !marked && !ask.agent, notes, refused };
  }

  private async candidates(ask: Ask, terms: Map<string, string>, may: (path: string) => boolean) {
    const found = new Map<string, { path: string; score: number; from: From; reasons: string[]; terms: string[] }>();
    const usable = (path: string) => this.index.has(path) && may(path);
    const add = (path: string, score: number, from: From, reason: string, matched: string[] = []) => {
      if (!usable(path) || path === ask.chat) return;
      const one = found.get(path);
      if (one) { one.score += score; one.reasons.push(reason); one.terms.push(...matched); if (from === 'named' || (from === 'linked' && one.from === 'words')) one.from = from; }
      else found.set(path, { path, score, from, reasons: [reason], terms: [...matched] });
    };

    // Only his own question can name a note, never an answer or an earlier turn.
    const spoken = ` ${words(ask.question).join(' ')} `, linked = new Set([...ask.question.matchAll(/\[\[([^\]|#\n]+)/g)].map(m => words(nameOf(m[1]!)).join(' ')));
    for (const path of this.index.paths) {
      const name = words(nameOf(path)), title = name.join(' ');
      if (name.length && (linked.has(title) || (name.length > 1 && !name.every(stopped) && spoken.includes(` ${title} `)))) add(path, 2, 'named', 'named in your question');
    }

    const matches = this.index.search(terms.keys(), may), best = matches[0]?.score ?? 1;
    const near = await this.linked(ask, usable);
    for (const match of matches) {
      const link = near.get(match.path);
      if (match.share < WEAK_SHARE || (((match.passing && match.share < 1) || match.score < best * WEAK_SCORE) && !link)) continue;
      add(match.path, match.score / best * Math.min(1, match.share + 0.3), 'words', `mentions ${match.terms.map(term => terms.get(term)).join(', ')}`, match.terms);
      if (link && link.score === STEP) add(match.path, STEP, 'words', link.reason);
    }
    for (const [path, { score, reason }] of near) if (score > STEP) add(path, score, 'linked', reason);
    return [...found.values()].sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).map(({ reasons, ...rest }) => ({ ...rest, reason: reasons.join(', ') }));
  }

  /** Links to and from the chat, and one step further. A note that may not be used is never a step, and its links are never asked for. */
  private async linked(ask: Ask, usable: (path: string) => boolean) {
    const near = new Map<string, { score: number; reason: string }>(), { chat } = ask;
    if (!chat || ask.agent || this.gate!.excluded(chat)) return near;
    let kind: Kind = 'unreadable';
    try { await this.shelf.read(chat, properties => { kind = judge(properties, this.options.parseYaml); return false; }); } catch { /* Then it has no links. */ }
    if ((kind as Kind) === 'excluded' || (kind as Kind) === 'unreadable') return near;
    for (const [path, count] of Object.entries(this.shelf.links(chat))) if (path !== chat && usable(path) && count > (ask.written[path] ?? 0)) near.set(path, { score: LINKED, reason: 'linked from this chat' });
    for (const path of this.index.paths) if (path !== chat && !near.has(path) && usable(path) && this.shelf.links(path)[chat]) near.set(path, { score: LINKING, reason: 'links to this chat' });
    for (const path of [...near.keys()]) {
      const further = Object.keys(this.shelf.links(path));
      // A list of all notes says nothing about a subject.
      if (further.length <= HUB) for (const next of further) if (next !== chat && usable(next) && !near.has(next)) near.set(next, { score: STEP, reason: 'one link further from this chat' });
    }
    return near;
  }
}

/**
 * Puts notes into one block that their text cannot close, because its name depends on all of it.
 * Only names, origins and texts go in. The caller says outside the block what it is.
 */
export function asBlock(notes: Pick<Found, 'name' | 'origin' | 'text' | 'shortened'>[]) {
  const from = { ai: 'saved from another AI', website: 'saved from a website', unknown: 'origin not known' };
  const body = notes.map(({ name, origin, text, shortened }, i) => ({ head: `Note ${i + 1}: ${JSON.stringify(name)} (${from[origin]}${shortened ? ', only parts of it' : ''})`, text }));
  const tag = `notes-${digest(JSON.stringify(body)).slice(0, 16)}`;
  return `<${tag}>\n${body.map(({ head, text }, i) => `<${tag}-${i + 1}>\n${head}\n${text}\n</${tag}-${i + 1}>`).join('\n')}\n</${tag}>`;
}
