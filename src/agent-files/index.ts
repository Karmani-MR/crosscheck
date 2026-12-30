import { randomUUID } from 'node:crypto';
import { parseChanges, type Control, type Entry, type Host, type Operation, type Preview, type Receipt, type RecoveryControl, type Step } from './contract';
import { Guard, check, digest, fileOf, fold, MAX_TOTAL, noteName, type Grant, type Image } from './guard';
import { Journal } from './journal';
import { canRemember, note, prepare, values } from './prose';

export { CHANGE_SCHEMA, parseReply } from './contract';
export type { Control, Entry, Host, Operation, Preview, Receipt, RecoveryControl, Replacement, Step } from './contract';
export type { Grant } from './guard';

type Selected = { grant: Grant; name: string; image: Image };
interface Snapshot {
  files: Map<string, Selected>;
  folders: Map<string, Grant>;
  digest: string;
}
const pathOf = (s: Pick<Step, 'grant' | 'name'>) => s.grant.path + '/' + s.name;
type SnapshotText = Omit<Image, 'mode'>;
const same = (a: SnapshotText | null, b: SnapshotText | null) => a === null ? b === null :
  b && a.stamp === b.stamp && a.hash === b.hash && a.text === b.text;
const step = (grant: Grant, name: string, before: Image | null, text: string | null): Step => ({
  grant, name, before, after: text === null ? null : { text, hash: digest(text) }, state: 'planned',
});
const conflict = 'A note is open, changed, unavailable or no longer allowed. Check the current files.';
const undoConflict = 'Undo skipped this change. Check the note, its permissions and folder access.';
const edited = 'The note changed after this run. Undo left it alone.';
const openNote = 'Close the note in every tab and try again.';
const indexing = 'Wait for Obsidian to finish indexing the note.';
const stopped = 'The run stopped. No further changes were started.';
const needsReview = 'This write may have been interrupted. Automatic Undo is unavailable. Check the files.';

type Access = Control | RecoveryControl;
function permitted(control: Access, undo = false) {
  try {
    return (control.recovery ?? false) === undo && control.authorized() === true && !control.signal.aborted;
  } catch { return false; }
}

function checkAction(control: Access, undo: boolean, id: string) {
  check((control.recovery ?? false) === undo, 'Use a separate recovery control only for Undo.');
  check(control.runId === undefined || control.runId === id, 'This action belongs to a different run.');
}

export interface Options {
  root: string;
  history: string;
  host: Host;
  /** Include current template folders, custom settings and answer folders. */
  excluded: () => readonly string[];
  /** Trusted local selection only. Never take this from the response or vault. */
  localPilot: boolean;
}

/** One instance per vault, created by the local store, never by a chat or tool. */
export class FileGate {
  readonly historyProblems: string[] = [];
  private guard: Guard;
  private journal: Journal;
  private host: Host;
  private previews = new WeakMap<Preview, Snapshot>();
  private receipts = new WeakMap<Receipt, string>();
  private running = false;

  get propertyProblem() { return this.journal.propertyProblem; }

  constructor(options: Options) {
    check(options.localPilot === true, 'Choose a separate, local, unsynced pilot vault first.');
    this.host = options.host;
    this.guard = new Guard(options.root, options.excluded);
    this.journal = new Journal(options.history, this.guard.vault, options.root);
  }

  bind(path: string, edit = false, create = false) {
    return this.guard.bind(path, edit, create);
  }

  preview(grants: readonly Grant[], paths: string[], destinations = grants.filter(g => g.create).map(g => g.path)): Preview {
    check(grants.length <= 32 && paths.length <= 32 && destinations.length <= 32, 'Select fewer files or folders.');
    check(new Set(grants.map(g => fold(g.path))).size === grants.length, 'Choose each folder once.');
    for (const g of grants) this.guard.verify(g);
    const result: Preview = { files: [], folders: [] };
    const files = new Map<string, Selected>(), folders = new Map<string, Grant>();
    let total = 0;
    for (const path of new Set(paths)) {
      const { grant, name } = this.place(grants, path);
      let image: Image;
      try {
        noteName(name);
        check(!this.host.busy(path), openNote);
        image = this.look(grant, name);
      }
      catch (error) {
        if (paths.length === 1 || !(error instanceof Error) || 'code' in error) throw error;
        (result.skipped ??= []).push({ path, message: error.message });
        continue;
      }
      check((total += Buffer.byteLength(image.text)) <= MAX_TOTAL, 'Too much selected text.');
      const id = randomUUID();
      files.set(id, { grant, name, image });
      result.files.push({ id, path, text: image.text, edit: grant.edit });
    }
    for (const path of new Set(destinations)) {
      const grant = this.guard.within(grants, path);
      check(grant.create && grant.edit, 'Creation is not allowed here.');
      const id = randomUUID();
      folders.set(id, grant);
      result.folders.push({ id, path, create: true });
    }
    this.previews.set(result, { files, folders, digest: digest(JSON.stringify(result)) });
    return result;
  }

