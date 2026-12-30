import { stem, stopped, words } from './words';

const TITLE = 3, HEADING = 1, TAG = 2, FULL = 1.2, LENGTH = 0.5, RARE = 2;

/** `share` is how much of the question a note covers. `passing` means it has a single word of it, once, and that word is not rare. */
export interface Match { path: string; score: number; terms: string[]; share: number; passing: boolean }

/** Which note holds which words, and how often. It keeps no text, and lives in memory only. */
export class WordIndex {
  private terms = new Map<string, number[]>();
  private notes = new Map<number, { path: string; length: number }>();
  private ids = new Map<string, number>();
  private next = 0;
  private total = 0;
  private gone = 0;

  get paths() { return this.ids.keys(); }
  get size() { return this.ids.size; }
  has(path: string) { return this.ids.has(path); }

  put(path: string, name: string, text: string) {
    this.drop(path);
    const counts = new Map<string, number>();
    let length = 0;
    const add = (part: string, weight: number) => { for (const word of words(part)) { length++; if (!stopped(word)) { const term = stem(word); counts.set(term, (counts.get(term) ?? 0) + weight); } } };
    add(name, TITLE);
    add(text, 1);
    for (const [heading] of text.matchAll(/^#{1,6}[ \t].*$/gm)) add(heading, HEADING);
    for (const [tags] of text.matchAll(/^tags?:.*(?:\r?\n[ \t]*- .*)*|(?<=^|\s)#[\p{L}\p{N}_/-]+/gmu)) add(tags, TAG);
    const id = this.next++;
    for (const [term, count] of counts) {
      const list = this.terms.get(term);
      if (list) list.push(id, count);
      // A piece cut from a text keeps the whole text in memory, so a new word is copied.
      else this.terms.set(Buffer.from(term).toString(), [id, count]);
    }
    this.notes.set(id, { path, length });
    this.ids.set(path, id);
    this.total += length;
  }

  /** A note that only changed is cleaned up later. One that may no longer be used leaves nothing behind. */
  drop(path: string, now = false) {
    const id = this.ids.get(path);
    if (id === undefined) return;
    this.total -= this.notes.get(id)!.length;
    this.ids.delete(path);
    this.notes.delete(id);
    if (++this.gone < 100 && !now) return;
    this.gone = 0;
    for (const [term, list] of this.terms) {
      const left: number[] = [];
      for (let i = 0; i < list.length; i += 2) if (this.notes.has(list[i]!)) left.push(list[i]!, list[i + 1]!);
      if (left.length) this.terms.set(term, left); else this.terms.delete(term);
    }
  }

  /** How much a word says: a word in every note says nothing. */
  weight(term: string) { return this.rare((this.terms.get(term) ?? []).filter((id, i) => i % 2 === 0 && this.notes.has(id)).length); }
  private rare(count: number) { return Math.log(1 + (this.notes.size - count + 0.5) / (count + 0.5)); }

  search(terms: Iterable<string>, may: (path: string) => boolean): Match[] {
    const found = new Map<number, Match>(), mean = this.total / (this.notes.size || 1);
    let all = 0;
    for (const term of terms) {
      const weight = this.weight(term), list = this.terms.get(term) ?? [];
      all += weight;
      for (let i = 0; i < list.length; i += 2) {
        const note = this.notes.get(list[i]!), count = list[i + 1]!;
        if (!note) continue;
        const match = found.get(list[i]!) ?? { path: note.path, score: 0, terms: [], share: 0, passing: true };
        match.score += weight * count * (FULL + 1) / (count + FULL * (1 - LENGTH + LENGTH * note.length / mean));
        match.share += weight;
        match.terms.push(term);
        if (match.terms.length > 1 || count > 1 || list.length <= RARE * 2) match.passing = false;
        found.set(list[i]!, match);
      }
    }
    return [...found.values()].filter(match => may(match.path)).map(match => ({ ...match, share: match.share / all })).sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  }
}
