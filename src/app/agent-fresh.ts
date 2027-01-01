import { createHash } from 'node:crypto';
import type { Receipt } from '../agent-files';
import { joinPath } from '../agent-files/guard';
import { safePath } from '../agent-files/permission';
import type { SavedRun } from './agent-log';

/** Only this is kept of what a note said. It gives no text back, but someone with the list of runs can test a guess against it. */
export const fingerprint = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const EMPTY = fingerprint('');

/** Which file a note is now and the fingerprints of what it says now, in the file and in open editors that differ from it. Both empty if the agent cannot read it. */
export interface Seen { identity: string; prints: string[] }
/** `what` is a sentence. `quotes` are the words its reply can hold. `state` is another one after any further change. */
export interface Stale { what: string; quotes: string; state: string }

interface Edge { run: string; from: string; to: string; time: number }
const REMOVED = 'words you removed';

/**
 * Whether a line of the first text is not in the second any more, or not in its old order. A changed line counts as gone.
 * Empty lines and spaces at the end of a line hold no words.
 */
export function losesLines(before: string, after: string) {
  const lines = (text: string) => text.split('\n').map(line => line.trimEnd()).filter(Boolean), kept = lines(after);
  let at = 0;
  return lines(before).some(line => !(at = kept.indexOf(line, at) + 1));
}

/**
 * Whether the notes behind an earlier run still hold every line they had then, with nothing but lines this agent added since.
 * If not, its reply can quote words that no note holds any more, also if the user approved that they go. The same goes for every run that took such a run along.
 * Good for one look at the disk: make a new one each time.
 */
export class Freshness {
  private runs: Map<string, SavedRun>;
  private edges = new Map<string, Edge[]>();
  /** What a note said, by its fingerprint. Only for texts in the record of a change. */
  private texts = new Map<string, string>();
  private known = new Map<string, Stale | undefined>();

  /**
   * `runs` are those of one agent. `look` is for a note that was sent, `own` for one that the agent wrote and nobody sent.
   * `unclear`: nobody knows whether this run changed something, or what became of one of its changes.
   */
  constructor(runs: SavedRun[], private receipts: ReadonlyMap<string, Receipt>, private look: (path: string) => Seen, private own: (path: string) => Seen, private unclear: (run: SavedRun) => boolean) {
    this.runs = new Map(runs.map(r => [r.id, r]));
    for (const { id } of runs) for (const { path, before, after, stamp } of this.steps(id)) {
      if (!before || !after) continue;
      const list = this.edges.get(path) ?? [];
      // The time the file itself had right after the write.
      list.push({ run: id, from: before.hash, to: after.hash, time: Number(stamp?.split(':')[3]) / 1e6 });
      this.edges.set(path, list);
      this.texts.set(before.hash, before.text).set(after.hash, after.text);
    }
  }

  /** What a run really wrote, and what was not undone. */
  private steps(id: string) {
    return (this.receipts.get(id)?.entries ?? []).flatMap(e => e.steps).filter(s => s.state === 'done').map(s => ({ ...s, path: joinPath(s.grant.path, s.name) }));
  }

  /** Whether writes of this agent alone lead from one text to the other. Only those of `run` itself and after it began count: an older one says nothing about who changed the note since. */
  private leads(path: string, from: string, to: string, run: SavedRun) {
    const reached = new Set([from]), edges = (this.edges.get(path) ?? []).filter(e => e.run === run.id || e.time >= run.started);
    for (const text of reached) for (const e of edges) if (e.from === text) reached.add(e.to);
    return reached.has(to);
  }

  /** Undefined if the run is as good as when it was sent. */
  of(run: SavedRun): Stale | undefined {
    if (this.known.has(run.id)) return this.known.get(run.id);
    // Only a list changed by hand can lead back here.
    this.known.set(run.id, { what: 'The record of what went along with it is not sound.', quotes: REMOVED, state: 'loop' });
    const found: Omit<Stale, 'state'>[] = [], state: unknown[] = [run.id], add = (what: string, quotes = REMOVED) => { found.push({ what, quotes }); state.push(what); };
    if (!run.sent || !run.took) add('There is no record of what its notes said then, so nobody can tell whether they were changed since.');
    if (this.unclear(run)) add('It is not clear what this run changed.', 'words that are in no note any more');
    // Undo that only put lines back took nothing away that the reply could quote.
    if (this.receipts.get(run.id)?.entries.some(e => e.steps.some(s => s.state === 'undone' && losesLines(s.after?.text ?? '', s.before?.text ?? '')))) add('A change of this run was undone.', 'words that went with it');
    // Every note behind it, so what the user added back is out again after a change in any of them, also without a fingerprint to compare.
    const sent = new Set((run.sent ?? []).map(n => n.path));
    // Of one with a fingerprint only what differs counts, so saving an open editor changes nothing more.
    const other = (look: (path: string) => Seen, path: string, print?: string) => { const now = look(path); return [path, now.identity, now.prints.filter(p => p !== print)]; };
    for (const path of new Set(run.notes?.map(n => n.path))) state.push(other(this.look, path, run.sent?.find(n => n.path === path)?.print));
    // Each note as it was sent, and as this run left it. The reply can quote both.
    const said = (run.sent ?? []).map(n => [n.path, n.print] as const);
    for (const { path, after } of this.steps(run.id)) if (after) said.push([path, after.hash]);
    for (const [path, print] of said) {
      const look = sent.has(path) ? this.look : this.own, now = look(path);
      state.push(other(look, path, print));
      if (!now.identity) add(`${safePath(path)}${sent.has(path) ? '' : ', which this run wrote,'} was moved or deleted since, or the teammate can no longer read it.`, 'words from it');
      // The file and every open editor have to hold what it said. One that is behind says nothing about the others.
      for (const text of now.prints) {
        if (!this.leads(path, print, text, run)) add(text === EMPTY ? `${safePath(path)} is empty now.` : `${safePath(path)} was changed since.`);
        // Every text on the way is in the record, so both of these are.
        else if (print !== text && losesLines(this.texts.get(print)!, this.texts.get(text)!)) add(`The teammate removed or replaced lines in ${safePath(path)}.`, 'them');
      }
    }
    for (const id of [...run.took ?? [], ...run.handoff ? [run.handoff.run] : []]) {
      const before = this.runs.get(id), stale = before ? this.of(before) : { what: 'It is not in the list of runs any more.', quotes: REMOVED, state: 'gone' };
      state.push([id, stale?.state]);
      if (stale) found.push({ what: stale.what.startsWith(THROUGH) ? stale.what : `${THROUGH} ${stale.what}`, quotes: stale.quotes });
    }
    const result = found[0] && { ...found[0], state: fingerprint(JSON.stringify(state)).slice(0, 32) };
    this.known.set(run.id, result);
    return result;
  }
}
const THROUGH = 'A message from before it went along with it, and that one is out of date.';