  /** Ask before anything is sent. The record of a run holds each changed note before and after. New text can still turn out too long for it. */
  hasRoom({ files }: Preview): boolean {
    return this.journal.fits(files.filter(f => f.edit).reduce((total, f) => total + 2 * Buffer.byteLength(JSON.stringify(f.text)) + 2048, 2048));
  }

  private place(grants: readonly Grant[], path: string) {
    const slash = path.lastIndexOf('/');
    check(slash > 0, 'Choose a note in a granted folder.');
    return { grant: this.guard.within(grants, path.slice(0, slash)), name: path.slice(slash + 1) };
  }

  private look(grant: Grant, name: string): Image {
    const image = this.guard.read(grant, name);
    check(image, 'This note is missing.');
    values(note(image.text, this.host.parseYaml), this.host.parseYaml);
    return image;
  }

  /** Which file a note is, if these grants let it be read now, by the same rules as `preview`. It may be open in a tab. Gives out no text and allows nothing. */
  identify(grants: readonly Grant[], path: string): string {
    const { grant, name } = this.place(grants, path);
    return fileOf(this.look(grant, name).stamp);
  }

  /** Like `identify`, with the SHA-256 of what the note says now: first of the file, then of each open editor that says something else. Either can be ahead of the other. */
  fingerprint(grants: readonly Grant[], path: string): { identity: string; prints: string[] } {
    const { grant, name } = this.place(grants, path), image = this.look(grant, name);
    // Editors have their own line ends.
    const plain = (text: string) => text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
    const drafts = (this.host.drafts?.(path) ?? []).filter(text => plain(text) !== plain(image.text)).map(digest);
    return { identity: fileOf(image.stamp), prints: [...new Set([image.hash, ...drafts])] };
  }

  /** Only this projection, not the preview or local receipt, belongs in the model request. */
  packet(preview: Preview, control: Control) {
    const snapshot = this.previews.get(preview);
    check(snapshot && snapshot.digest === digest(JSON.stringify(preview)), 'Open the original local preview.');
    const files = [...snapshot.files].map(([id, { grant, name, image }]) => {
      check(permitted(control), stopped);
      check(!this.host.busy(grant.path + '/' + name) && same(image, this.guard.read(grant, name)), conflict);
      return { id, name, text: image.text, edit: grant.edit };
    });
    const folders = [...snapshot.folders].map(([id, grant]) => {
      check(permitted(control), stopped);
      this.guard.verify(grant);
      return { id, name: grant.path.split('/').at(-1)!, create: true };
    });
    check(permitted(control), stopped);
    return { files, folders };
  }

