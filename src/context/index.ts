import { digest } from '../agent-files/guard';
import { Gate, judge, opening, type Bounds, type Kind, type Question } from './gate';
import { Memory } from './named';
import { chooseParts, type Part } from './parts';
import { cardOf, isBroadAboutMe, OTHER, whose, type Card, type Whose } from './broad';
import { originOf } from './origin';
import { hideKeys, unseen, warnings, type Detail, type Warnings } from './private';
import { WordIndex } from './word-index';
import { asked, stopped, words } from './words';

export type { Bounds, Question } from './gate';
export type { Part } from './parts';
export type { Detail } from './private';
export { diskReader } from './disk';
export { originOf } from './origin';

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
  /** His name, as he typed it. Only to tell his notes from those about others: it is never kept, logged or part of an error. */
  me?: string[];
  /** Characters for all notes together, if something else needs some of the room. Never more than LIMITS.all. */
  room?: number;
}

export type From = 'always' | 'added' | 'last' | 'named' | 'linked' | 'words' | 'self';
export interface Found {
  /** For this computer only. */
  path: string;
  name: string;
  from: From;
  reason: string;
  state: 'included' | 'left-out';
  why?: 'personal' | 'changed' | 'unreadable' | 'no-room' | 'unsure' | 'other-person';
  personal: Detail[];
  /** The lines of the whole note, as `open` gives it, that may hold a password, and whether its name, folder or a property says so. For the screen only. */
  passwordLines?: Warnings['passwordLines'];
  passwordPlace?: true;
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
  /** Nothing chosen yet, or an exclusion that no longer names what it did and has to be confirmed. */
  state: 'off' | 'confirm' | 'ready';
  /** The exclusions to confirm or to correct. For the screen only, never for an AI. */
  missing: string[];
  /** Those of `missing` that protect nothing as they are written. He can only correct or remove them: confirming them changes nothing. */
  unreadable: string[];
  /** With 'confirm': why each of `missing` waits, and where its things are now, if that is known. For the screen only. */
  questions?: Question[];
  building: boolean;
  /** A question about himself, and no note about him is marked. The notes are then only a guess at which ones could be about him. */
  broad: boolean;
  notes: Found[];
  /** For the screen only, never for an AI: of the paths the caller handed in, those that may not be used. Nothing else about excluded notes is ever told. */
  refused: string[];
}

export const LIMITS = { suggested: 5, always: 3, notes: 10, note: 6000, all: 24000 };
// How many notes have to link to one before it counts as central, and how many of such notes are shown.
const CENTRAL = 5, CENTRALS = 3, SOURCES = 100, OTHERS = 2;
const LEAST = 300, SLICE = 8, NO_LIST = 'The list of notes in the vault could not be read.';
const LINKED = 0.6, LINKING = 0.5, STEP = 0.2, HUB = 25;
const WEAK_SHARE = 0.34, WEAK_SCORE = 0.5;

const reasons = (path: string, text: string) => { const { details: personal, ...password } = warnings(path, text); return { personal, ...password }; };
interface Read { name: string; text: string; hidden: number }
const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');

export class Finder {
  private index = new WordIndex();
  private cards = new Map<string, Card>();
  private gate?: Gate;
  private memory = new Memory();
  private settling?: Promise<void>;
  private run = 0;
  private waiting = new Set<string>();
  private work?: Promise<void>;
  /** Nothing was read yet, or all of it was forgotten. */
  private empty = true;
  /** Whether the exclusions were compared with the vault since the last change. */
  private checked = false;
  /** The vault's list could not be read. Then nothing is tried again until the next change or search. */
  private broken = false;
  /** The vault's own list of notes at the last check. A path that is not exactly one of them is not read. */
  private there = new Set<string>();

  constructor(private shelf: Shelf, private options: { parseYaml?: (text: string) => unknown; pause?: () => Promise<void> } = {}) {}

  /** What may be used from now on. Without it, or if it cannot be read, the finder is off and forgets everything. */
  use(bounds?: Bounds) {
    this.forget();
    this.gate = undefined;
    try { this.gate = bounds && new Gate(structuredClone(bounds), this.memory); } catch { return; }
    // A search tries again, and says so if it still fails.
    if (this.gate?.chosen) try { this.check(); } catch { /* broken is set */ }
  }

