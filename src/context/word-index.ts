import { stem, stopped, words } from './words';

const TITLE = 3, HEADING = 1, TAG = 2, FULL = 1.2, LENGTH = 0.5, RARE = 2;

/** `share` is how much of the question a note covers. `passing` means it has a single word of it, once, and that word is not rare. */
export interface Match { path: string; score: number; terms: string[]; share: number; passing: boolean }

/** Which note holds which words, and how often. It keeps no text, and lives in memory only. */
export class WordIndex {
  private terms = new Map<string, { term: string; list: number[] }>();
  private notes = new Map<number, { path: string; length: number; terms: string[] }>();
  private ids = new Map<string, number>();
  private next = 0;
  private total = 0;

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
    const held: string[] = [];
    for (const [term, count] of counts) {
      const known = this.terms.get(term);
      if (known) { known.list.push(id, count); held.push(known.term); continue; }
      // A piece cut from a text keeps the whole text in memory, so a new word is copied.
      const copy = Buffer.from(term).toString();
      this.terms.set(copy, { term: copy, list: [id, count] });
      held.push(copy);
    }
    this.notes.set(id, { path, length, terms: held });
    this.ids.set(path, id);
    this.total += length;
  }

  /** Leaves nothing of a note behind, so a count is always one of notes that are there. */
  drop(path: string) {
    const id = this.ids.get(path);
    if (id === undefined) return;
    const { length, terms } = this.notes.get(id)!;
    this.total -= length;
    this.ids.delete(path);
    this.notes.delete(id);
    for (const term of terms) {
      const { list } = this.terms.get(term)!;
      if (list.length === 2) { this.terms.delete(term); continue; }
      // Numbers only grow, so the place is found by halving.
      let low = 0, high = list.length / 2 - 1;
      while (low < high) { const middle = (low + high) >> 1; if (list[middle * 2]! < id) low = middle + 1; else high = middle; }
      list.splice(low * 2, 2);
    }
  }

  /** How much a word says: a word in every note says nothing. */
  weight(term: string) { const count = (this.terms.get(term)?.list.length ?? 0) / 2; return Math.log(1 + (this.notes.size - count + 0.5) / (count + 0.5)); }

  /**
   * Only a note that holds a subject of the question is found: numbers alone find nothing. Its share is the better of two
   * counts: of all the terms, held or not, or of the subjects alone, so that a number no note holds does not drop it. A
   * single subject, once, gets the first count only, or any number would let a passing mention in.
   */
  search(terms: Iterable<string>, may: (path: string) => boolean, subject: (term: string) => boolean): Match[] {
    const found = new Map<number, Match & { words: number; held: number; often: number }>(), mean = this.total / (this.notes.size || 1);
    let all = 0, allWords = 0;
    for (const term of terms) {
      const weight = this.weight(term), list = this.terms.get(term)?.list ?? [], named = subject(term);
      all += weight;
      if (named) allWords += weight;
      for (let i = 0; i < list.length; i += 2) {
        const id = list[i]!, note = this.notes.get(id)!, count = list[i + 1]!;
        const match = found.get(id) ?? { path: note.path, score: 0, terms: [], share: 0, passing: true, words: 0, held: 0, often: 0 };
        match.score += weight * count * (FULL + 1) / (count + FULL * (1 - LENGTH + LENGTH * note.length / mean));
        match.share += weight;
        if (named) { match.words += weight; match.held++; match.often = Math.max(match.often, count); }
        match.terms.push(term);
        if (match.terms.length > 1 || count > 1 || list.length <= RARE * 2) match.passing = false;
        found.set(id, match);
      }
    }
    return [...found.values()].filter(match => match.held && may(match.path))
      .map(({ words, held, often, ...match }) => ({ ...match, share: Math.max(match.share / all, held > 1 || often > 1 ? words / allWords : 0) }))
      .sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  }
}

/**
 * Notes and saved chats, each counted on their own. A saved chat often repeats the question word for word, so counted together
 * it would make those words common and take the places of the notes. With no chats, notes count exactly as in one index.
 */
export class SplitIndex {
  readonly notes = new WordIndex();
  readonly chats = new WordIndex();
  get paths() { return [...this.notes.paths, ...this.chats.paths]; }
  has(path: string) { return this.notes.has(path) || this.chats.has(path); }
  put(path: string, name: string, text: string, chat = false) { this.drop(path); (chat ? this.chats : this.notes).put(path, name, text); }
  drop(path: string) { this.notes.drop(path); this.chats.drop(path); }
  /** How much a word says among the notes. */
  weight(term: string) { return this.notes.weight(term); }
}
