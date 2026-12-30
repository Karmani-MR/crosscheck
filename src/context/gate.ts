import { fold, protectedKey, reserved } from '../agent-files/guard';

export interface Bounds {
  /** The whole vault without the exclusions. It has to be chosen: an empty list of folders never means everything. */
  whole: boolean;
  folders: string[];
  /** Folders or notes he excluded. */
  excluded: string[];
  /** Always excluded: the settings, template, protected and answer folders. */
  fixed: string[];
  /** Exclusions that match nothing, and that he has confirmed. */
  missing: string[];
  /** Whether other Crosscheck chats may be used. */
  chats: boolean;
}

const same = (path: string) => path.normalize('NFC');
const within = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** Decides by its path alone whether a note may be used. Nothing of a note is read before this. */
export class Gate {
  private closed: string[] = [];
  private bad: string[] = [];

  constructor(private bounds: Bounds) {
    for (const raw of [...bounds.excluded, ...bounds.fixed]) {
      let key = '';
      try { key = protectedKey(raw); } catch { /* It protects nothing as it is written, so it has to be confirmed. */ }
      if (key) this.closed.push(key); else this.bad.push(raw);
    }
  }

  get chosen() { return this.bounds.whole || this.bounds.folders.some(folder => !!folder.replace(/\//g, '')); }
  get chats() { return this.bounds.chats; }

  /** Exclusions that name nothing in the vault any more. A renamed folder would lose its protection without a word. */
  unsure(there: Iterable<string>) {
    const known = new Set([...there].map(fold)), confirmed = new Set(this.bounds.missing.map(fold));
    return [...this.bad, ...this.bounds.excluded.filter(raw => {
      if (this.bad.includes(raw) || confirmed.has(fold(raw))) return false;
      return !known.has(protectedKey(raw));
    })];
  }

  excluded(path: string) {
    const parts = path.split('/'), key = fold(path);
    return parts.some(part => !part || part.startsWith('.') || reserved(part))
      || parts.slice(0, -1).some(part => fold(part) === 'templates')
      || this.closed.some(folder => within(key, folder));
  }

  /** Exclusions are compared loosely and what is allowed exactly, so that a doubt never lets a note in. */
  allows(path: string, only?: string[]) {
    const inOne = (folders: string[]) => folders.some(folder => { const clean = same(folder).replace(/^\/+|\/+$/g, ''); return !!clean && within(same(path), clean); });
    return /\.md$/i.test(path) && this.chosen && !this.excluded(path) && (this.bounds.whole || inOne(this.bounds.folders)) && (!only || inOne(only));
  }
}

export type Kind = 'note' | 'chat' | 'excluded' | 'unreadable';
type Yaml = (text: string) => unknown;

/** The opening properties without their marks, null without any, or undefined while they are not closed. */
export function opening(text: string): string | null | undefined {
  const start = /^\ufeff?---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!start) return null;
  const end = /^---[ \t]*(?:\r?\n|$)/m.exec(text.slice(start[0].length));
  return end ? text.slice(start[0].length, start[0].length + end.index) : undefined;
}

const OPT_OUT = 'crosscheck-context';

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
    if (fold(row).includes(OPT_OUT) && !/^crosscheck-context:\s+true\s*$/.test(row)) return 'excluded';
    if (!row.trim() || /^\s*#/.test(row)) continue;
    if (/^(?:\s|- |-$)/.test(row)) { if (!keys.size) return 'unreadable'; open += `\n${row}`; continue; }
    if (!closedValue()) return 'unreadable';
    const found = /^("[^"]*"|'[^']*'|[^\s:"'[\]{}&*!|>%@`][^:]*):(?:\s+(.*)|)$/.exec(row);
    if (!found) return 'unreadable';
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
      if (fold(key) === OPT_OUT && set !== true) return 'excluded';
      if (fold(key) === 'crosscheck') kind = 'chat';
    }
  }
  return kind;
}