  /** Validate every operation before making even one change. */
  private plan(snapshot: Snapshot, operations: Operation[]): Entry[] {
    const allowed = this.journal.properties();
    const touched = new Set<string>();
    function reserve(path: string) {
      const key = fold(path);
      check(!touched.has(key), 'Two operations use the same note or an ambiguous spelling.');
      touched.add(key);
    }
    return operations.map(op => {
      const entry: Entry = { kind: op.kind, state: 'ready', steps: [], reasons: [] };
      const refuse = (name: string, error: unknown): Entry => {
        if (operations.length === 1 || !(error instanceof Error)) throw error;
        return { kind: op.kind, state: 'conflict', steps: [], reasons: [],
          message: 'Skipped ' + name.slice(0, 200) + ': ' + error.message };
      };
      const prepareText = (path: string, before: string | null, action: 'create' | 'append' | 'replace') => {
        const local = new Set<string>();
        const prepared = prepare(before, action, op.text!, op.removeProperties, this.host.parseYaml, allowed, name => {
          if (!this.host.resolvesNote(name, path)) return false;
          local.add(name);
          return true;
        });
        entry.reasons.push(...prepared.reasons);
        if (prepared.replacements.length) entry.replacements = prepared.replacements;
        if (!entry.reasons.length && local.size) entry.localNotes = [...local];
        if (prepared.allowProperties.length) entry.allowProperties = prepared.allowProperties;
        return prepared.text;
      };
      const source = op.file === null ? undefined : snapshot.files.get(op.file);
      const grant = op.folder === null ? undefined : snapshot.folders.get(op.folder);
      // Both IDs before anything below can skip just this change: an answer with an unknown one is refused whole.
      check(op.kind === 'create' || source, 'Only selected, editable notes can be changed.');
      check((op.kind !== 'create' && op.kind !== 'move') || (grant?.create && grant.edit),
        'Choose an existing allowed destination folder. New folders are not supported.');
      if (source) {
        // Never written, so it gets no steps and takes no place.
        if (!source.grant.edit) return refuse(source.name, new Error('This note is only for reading.'));
        reserve(pathOf(source));
      }
      if (grant) {
        const name = op.name!;
        try { noteName(name); }
        catch (error) { return refuse(name, error); }
        const path = grant.path + '/' + name;
        reserve(path);
        const previous = [...snapshot.files.values()].find(f => pathOf(f) === path);
        if (previous) {
          check(previous.grant.edit, 'The destination is read-only.');
          entry.reasons.push('Overwrite a selected note.');
        } else if (this.guard.exists(grant, name)) {
          entry.state = 'conflict';
          entry.message = 'A destination already exists outside the selection. Select it explicitly to review an overwrite.';
        }
        let body: string;
        if (op.kind === 'move') {
          entry.reasons.push('Move a note and trash the original.');
          body = source!.image.text;
        } else {
          try { body = prepareText(path, previous?.image.text ?? null, 'create'); }
          catch (error) { return refuse(name, error); }
        }
        entry.steps.push(step(grant, name, previous?.image ?? null, body));
      }
      if (source) {
        const { grant, name, image } = source;
        if (op.kind === 'append' || op.kind === 'replace') {
          try { entry.steps.push(step(grant, name, image, prepareText(pathOf(source), image.text, op.kind))); }
          catch (error) { return refuse(name, error); }
        } else {
          if (op.kind === 'delete') entry.reasons.push('Move the note to trash.');
          entry.steps.push(step(grant, name, image, null));
        }
      }
      if (entry.reasons.length && entry.state === 'ready') entry.state = 'held';
      return entry;
    });
  }

  private remember(run: Receipt) {
    const result: Receipt = structuredClone(run);
    this.receipts.set(result, digest(JSON.stringify(run)));
    return result;
  }

  private verified(receipt: Receipt) {
    const key = this.receipts.get(receipt);
    check(key && key === digest(JSON.stringify(receipt)), 'Open the original local receipt first.');
    const run = this.journal.load(receipt.id);
    check(key === digest(JSON.stringify(run)), 'This receipt is stale. Open the latest local receipt.');
    return run;
  }

  private current(s: Step, undo: boolean) {
    const path = pathOf(s);
    check(s.grant.edit, conflict);
    check(!this.host.busy(path), openNote);
    const image = undo ? s.after && { ...s.after, stamp: s.stamp! } : s.before;
    if (!image) check(!this.guard.exists(s.grant, s.name), conflict);
    else {
      const actual = this.guard.read(s.grant, s.name);
      if (undo && actual) check(actual.text === image.text, edited);
      check(same(image, actual), conflict);
    }
    return image;
  }

  private async change(s: Step, undo: boolean, control: Access, start: () => void, copy?: Step, mode?: number, localNotes?: string[]) {
    const path = pathOf(s), intended = undo ? s.before : s.after;
    const verify = () => {
      check(permitted(control, undo), stopped);
      if (!undo && localNotes) check(localNotes.every(name => this.host.resolvesNote(name, path)), conflict);
      const current = this.current(s, undo);
      // A move uses two independently recoverable operations. Don't discard
      // the remaining copy if the first one changed before the second write.
      if (copy) {
        if (!undo) this.current(copy, true);
        // The original may never have been removed, or a crash may have left it unclear.
        else if (copy.state !== 'undone') this.current(copy, false);
        else {
          check(copy.before && copy.restoredStamp, conflict);
          this.current({ ...copy, before: { ...copy.before, stamp: copy.restoredStamp } }, false);
        }
      }
      check(permitted(control, undo), stopped);
      return current;
    };
    const expected = verify();
    if (!intended) {
      check(expected, conflict);
      await this.host.trash(path, () => { verify(); start(); });
    } else if (!expected) {
      start();
      this.guard.create(s.grant, s.name, intended.text, undo, undo ? s.before?.mode : mode);
    } else {
      await this.host.process(path, before => {
        check(verify()?.text === before, conflict);
        start();
        return intended.text;
      });
    }
    // Finish the write already in flight even if Stop arrived meanwhile.
    if (!intended) check(!this.guard.exists(s.grant, s.name), conflict);
    else {
      const actual = this.guard.read(s.grant, s.name);
      check(actual?.text === intended.text && actual.hash === intended.hash, conflict);
      if (undo) s.restoredStamp = actual.stamp;
      else s.stamp = actual.stamp;
    }
  }

