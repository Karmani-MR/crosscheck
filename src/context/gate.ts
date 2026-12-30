import { digest, fold, reserved } from '../agent-files/guard';
import { invisible, UNSEEN } from '../agent-files/markdown';
import { covers, entryOf, keyOf, Memory, nothing, onlyNote, type Entry, type Named } from './named';

export interface Bounds {
  /** The whole vault without the exclusions. It has to be chosen: an empty list of folders never means everything. */
  whole: boolean;
  folders: string[];
  /** Folders or notes he excluded, and the protected and template folders from the settings. If one is renamed, the finder stops and asks. */
  excluded: string[];
  /** More that is always excluded. Nobody checks whether it still exists, so nothing that comes from the settings belongs here. */
  fixed: string[];
  /** The two lists as the finder last gave them to `save`. They count only at the first `use` after a start. He answers with `confirm`, never through them. */
  missing: string[];
  open?: string[];
  /** Whether other Crosscheck chats may be used. */
  chats: boolean;
}

const same = (path: string) => path.normalize('NFC');
/** A backslash is a second way to write a folder, and a character that does not show makes one name look like another. An emoji keeps the ones it is made of. */
export const oddPath = (path: string) => path.includes('\\') || invisible(path.replace(/\p{Zs}/gu, ' '));
const HIDDEN_CHARS = new RegExp(`[${UNSEEN}]`, 'gu');
/** Only the letters and digits, without the ending of a note. Two names with the same ones look alike, whatever stands between them. */
const shapeOf = (path: string) => fold(path.replace(HIDDEN_CHARS, '')).replace(/\.md$/, '').replace(/[^\p{L}\p{N}]/gu, '');
/** A name anyone could type and mean. Quotes, brackets and patterns are not one, and neither is a character he cannot see. Known limit: a letter of another alphabet that looks the same, another accent ("Priváte") and another place ("Vault/Private") name another folder. */
const plainly = (raw: string, key: string) => !invisible(raw.trim().replace(/\p{Zs}/gu, ' ')) && !/\p{Default_Ignorable_Code_Point}/u.test(raw) && /^[\p{L}\p{M}\p{N} /_.&+()'’-]*$/u.test(key) && !/(?:^|\/)['’]|['’](?:\/|$)/.test(key);
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** Why he has to say something about an exclusion. For the screen only, never for an AI. */
export interface Question {
  /** As it was when the question opened. The settings may have it in another form by now, or not at all. It is still excluded until he answers. */
  entry: string;
  /** It cannot be read or is not plain, it or something in it has a new path, only the note "X.md" is there for "X", something else has its name or only a part of it is left, or it names nothing. */
  why: 'unreadable' | 'moved' | 'note' | 'other' | 'gone';
  /**
   * What to exclude instead: the new paths, if they are known (not after a restart), and the exclusion itself as long as it still covers anything, or
   * the note "X.md" if only that is there for "X". With more than ten notes in one folder it is that folder. With `unknown` the exclusion itself is always among them, so that this only ever adds.
   * Empty if it cannot be read and there is nothing to correct it to.
   */
  now: string[];
  /**
   * Some of what it covered is gone and nobody knows where, or that cannot be told, because the question is from before a restart or the exclusion named nothing when it was first looked at.
   * The new exclusions do not close the question then. Only `confirm` does, or `drop`, after he was told that what is gone may no longer be protected. It works for 'note' too. Left out if all of it was followed.
   */
  unknown?: true;
  /** Another one as soon as anything about the question changes, also if it is the same again later, and after a restart. `confirm` needs that of the question he saw. */
  print: string;
}

/** Decides by its path alone whether a note may be used. Nothing of a note is read before this. */
export class Gate {
  private entries: Entry[];
  private closed: Entry[];
  /** Exclusions that he can only correct or remove: they protect nothing as they are written, such as "../x", or "Private!" next to a folder "Private", or they name only a note "X.md" as "X" and it is known where the folder went. */
  unreadable: ReadonlySet<string> = new Set();
  questions: Question[] = [];
  /** What each exclusion named at the last look. */
  named = new Map<string, Named>();
  private folded = new Map<string, { key: string; shape?: string; hits: Entry[] }>();
  /** The vault's own list. A name in it may have a character that does not show, because he may have such a folder. */
  listed: ReadonlySet<string> = new Set();

  constructor(private bounds: Bounds, private memory = new Memory()) {
    // Choices that cannot be read allow nothing.
    for (const list of [bounds.folders, bounds.excluded, bounds.fixed, bounds.missing, bounds.open ?? []]) if (!Array.isArray(list) || !list.every(one => typeof one === 'string')) throw new Error('These choices cannot be read.');
    // An empty line in the settings names nothing.
    const read = (list: string[]) => [...new Set(list)].filter(raw => raw.trim()).map(entryOf);
    // Those with an open question count as well, also if they are no longer in the settings.
    this.entries = memory.use(read(bounds.excluded), { open: bounds.open ?? [], missing: bounds.missing });
    this.closed = [...this.entries, ...read(bounds.fixed)];
  }

  /** The exclusions that count, as they are written. */
  get names() { return this.entries.map(entry => entry.raw); }
  get chosen() { return this.bounds.whole === true || this.bounds.folders.some(folder => !!folder.replace(/\//g, '')); }
  get chats() { return this.bounds.chats === true; }
  closes(path: string) { const key = keyOf(path); return this.closed.some(entry => covers(entry, key)); }

  /** The exclusions he has to answer for: those that cannot be read, and those that no longer name what they did. A renamed folder would lose its protection without a word. */
  unsure(folders: Iterable<string>, notes: Iterable<string>) {
    const paths = new Set(folders), found = new Map<Entry, Named>(this.entries.map(entry => [entry, nothing()]));
    for (const path of paths) for (const entry of this.fold(path).hits) found.get(entry)![this.fold(path).key === entry.key ? 'folders' : 'inside'].push(path);
    for (const path of notes) {
      const { key, hits } = this.fold(path);
      for (const entry of hits) { const now = found.get(entry)!; if (key.startsWith(`${entry.key}/`)) now.inside.push(path); else if (!entry.folder) now.notes.push(path); }
    }
    const listed = notes instanceof Set ? notes as Set<string> : new Set(notes), there = (path: string) => listed.has(path) || paths.has(path);
    let shapes: Set<string | undefined> | undefined;
    const alike = (raw: string) => { const shape = shapeOf(raw); return !!shape && (shapes ??= new Set([...paths, ...notes].map(path => this.fold(path).shape ??= shapeOf(path)))).has(shape); };
    const bad = new Set(this.closed.filter(entry => !entry.key).map(entry => entry.raw)), questions: Question[] = [], ask = (entry: string, why: Question['why'], now: string[], more: string[][] = [], unknown = false) => questions.push({ entry, why, now, ...(unknown && { unknown }), print: digest(JSON.stringify([entry, why, now, more, unknown, this.memory.count(entry)])) });
    for (const raw of bad) ask(raw, 'unreadable', []);
    for (const [entry, now] of found) {
      const { raw, key } = entry;
      if (!key) continue;
      const waits = this.memory.waits(raw, now, there), named = now.folders.length + now.notes.length, confirmed = this.memory.confirmed(raw, now);
      // It names nothing. That can only be confirmed if it is plain what it says, and nothing there looks like it.
      const odd = !named && (!plainly(raw, key) || alike(raw));
      const note = onlyNote(entry, now);
      if (!waits && (odd || ((note || !named) && !confirmed))) this.memory.ask(raw, now);
      else if (!waits) { this.memory.keep(raw, now); continue; }
      const moved = this.memory.moved(raw), unknown = this.memory.unknown(raw);
      ask(raw, odd ? 'unreadable' : moved.length ? 'moved' : note ? 'note' : named ? 'other' : 'gone', [...new Set([...note ? now.notes : [], ...unknown || now.inside.length || (named && !note) ? [raw] : [], ...moved])].sort(), this.memory.print(raw, now), unknown);
      // With something gone he has to be able to say so, or the question would never end.
      if (odd || (note && !unknown)) bad.add(raw);
    }
    this.unreadable = bad;
    this.named = new Map([...found].map(([entry, now]) => [entry.raw, now]));
    this.questions = questions;
    return this.questions.map(one => one.entry);
  }

  private fold(path: string) {
    let one = this.folded.get(path);
    if (!one) { const key = keyOf(path); this.folded.set(path, one = { key, hits: this.entries.filter(entry => covers(entry, key)) }); }
    return one;
  }

  excluded(path: string) {
    const parts = path.split('/'), key = keyOf(path);
    if (oddPath(path)) {
      // Without them it must not look like something that is excluded or reserved.
      if (path.includes('\\') || !this.listed.has(path)) return true;
      const bareOf = (put: string) => path.replace(HIDDEN_CHARS, put).replace(/ +(?=\/|$)/g, '');
      if (bareOf('') === path || this.excluded(bareOf('')) || this.excluded(bareOf(' '))) return true;
    }
    return parts.some(part => !part.trim() || part.trimStart().startsWith('.') || reserved(part) || reserved(keyOf(part)))
      || key.split('/').slice(0, -1).includes('templates')
      || this.closed.some(entry => covers(entry, key));
  }

  /** Exclusions are compared loosely and what is allowed exactly, so that a doubt never lets a note in. */
  allows(path: string, only?: string[]) {
    const inOne = (folders: string[]) => folders.some(folder => { const clean = same(folder).replace(/^\/+|\/+$/g, ''); return !!clean && within(same(path), clean); });
    return /\.md$/i.test(path) && this.chosen && !this.excluded(path) && (this.bounds.whole === true || inOne(this.bounds.folders)) && (!only || inOne(only));
  }
}

export type Kind = 'note' | 'chat' | 'excluded' | 'unreadable';
type Yaml = (text: string) => unknown;

/**
 * The opening properties, with plain line ends and without their marks, null without any, or undefined while they are not closed.
 * `whole` is false while more of the note is still to come.
 */
export function opening(text: string, whole = true): string | null | undefined {
  text = text.replace(/\r(?!\n)/g, '\n');
  const start = OPENS.exec(text);
  if (!start) return null;
  const rest = text.slice(start[0].length), end = /^---[ \t]*(?:\r?\n|$)/m.exec(rest), block = end ? rest.slice(0, end.index) : undefined;
  // After an empty line, or a character that does not show, this is no block of properties for Obsidian, only a rule. But someone who wrote "no" there meant it.
  return start[1] && (end || whole) && !optsOut(block ?? rest) ? null : block;
}

const OPENS = new RegExp(`^\\ufeff?([\\s${UNSEEN}]*)---[ \\t]*(?:\\r?\\n|$)`, 'u'), EMPTY = new RegExp(`^[\\s${UNSEEN}]*`, 'u');
/** Whether so much of a note was read that it is clear if it starts with properties. */
export const begun = (text: string) => !/^-{0,3}\s*$/.test(text.replace(EMPTY, ''));

const BETWEEN = new RegExp(`[_\\s\\p{Pd}\\p{M}${UNSEEN}]`, 'gu');
/** Also with an underscore, a space, a capital or something that does not show between the two words. */
const optsOut = (s: string) => fold(s).replace(BETWEEN, '').includes('crosscheckcontext');

/** Reads only the properties. Whatever cannot be read for certain counts as a note that may not be used. */
export function judge(properties: string | null | undefined, parseYaml?: Yaml): Kind {
  if (properties === undefined) return 'unreadable';
  if (!properties?.trim()) return 'note';
  const keys = new Set<string>();
  let open = '', kind: Kind = 'note';
  const closedValue = () => {
    const value = open.trim();
    if (/^["']/.test(value)) return value.length > 1 && new RegExp(`^${value[0]}[^]*${value[0]}\\s*(?:#.*)?$`).test(value);
    if (/^[[{]/.test(value)) return (value.match(/[[{]/g) ?? []).length === (value.match(/[\]}]/g) ?? []).length;
    return true;
  };
  for (const row of properties.split(/\r?\n/)) {
    if (optsOut(row) && !/^crosscheck[-_ ]?context:\s+true\s*$/i.test(row)) return 'excluded';
    if (!row.trim() || /^\s*#/.test(row)) continue;
    if (/^(?:\s|- |-$)/.test(row)) { if (!keys.size) return 'unreadable'; open += `\n${row}`; continue; }
    if (!closedValue() || /^\?(?:\s|$)/.test(row)) return 'unreadable';
    const found = /^("[^"]*"|'[^']*'|[^\s:"'[\]{}&*!|>%@`][^:]*):(?:\s+(.*)|)$/.exec(row);
    if (!found) return 'unreadable';
    // Only a real reader knows what an escape such as \x63 in a name stands for.
    if (!parseYaml && found[1]!.startsWith('"') && found[1]!.includes('\\')) return 'excluded';
    const key = fold(found[1]!.replace(/^["']|["']$/g, '').trim());
    if (keys.has(key)) return 'unreadable';
    keys.add(key);
    if (key === 'crosscheck') kind = 'chat';
    open = found[2] ?? '';
  }
  if (!closedValue()) return 'unreadable';
  if (parseYaml) {
    let value: unknown;
    try { value = parseYaml(properties); } catch { return 'unreadable'; }
    if (value === null || value === undefined) return kind;
    if (typeof value !== 'object' || Array.isArray(value)) return 'unreadable';
    for (const [key, set] of Object.entries(value)) {
      if (optsOut(key) && set !== true) return 'excluded';
      if (fold(key) === 'crosscheck') kind = 'chat';
    }
  }
  return kind;
}