  close() { this.use(); this.memory = new Memory(); }

  /**
   * A folder or a note has a new path, for each such event of Obsidian and also while the finder is off. Other files are not passed on.
   * The events of one rename can come in any order, also mixed with `changed`, as long as they come in the same turn.
   * Known limit: if an excluded folder is renamed or swapped while Obsidian is closed, or by another program in one step, and something else then has its old name, nobody can notice.
   */
  renamed(from: string, to: string) {
    const { memory } = this, all = () => [...this.shelf.folders(), ...this.shelf.notes()];
    // If a question opens, a search that is under way ends too.
    if (memory.renamed(from, to, path => !!this.gate?.closes(path) || memory.closes(path), all)) this.forget();
    if (memory.held.size && !this.settling) this.settling = new Promise<void>(done => setTimeout(done)).then(() => {
      this.settling = undefined;
      const { opened, free } = this.memory.settle(() => ({ folders: this.shelf.folders(), notes: this.shelf.notes() }));
      if (opened) this.forget();
      for (const path of free) this.changed(path);
    });
    if (this.gate?.chosen) { this.checked = this.broken = false; this.start(); }
  }

  /** A note is new, changed or gone. A renamed one is both gone and new, and so is each note of a renamed folder. */
  changed(path: string) {
    if (!this.gate?.chosen) return;
    this.checked = false;
    this.broken = false;
    // The vault's list is from before this change. So `look` decides with a new one, by the path before anything of the note.
    if (!this.gate.allows(path)) this.drop(path);
    this.waiting.add(path);
    this.start();
  }

  /** Resolves when everything known so far is in the index. */
  async ready() { while (this.work || this.settling) await (this.settling ?? this.work); }

  /** The whole text of one note as he may see it, for the moment before he adds or marks it. For an agent, only from its folders. */
  async open(path: string, only?: string[]): Promise<{ name: string; text: string; print: string; hidden: number; unseen: boolean; personal: Detail[]; passwordLines?: Warnings['passwordLines']; passwordPlace?: true } | undefined> {
    try { if (!this.gate?.chosen || this.check().length) return; } catch { return; }
    const run = this.run, read = await this.look(path, only);
    if (run !== this.run || typeof read === 'string') return;
    return { ...read, print: digest(read.text), unseen: unseen(read.name + read.text), ...reasons(path, read.text) };
  }

  /** The exclusions that name nothing. While there is one, nothing is known. Once there is none, everything is read again. */
  private check() {
    let folders: string[], there: Set<string>;
    // The error of the vault could name a note, so it is not passed on.
    try { there = new Set(this.shelf.notes()); folders = [...this.shelf.folders()]; } catch { this.broken = true; throw new Error(NO_LIST); }
    this.broken = false;
    this.there = there;
    this.gate!.listed = this.there;
    const missing = this.gate!.unsure(folders, this.there);
    this.checked = true;
    if (missing.length) { if (!this.empty) this.forget(); this.waiting.clear(); this.checked = true; }
    else if (this.empty) {
      this.empty = false;
      for (const path of this.there) if (this.gate!.allows(path)) this.waiting.add(path);
      this.start();
    }
    return missing;
  }

  private drop(path: string) { this.index.drop(path); this.cards.delete(path); }

  private forget() {
    this.run++;
    this.index = new WordIndex();
    this.cards.clear();
    this.waiting.clear();
    this.there.clear();
    this.empty = true;
    this.checked = this.broken = false;
  }

  private start() {
    if (this.work || this.broken || !(this.waiting.size || (this.gate?.chosen && !this.checked))) return;
    const work = this.fill().catch(() => { this.broken = true; }).finally(() => {
      if (this.work === work) this.work = undefined;
      this.start();
    });
    this.work = work;
  }