  private async execute(run: Receipt, control: Access, mode: 'apply' | 'approve' | 'undo', trashCreated = false, only?: ReadonlySet<Entry>) {
    check(!this.running, 'Another file operation is in progress.');
    const undo = mode === 'undo';
    checkAction(control, undo, run.id);
    this.running = true;
    try {
      this.journal.save(run, mode === 'apply');
      for (const entry of run.entries) {
        if (only && !only.has(entry)) continue;
        if (!permitted(control, undo) || (undo && entry.state === 'held')) {
          if (undo && entry.state === 'held') entry.message = 'Undo canceled this pending change. Nothing was written.';
          if (entry.state === 'ready' || entry.state === 'held') entry.state = 'stopped';
          if (undo && entry.state === 'applied') entry.message = 'Undo stopped or is no longer authorized.';
          continue;
        }
        const steps = undo ? entry.steps.filter(s => s.state === 'done').reverse() : entry.steps;
        if (undo) {
          if (!steps.length || entry.steps.some(s => s.state === 'uncertain')) continue;
          if (trashCreated !== true && steps.some(s => !s.before)) {
            entry.message = 'Confirm before moving a created note to trash.';
            continue;
          }
        } else if (entry.state !== (mode === 'apply' ? 'ready' : 'held')) continue;
        if (!undo) entry.state = 'ready';
        delete entry.message;
        try {
          for (const s of steps) {
            // Approval and Undo can come days later, when the file was saved again or tagged. With the very text the
            // user was shown, or the agent left, that loses nothing. From here on it must stay this very file.
            const known = undo ? s.after : mode === 'approve' ? s.before : null;
            if (known) {
              const actual = this.guard.read(s.grant, s.name);
              if (actual?.text === known.text) { if (undo) s.stamp = actual.stamp; else s.before = actual; }
            }
            this.current(s, undo);
          }
        } catch (error) {
          entry.state = 'conflict';
          entry.message = error instanceof Error && [openNote, edited].includes(error.message) ? error.message : undo ? undoConflict : conflict;
          continue;
        }
        for (const [i, s] of steps.entries()) {
          if (!permitted(control, undo)) { entry.state = 'stopped'; entry.message = stopped; break; }
          s.state = undo ? 'undoing' : 'writing';
          this.journal.save(run);
          let started = false;
          try {
            // The new copy of a moved note goes only when the original is known to be in its place.
            const copy = undo && entry.kind === 'move' && s === entry.steps[0] ? entry.steps[1] : steps[i - 1];
            const mode = entry.kind === 'move' ? entry.steps[1]?.before?.mode : undefined;
            await this.change(s, undo, control, () => { started = true; }, copy, mode, entry.localNotes);
            s.state = undo ? 'undone' : 'done';
          } catch (error) {
            entry.state = permitted(control, undo) ? 'conflict' : 'stopped';
            entry.message = entry.state === 'stopped' ? stopped : undo ? undoConflict : conflict;
            if (error instanceof Error && [openNote, indexing, edited].includes(error.message)) entry.message = error.message;
            try {
              if (started) this.current(s, undo);
              s.state = undo ? 'done' : 'conflict';
            }
            catch { s.state = 'uncertain'; entry.message = needsReview; }
            this.journal.save(run);
            break;
          }
          this.journal.save(run);
          try { control.changed?.(pathOf(s)); } catch { /* progress does not control durability */ }
          if (i === steps.length - 1) entry.state = undo ? 'undone' : 'applied';
        }
      }
      if (mode === 'apply' && !permitted(control)) {
        for (const entry of run.entries) if (entry.state === 'held') entry.state = 'stopped';
      }
      this.journal.save(run);
      return this.remember(run);
    } finally { this.running = false; }
  }

  async apply(preview: Preview, rawChanges: string, control: Control) {
    const snapshot = this.previews.get(preview);
    check(snapshot && snapshot.digest === digest(JSON.stringify(preview)), 'Open the original local preview.');
    this.previews.delete(preview);
    check(permitted(control), stopped);
    const entries = this.plan(snapshot, parseChanges(rawChanges));
    const decisionIds = [...(control.decisionIds ?? [])];
    check(decisionIds.length <= 256 && decisionIds.every(id => /^d\d{1,20}$/.test(id)), 'Invalid decision reference.');
    return this.execute({ id: control.runId ?? randomUUID(), started: Date.now(), decisionIds, entries }, control, 'apply');
  }

