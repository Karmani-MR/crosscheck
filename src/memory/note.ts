import { judge, opening } from '../context/gate';
// A memory note: plain Markdown Marc can read in Obsidian. Properties share one prefix.
export const PREFIX = 'crosscheck-memory';
const FRONT = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;
export function renderNote(text: string, sourceLabel: string, approved: string, keep: string[] = []) {
  const q = (s: string) => JSON.stringify(s);
  return `---\n${PREFIX}: true\ncrosscheck-context: false\n${PREFIX}-source: ${q(sourceLabel)}\n${PREFIX}-approved: ${q(approved)}\n${keep.map(k => k + '\n').join('')}---\n${text.trim()}\n`;
}
/** The fact itself, without properties. */
export function noteBody(note: string) {
  const t = note.replace(/\r\n/g, '\n'), m = FRONT.exec(t);
  return (m ? t.slice(m[0].length) : t).trim();
}
/** A file name from an id only, so old wording never stays in a name after a correction. */
export const noteName = (id: string) => `Memory ${id}.md`;
/** For the agent file gate and the note search: any note marked as a memory is refused, wherever it is. */
export function isMemoryNote(text: string) {
  const m = FRONT.exec(text);
  return !!m && /^\s*["']?crosscheck-memory["']?\s*:/m.test(m[1]!);
}
/**
 * A memory note must keep its own opt-out; without it, it isn't trusted. Fails closed: exactly one line `crosscheck-context: false`,
 * no other spelling of that property, and every other property readable (vault context's own reader, so broken YAML never passes).
 */
export function hasOptOut(text: string, parseYaml?: (s: string) => unknown) {
  const properties = opening(text);
  if (typeof properties !== 'string') return false;
  const rows = properties.split(/\r?\n/);
  const named = rows.filter(r => /crosscheck[\W_]*context/i.test(r.normalize('NFKC')));
  if (named.length !== 1 || !/^crosscheck-context: false[ \t]*$/.test(named[0]!)) return false;
  const rest = rows.filter(r => r !== named[0]).join('\n');
  if (judge(rest, parseYaml) !== 'note' && judge(rest, parseYaml) !== 'chat') return false;
  if (parseYaml) {
    try { const v = parseYaml(properties) as Record<string, unknown> | null; if (!v || typeof v !== 'object' || v['crosscheck-context'] !== false) return false; } catch { return false; }
  }
  return true;
}
/** Property lines Marc or another plugin added, kept as they are when a memory is corrected. */
export function foreignProperties(note: string) {
  const m = FRONT.exec(note); if (!m) return [];
  const lines = m[1]!.split(/\r?\n/), out: string[] = [];
  let mine = false;
  for (const line of lines) {
    if (/^\S/.test(line)) mine = /^["']?crosscheck-(memory|context)/.test(line);
    if (!mine) out.push(line);
  }
  return out;
}

/** The one test for "this file on disk is still the copy Marc approved": used when memories are loaded, at preview, at the last check before sending, and before any trash. */
export function approvedCopy(note: string | null, hash: string, hashOf: (text: string) => string, parseYaml?: (s: string) => unknown): boolean {
  return note !== null && isMemoryNote(note) && hasOptOut(note, parseYaml) && hashOf(noteBody(note)) === hash;
}