  /** One note after another, and never for long, so that typing stays smooth. */
  private async fill() {
    const pause = this.options.pause ?? (() => new Promise<void>(done => setTimeout(done)));
    await null; // Many notes can change at once, and one check is enough for all of them.
    let since = performance.now();
    for (let path = this.first(); path !== undefined || !this.checked; path = this.first()) {
      if (!this.gate?.chosen) return;
      // What is waiting stays, if the list cannot be read. An exclusion that is gone clears it.
      if (!this.checked) { this.check(); continue; }
      if (path === undefined) return;
      this.waiting.delete(path);
      const run = this.run, read = await this.look(path);
      if (run === this.run) {
        if (typeof read !== 'string') { this.index.put(path, read.name, read.text); this.cards.set(path, cardOf(path, read.text)); }
        else this.drop(path);
      }
      if (performance.now() - since > SLICE) { await pause(); since = performance.now(); this.checked = false; }
    }
  }
  private first(): string | undefined { return this.waiting.values().next().value; }

  /** The only place where a note is read. Its path decides first, then its properties, and its keys are gone before anything else sees it. */
  private async look(path: string, only?: string[]): Promise<Read | 'excluded' | 'unreadable'> {
    const gate = this.gate;
    try {
      if (!gate || (!this.checked && this.check().length) || !gate.allows(path, only)) return 'excluded';
      if (!this.there.has(path)) return 'unreadable';
      let kind: Kind = 'unreadable';
      const may = (properties: string | null | undefined) => { kind = judge(properties, this.options.parseYaml); return this.fits(kind, gate); };
      const text = await this.shelf.read(path, may);
      // Judged again by the text itself, in case the shelf looked at something else.
      if (text === null || !may(opening(text))) return (kind as Kind) === 'unreadable' ? 'unreadable' : 'excluded';
      const name = hideKeys(nameOf(path)), body = hideKeys(text);
      return { name: name.text, text: body.text, hidden: name.keys + body.keys };
    } catch { return 'unreadable'; }
  }

  private fits(kind: Kind, gate: Gate) { return kind === 'note' || (kind === 'chat' && gate.chats); }

  /** What a note is now, by its properties alone. The rest of it is not read. */
  private async kind(path: string): Promise<Kind> {
    let kind: Kind = 'unreadable';
    if (!this.there.has(path)) return kind;
    try { await this.shelf.read(path, properties => { kind = judge(properties, this.options.parseYaml); return false; }); } catch { return 'unreadable'; }
    return kind;
  }