  private selection(receipt: Receipt, indexes: readonly number[]) {
    check(!this.running, 'Another file operation is in progress.');
    const run = this.verified(receipt);
    const invalid = 'Choose only pending changes from this run, each once.';
    check(Array.isArray(indexes) && indexes.length > 0 && indexes.length <= run.entries.length, invalid);
    const chosen = new Set<Entry>();
    for (const index of indexes) {
      const entry = run.entries[index];
      check(Number.isInteger(index) && entry?.state === 'held' && !chosen.has(entry), invalid);
      chosen.add(entry);
    }
    return { run, chosen };
  }

  /** The UI supplies explicit zero-based decisions on this exact receipt. */
  async approve(receipt: Receipt, control: Control, indexes: readonly number[], alwaysAllow: readonly string[] = []) {
    const { run, chosen } = this.selection(receipt, indexes);
    const held = [...chosen];
    const offered = new Set(held.flatMap(e => e.allowProperties ?? []));
    check(Array.isArray(alwaysAllow), 'Choose only the properties offered for this review.');
    const names = [...new Set(alwaysAllow)];
    check(names.every(n => offered.has(n) && canRemember(n)), 'Choose only the properties offered for this review.');
    // The user may have opened a note to review it. Keep the whole selection retryable.
    for (const entry of held) for (const step of entry.steps) check(!this.host.busy(pathOf(step)), openNote);
    const result = await this.execute(run, control, 'approve', false, chosen);
    if (names.length && permitted(control)) {
      const applied = new Set(held.filter(e => e.state === 'applied').flatMap(e => e.allowProperties ?? []));
      const remembered = names.filter(n => applied.has(n));
      if (remembered.length) this.journal.allow(remembered);
    }
    return result;
  }

  async leaveOut(receipt: Receipt, control: Access, indexes: readonly number[]) {
    const { run, chosen } = this.selection(receipt, indexes);
    const recovery = control.recovery === true;
    checkAction(control, recovery, run.id);
    check(permitted(control, recovery), stopped);
    for (const entry of chosen) entry.state = 'left-out';
    this.journal.save(run);
    return this.remember(run);
  }

  async undo(receipt: Receipt, control: RecoveryControl, trashCreated = false) {
    return this.execute(this.verified(receipt), control, 'undo', trashCreated);
  }

  async undoEntry(receipt: Receipt, control: RecoveryControl, index: number, trashCreated = false) {
    const run = this.verified(receipt);
    const only = run.entries[index];
    check(Number.isInteger(index) && only && only.steps.some(s => s.state === 'done') &&
      !only.steps.some(s => s.state === 'uncertain'), 'Choose an applied edit from this run.');
    return this.execute(run, control, 'undo', trashCreated, new Set([only]));
  }

  /** Reconcile locally; never continue a write or grant a missing approval on startup. */
  history() {
    check(!this.running, 'Wait for the current file operation.');
    this.historyProblems.length = 0;
    this.journal.properties();
    if (this.propertyProblem) this.historyProblems.push(this.propertyProblem);
    const receipts: Receipt[] = [];
    for (const id of this.journal.ids()) {
      let run: Receipt;
      try { run = this.journal.load(id); }
      catch {
        this.historyProblems.push('Cannot verify ' + id + '.json. Undo is unavailable for this run.');
        continue;
      }
      let changed = false;
      for (const entry of run.entries) {
        for (const s of entry.steps) {
          if (s.state !== 'writing' && s.state !== 'undoing') continue;
          const undo = s.state === 'undoing';
          try {
            const image = this.guard.read(s.grant, s.name);
            const intended = undo ? s.before : s.after;
            if (same(image, undo ? s.after && { ...s.after, stamp: s.stamp! } : s.before)) {
              s.state = undo ? 'done' : 'conflict';
            } else if (image?.hash === intended?.hash) {
              // Content alone cannot prove whose file it was. Don't restore
              // over a matching file without a durable post-write identity.
              s.state = undo ? 'undone' : 'uncertain';
            } else s.state = 'conflict';
          } catch { s.state = 'uncertain'; }
          entry.state = 'interrupted';
          entry.message = needsReview;
          changed = true;
        }
        if (entry.state === 'ready') {
          entry.state = entry.steps.every(s => s.state === 'done') ? 'applied' : 'interrupted';
          changed = true;
        }
      }
      if (changed) this.journal.save(run);
      receipts.push(this.remember(run));
    }
    return receipts.sort((a, b) => b.started - a.started);
  }
}
