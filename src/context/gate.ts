import { fold, reserved } from '../agent-files/guard';
import { invisible, UNSEEN } from '../agent-files/markdown';

export interface Bounds {
  /** The whole vault without the exclusions. It has to be chosen: an empty list of folders never means everything. */
  whole: boolean;
  folders: string[];
  /** Folders or notes he excluded, a note also without its ending, and the protected and template folders from the settings. If one is renamed, the finder stops and asks. */
  excluded: string[];
  /** More that is always excluded. Nobody checks whether it still exists, so nothing that comes from the settings belongs here. */
  fixed: string[];
  /** Exclusions that match nothing, and that he has confirmed. One that cannot be read is never settled by this. Once one exists again, its confirmation has ended: the caller also takes it out of the saved list. */
  missing: string[];
  /** Whether other Crosscheck chats may be used. */
  chats: boolean;
}

const same = (path: string) => path.normalize('NFC');
/** Windows takes "Private " and "Private." for "Private", so such ends never count. */
const bare = (part: string) => part.replace(/[\s.]+$/, '').trimStart();
/** The parts of a path as they are compared. Folded first, because that can make a slash or a dot out of another character. */
const partsOf = (path: string) => fold(path).replace(/\\/g, '/').split('/').map(part => part.trim()).filter(Boolean);
const keyOf = (path: string) => partsOf(path).map(bare).filter(Boolean).join('/');
/** A backslash is a second way to write a folder, and a character that does not show makes one name look like another. An emoji keeps the ones it is made of. */
export const oddPath = (path: string) => path.includes('\\') || invisible(path.replace(/\p{Zs}/gu, ' '));
const HIDDEN_CHARS = new RegExp(`[${UNSEEN}]`, 'gu');
/** Only the letters and digits, without the ending of a note. Two names with the same ones look alike, whatever stands between them. */
const shapeOf = (path: string) => fold(path.replace(HIDDEN_CHARS, '')).replace(/\.md$/, '').replace(/[^\p{L}\p{N}]/gu, '');
/** How an exclusion is compared, or nothing if it cannot be read. "./X" and "X/*" mean X. A part that is gone or leads elsewhere would protect nothing. */
function exclusion(raw: string) {
  const parts = partsOf(raw.replace(/^\s*(?:\.[\\/]+\s*)+/, ''));
  while (/^\*{1,2}$/.test(parts.at(-1) ?? '')) parts.pop();
  return parts.every(bare) ? parts.map(bare).join('/') : '';
}
/** A name anyone could type and mean. Quotes, brackets and patterns are not one, and neither is a character he cannot see. */
const plainly = (raw: string, key: string) => !invisible(raw.trim().replace(/\p{Zs}/gu, ' ')) && !/\p{Default_Ignorable_Code_Point}/u.test(raw) && /^[\p{L}\p{M}\p{N} /_.&+()'’-]*$/u.test(key) && !/(?:^|\/)['’]|['’](?:\/|$)/.test(key);
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** Decides by its path alone whether a note may be used. Nothing of a note is read before this. */
export class Gate {
  private closed: string[] = [];
  private bad: string[] = [];
  /** Exclusions that protect nothing as they are written, such as "../x", or "Private!" next to a folder "Private". He can only correct or remove them. */
  unreadable: ReadonlySet<string> = new Set();
  private confirmed: Set<string>;
  private folded = new Map<string, { key: string; shape: string }>();
  /** The vault's own list. A name in it may have a character that does not show, because he may have such a folder. */
  listed: ReadonlySet<string> = new Set();

  constructor(private bounds: Bounds) {
    // Choices that cannot be read allow nothing.
    for (const list of [bounds.folders, bounds.excluded, bounds.fixed, bounds.missing]) if (!Array.isArray(list) || !list.every(one => typeof one === 'string')) throw new Error('These choices cannot be read.');
    this.confirmed = new Set(bounds.missing.map(fold));
    for (const raw of [...bounds.excluded, ...bounds.fixed]) {
      if (!raw.trim()) continue; // An empty line in the settings names nothing.
      const key = exclusion(raw);
      if (key) this.closed.push(key); else this.bad.push(raw);
    }
  }

  get chosen() { return this.bounds.whole === true || this.bounds.folders.some(folder => !!folder.replace(/\//g, '')); }
  get chats() { return this.bounds.chats === true; }

  /** Exclusions that cannot be read, and those that name nothing in the vault any more. A renamed folder would lose its protection without a word. */
  unsure(there: Iterable<string>) {
    const exact = new Set(there);
    let loose: { keys: Set<string>; shapes: Set<string> } | undefined;
    // Most are there just as they are written. Only for the others every name is compared loosely, and folded once.
    const all = () => loose ??= (list => ({ keys: new Set(list.map(one => one.key)), shapes: new Set(list.map(one => one.shape)) }))([...exact].map(path => this.fold(path)));
    const known = (raw: string) => exact.has(raw) || ['', '.md'].some(end => all().keys.has(exclusion(raw) + end));
    const unreadable = new Set(this.bad), missing = this.bounds.excluded.filter(raw => {
      if (!raw.trim() || unreadable.has(raw)) return false;
      // It exists again, so a later rename has to be confirmed anew.
      if (known(raw)) { this.confirmed.delete(fold(raw)); return false; }
      // It names nothing. That can only be confirmed if it is plain what it says, and nothing there looks like it.
      const shape = shapeOf(raw);
      if (!plainly(raw, exclusion(raw)) || (shape && all().shapes.has(shape))) { unreadable.add(raw); return false; }
      return !this.confirmed.has(fold(raw));
    });
    this.unreadable = unreadable;
    return [...unreadable, ...missing];
  }

  private fold(path: string) {
    let one = this.folded.get(path);
    if (!one) this.folded.set(path, one = { key: keyOf(path), shape: shapeOf(path) });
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
    return parts.some(part => !part.trim() || part.trimStart().startsWith('.') || reserved(part) || reserved(bare(part)))
      || key.split('/').slice(0, -1).includes('templates')
      || this.closed.some(one => within(key, one) || key === `${one}.md`);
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