  /** Fails if the vault's list cannot be read, because an empty list would look as if nothing fitted. */
  async find(ask: Ask): Promise<Findings> {
    const none: Findings = { state: 'off', missing: [], unreadable: [], building: false, broad: false, notes: [], refused: [] };
    const gate = this.gate;
    if (!gate?.chosen) return none;
    const missing = this.check();
    if (missing.length) return { ...none, state: 'confirm', missing, unreadable: missing.filter(raw => gate.unreadable.has(raw)), questions: gate.questions };

    this.start(); // After a failure something may still be waiting.

    // The gate of this run, because the finder can be closed or changed at every wait below.
    const run = this.run, building = !!this.work, only = ask.agent?.folders, may = (path: string) => gate.allows(path, only);
    const terms = asked(ask.question), weights = new Map([...terms.keys()].map(term => [term, this.index.weight(term)]));
    const removed = new Set(ask.removed), seen = new Set<string>(ask.chat ? [ask.chat] : []), notes: Found[] = [], refused: string[] = [];
    // Something that is no number leaves no room, rather than room without end.
    const room = ask.room ?? LIMITS.all;
    let left = room > 0 ? Math.min(room, LIMITS.all) : 0;

    const take = async (path: string, from: From, reason: string, saw?: string, shown?: (read: Read) => boolean, about?: (read: Read) => Whose | undefined): Promise<boolean> => {
      if (seen.has(path) || removed.has(path)) return false;
      seen.add(path);
      const read = await this.look(path, only), handed = from === 'always' || from === 'added' || from === 'last';
      if (run !== this.run) return false;
      if (typeof read === 'string') {
        // A note outside an agent's folders may still be used in chats.
        if (may(path) && this.index.has(path)) {
          this.drop(path);
          // It may only have been in the middle of being saved.
          if (read === 'unreadable') { this.waiting.add(path); this.start(); }
        }
        if (!handed) return false;
        if (read === 'excluded') { refused.push(path); return false; }
        notes.push({ path, name: hideKeys(nameOf(path)).text, from, reason, state: 'left-out', why: 'unreadable', personal: [], parts: [], text: '', size: 0, whole: 0, shortened: false, hidden: 0, unseen: false, origin: 'unknown', print: '' });
        return true;
      }
      if (shown && !shown(read)) return false;
      // By what it says now, not by what it said when it was indexed.
      const him = about?.(read);
      if (about && !him) return false;
      if (him) reason = him.reason;
      const print = digest(read.text), { personal, ...password } = reasons(path, read.text), known = saw === print;
      const full = notes.length >= LIMITS.notes || left < Math.min(LEAST, read.text.length);
      let why = him?.why === 'other-person' ? him.why : from === 'always' && !known ? 'changed' as const : personal.length && !known ? 'personal' as const : him?.why ? him.why : full ? 'no-room' as const : undefined;
      let chosen = chooseParts(read.text, Math.min(LIMITS.note, why ? LIMITS.note : left), weights);
      // Nothing but marks for what is missing is no text.
      if (!why && chosen.shortened && !chosen.parts.some(part => part.text.replaceAll('[…]', '').trim())) { why = 'no-room'; chosen = chooseParts(read.text, LIMITS.note, weights); }
      if (!why) left -= chosen.text.length;
      notes.push({ path, name: read.name, from, reason, state: why ? 'left-out' : 'included', ...(why && { why }), personal, ...password, ...chosen, size: chosen.text.length, whole: read.text.length, hidden: read.hidden, unseen: unseen(read.name + read.text), origin: originOf(read.text), print });
      return true;
    };

    if (!ask.agent) for (const { path, print } of ask.always.slice(0, LIMITS.always)) await take(path, 'always', 'always included', print);
    const marked = notes.length > 0;
    for (const { path, print } of ask.added) await take(path, 'added', 'added by you', print);
    for (const { path, print } of ask.last) await take(path, 'last', 'sent with your last question', print);

    // A question about himself names no subject, so there is nothing to search for.
    const self = isBroadAboutMe(ask.question);
    if (self) {
      if (!marked && !ask.agent) {
        let taken = 0;
        for (const { path, about } of await this.likely(ask, may, gate)) {
          if (run !== this.run || taken >= LIMITS.suggested || notes.length >= LIMITS.notes) break;
          if (await take(path, 'self', '', undefined, undefined, about)) taken++;
        }
      }
    } else {
      let taken = 0;
      for (const { path, from, reason, terms: found } of await this.candidates(ask, terms, may, gate)) {
        if (run !== this.run || taken >= LIMITS.suggested || notes.length >= LIMITS.notes) break;
        // The note may have changed since it was indexed. Then its reason may no longer hold.
        const holds = ({ name, text }: Read) => from !== 'words' || (now => found.some(term => now.has(term)))(new Set(asked(`${name}\n${text}`).keys()));
        if (await take(path, from, reason, undefined, holds)) taken++;
      }
    }
    // What may be used changed in the meantime, so nothing from before counts.
    if (run !== this.run) return this.find(ask);
    if (this.broken) throw new Error(NO_LIST);
    return { state: 'ready', missing: [], unreadable: [], building, broad: self && !marked && !ask.agent, notes, refused };
  }

  /** Notes that could be about him: first those that look like his, then those that may be about someone else, then what many notes link to. */
  private async likely(ask: Ask, may: (path: string) => boolean, gate: Gate) {
    const run = this.run, usable = (path: string) => this.index.has(path) && may(path) && path !== ask.chat && !ask.removed.includes(path);
    const out: { path: string; about: (read: Read) => Whose | undefined; rank: number }[] = [], seen = new Set<string>();
    for (const [path, card] of this.cards) {
      const said = usable(path) && whose(card, ask.me);
      if (said) { out.push({ path, about: read => whose(cardOf(path, read.text), ask.me), rank: said.mine ? 0 : said.why === 'unsure' ? 1 : 2 }); seen.add(path); }
    }
    // A folder of other people's resumes must not fill the list.
    out.sort((a, b) => a.rank - b.rank || (a.path < b.path ? -1 : 1));
    out.splice(out.filter(one => one.rank < 2).length + OTHERS);
    if (out.length >= LIMITS.suggested) return out.slice(0, LIMITS.suggested * 2);
    // Only links from notes that may be used themselves.
    const from = new Map<string, string[]>();
    for (const path of this.index.paths) if (usable(path)) for (const to of Object.keys(this.shelf.links(path))) if (to !== path && !seen.has(to) && usable(to)) { const sources = from.get(to); if (sources) sources.push(path); else from.set(to, [path]); }
    let centrals = 0;
    for (const [path, sources] of [...from].filter(([, all]) => all.length >= CENTRAL).sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)).slice(0, CENTRALS * 2)) {
      let links = 0;
      // Their properties can be newer than the index.
      for (const source of sources.slice(0, SOURCES)) { if (this.fits(await this.kind(source), gate)) links++; if (run !== this.run) return []; }
      if (links < CENTRAL) continue;
      const reason = `${links}${sources.length > SOURCES ? ' or more' : ''} notes link to it`;
      out.push({ path, about: read => cardOf(path, read.text).person ? { mine: false, why: 'other-person', reason: `${OTHER}, ${reason}` } : { mine: false, why: 'unsure', reason }, rank: 3 });
      if (++centrals >= CENTRALS) break;
    }
    return out;
  }

  private async candidates(ask: Ask, terms: Map<string, string>, may: (path: string) => boolean, gate: Gate) {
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

    const near = await this.linked(ask, usable, gate), matches = this.index.search(terms.keys(), may), best = matches[0]?.score ?? 1;
    for (const match of matches) {
      const link = near.get(match.path);
      if (match.share < WEAK_SHARE || (((match.passing && match.share < 1) || match.score < best * WEAK_SCORE) && !link)) continue;
      add(match.path, match.score / best * Math.min(1, match.share + 0.3), 'words', `mentions ${match.terms.map(term => terms.get(term)).join(', ')}`, match.terms);
      if (link && link.score === STEP) add(match.path, STEP, 'words', link.reason);
    }
    for (const [path, { score, reason }] of near) if (score > STEP) add(path, score, 'linked', reason);
    return [...found.values()].sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1)).map(({ reasons, ...rest }) => ({ ...rest, reason: reasons.join(', ') }));
  }

  /** Links to and from the chat, and one step further. A note that may not be used is never a step. Its properties are read again first, because they can be newer than the index. */
  private async linked(ask: Ask, usable: (path: string) => boolean, gate: Gate) {
    const near = new Map<string, { score: number; reason: string }>(), { chat } = ask;
    if (!chat || ask.agent || gate.excluded(chat)) return near;
    const run = this.run, own = await this.kind(chat);
    if (run !== this.run || own === 'excluded' || own === 'unreadable') return near;
    for (const [path, count] of Object.entries(this.shelf.links(chat))) if (path !== chat && usable(path) && count > (ask.written[path] ?? 0)) near.set(path, { score: LINKED, reason: 'linked from this chat' });
    for (const path of this.index.paths) if (path !== chat && !near.has(path) && usable(path) && this.shelf.links(path)[chat]) near.set(path, { score: LINKING, reason: 'links to this chat' });
    for (const path of [...near.keys()]) {
      const fits = this.fits(await this.kind(path), gate);
      if (run !== this.run) return new Map<string, { score: number; reason: string }>();
      if (!fits) { near.delete(path); continue; }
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
 * A note that is left out has its text for the screen, so it is refused here, whoever calls.
 */
export function asBlock(notes: Pick<Found, 'state' | 'name' | 'origin' | 'text' | 'shortened'>[]) {
  if (notes.some(note => note.state !== 'included')) throw new Error('A note that is left out cannot be sent.');
  const from = { ai: 'saved from another AI', website: 'saved from a website', unknown: 'origin not known' };
  const body = notes.map(({ name, origin, text, shortened }, i) => ({ head: `Note ${i + 1}: ${JSON.stringify(name)} (${from[origin]}${shortened ? ', only parts of it' : ''})`, text }));
  const tag = `notes-${digest(JSON.stringify(body)).slice(0, 16)}`;
  return `<${tag}>\n${body.map(({ head, text }, i) => `<${tag}-${i + 1}>\n${head}\n${text}\n</${tag}-${i + 1}>`).join('\n')}\n</${tag}>`;
}
