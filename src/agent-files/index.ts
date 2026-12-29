import { randomUUID } from 'node:crypto';
import { parseChanges, type Control, type Entry, type Host, type Operation, type Preview, type Receipt, type Step } from './contract';
import { Guard, check, digest, fold, MAX_TOTAL, noteName, type Grant, type Image } from './guard';
import { Journal } from './journal';
import { note, prepare } from './prose';

export { CHANGE_SCHEMA } from './contract';
export type { Control, Entry, Host, Operation, Preview, Receipt, Step } from './contract';
export type { Grant } from './guard';

type Selected = { grant: Grant; name: string; image: Image };
interface Snapshot {
  files: Map<string, Selected>;
  folders: Map<string, Grant>;
  digest: string;
}
const pathOf = (s: Pick<Step, 'grant' | 'name'>) => s.grant.path + '/' + s.name;
const same = (a: Image | null, b: Image | null) => a === null ? b === null :
  b && a.stamp === b.stamp && a.hash === b.hash && a.text === b.text;
const step = (grant: Grant, name: string, before: Image | null, text: string | null): Step => ({
  grant, name, before, after: text === null ? null : { text, hash: digest(text) }, state: 'planned',
});
const conflict = 'A note is open, changed, unavailable or no longer allowed. Check the current files.';
const undoConflict = 'Undo skipped this change. A note is open, changed, missing or no longer allowed.';
const stopped = 'The run stopped. No further changes were started.';
const needsReview = 'This write may have been interrupted. Automatic Undo is unavailable. Check the files.';

function permitted(control: Control) {
  try { return control.authorized() === true && !control.signal.aborted; } catch { return false; }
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
  private guard: Guard;
  private journal: Journal;
  private host: Host;
  private previews = new WeakMap<Preview, Snapshot>();
  private receipts = new WeakMap<Receipt, string>();
  private running = false;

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
      const slash = path.lastIndexOf('/');
      check(slash > 0, 'Choose a note in a granted folder.');
      const grant = this.guard.within(grants, path.slice(0, slash)), name = path.slice(slash + 1);
      noteName(name);
      check(!this.host.busy(path), conflict);
      const image = this.guard.read(grant, name);
      check(image && (total += Buffer.byteLength(image.text)) <= MAX_TOTAL, 'Missing note or too much selected text.');
      note(image.text);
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
    const touched = new Set<string>();
    function reserve(path: string) {
      const key = fold(path);
      check(!touched.has(key), 'Two operations use the same note or an ambiguous spelling.');
      touched.add(key);
    }
    return operations.map(op => {
      const entry: Entry = { kind: op.kind, state: 'ready', steps: [], reasons: [] };
      const source = op.file === null ? undefined : snapshot.files.get(op.file);
      if (op.kind !== 'create') {
        check(source?.grant.edit, 'Only selected, editable notes can be changed.');
        reserve(pathOf(source));
      }
      if (op.kind === 'create' || op.kind === 'move') {
        const grant = snapshot.folders.get(op.folder!);
        check(grant?.create && grant.edit, 'Choose an existing allowed destination folder. New folders are not supported.');
        const name = op.name!;
        check(!/[\\/]/.test(name), 'Choose an existing destination folder. Creating folders is not supported.');
        noteName(name);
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
          const prepared = prepare(previous?.image.text ?? null, 'create', op.text!, []);
          entry.reasons.push(...prepared.reasons);
          body = prepared.text;
        }
        entry.steps.push(step(grant, name, previous?.image ?? null, body));
      }
      if (source) {
        const { grant, name, image } = source;
        if (op.kind === 'append' || op.kind === 'replace') {
          const prepared = prepare(image.text, op.kind, op.text!, op.removeProperties);
          entry.reasons.push(...prepared.reasons);
          entry.steps.push(step(grant, name, image, prepared.text));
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
    check(s.grant.edit && !this.host.busy(path), conflict);
    const image = undo ? s.after && { ...s.after, stamp: s.stamp! } : s.before;
    if (!image) check(!this.guard.exists(s.grant, s.name), conflict);
    else check(same(image, this.guard.read(s.grant, s.name)), conflict);
    return image;
  }

  private async change(s: Step, undo: boolean, control: Control, copy?: Step) {
    const path = pathOf(s), intended = undo ? s.before : s.after;
    const verify = () => {
      check(permitted(control), stopped);
      const current = this.current(s, undo);
      // A move uses two independently recoverable operations. Don't discard
      // the remaining copy if the first one changed before the second write.
      if (copy) {
        if (!undo) this.current(copy, true);
        else {
          check(copy.before && copy.restoredStamp, conflict);
          this.current({ ...copy, before: { ...copy.before, stamp: copy.restoredStamp } }, false);
        }
      }
      check(permitted(control), stopped);
      return current;
    };
    const expected = verify();
    if (!intended) {
      check(expected, conflict);
      await this.host.trash(path, verify);
    } else if (!expected) {
      this.guard.create(s.grant, s.name, intended.text, undo);
    } else {
      await this.host.process(path, before => {
        check(verify()?.text === before, conflict);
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

  private async execute(run: Receipt, control: Control, mode: 'apply' | 'approve' | 'undo', trashCreated = false) {
    check(!this.running, 'Another file operation is in progress.');
    this.running = true;
    const undo = mode === 'undo';
    try {
      this.journal.save(run);
      for (const entry of run.entries) {
        if (!permitted(control) || (undo && entry.state === 'held')) {
          if (entry.state === 'ready' || entry.state === 'held') entry.state = 'stopped';
          if (undo && entry.state === 'applied') entry.message = 'Undo stopped or is no longer authorized.';
          continue;
        }
        const steps = undo ? entry.steps.filter(s => s.state === 'done').reverse() : entry.steps;
        if (undo) {
          if (!steps.length || entry.steps.some(s => s.state === 'uncertain')) continue;
          if (!trashCreated && steps.some(s => !s.before)) {
            entry.message = 'Confirm before moving a created note to trash.';
            continue;
          }
        } else if (entry.state !== (mode === 'apply' ? 'ready' : 'held')) continue;
        if (!undo) entry.state = 'ready';
        delete entry.message;
        try {
          for (const s of steps) this.current(s, undo);
        } catch {
          entry.state = 'conflict';
          entry.message = undo ? undoConflict : conflict;
          continue;
        }
        for (const [i, s] of steps.entries()) {
          if (!permitted(control)) { entry.state = 'stopped'; entry.message = stopped; break; }
          s.state = undo ? 'undoing' : 'writing';
          this.journal.save(run);
          try {
            const copy = undo && entry.kind === 'move' && s === entry.steps[0] && entry.steps[1]?.state === 'undone'
              ? entry.steps[1] : steps[i - 1];
            await this.change(s, undo, control, copy);
            s.state = undo ? 'undone' : 'done';
          } catch {
            entry.state = permitted(control) ? 'conflict' : 'stopped';
            entry.message = entry.state === 'stopped' ? stopped : undo ? undoConflict : conflict;
            try { this.current(s, undo); s.state = undo ? 'done' : 'conflict'; }
            catch { s.state = 'uncertain'; entry.message = needsReview; }
            this.journal.save(run);
            break;
          }
          this.journal.save(run);
          try { control.changed?.(pathOf(s)); } catch { /* progress does not control durability */ }
          if (i === steps.length - 1) entry.state = undo ? 'undone' : 'applied';
        }
      }
      if (!permitted(control)) {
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
    return this.execute({ id: randomUUID(), started: Date.now(), decisionIds, entries }, control, 'apply');
  }

  /** Call only after one explicit decision on the exact held before/after images. */
  async approve(receipt: Receipt, control: Control) {
    return this.execute(this.verified(receipt), control, 'approve');
  }

  async undo(receipt: Receipt, control: Control, trashCreated = false) {
    return this.execute(this.verified(receipt), control, 'undo', trashCreated);
  }

  /** Reconcile locally; never continue a write or grant a missing approval on startup. */
  history() {
    check(!this.running, 'Wait for the current file operation.');
    return this.journal.ids().map(id => {
      const run = this.journal.load(id);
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
      return this.remember(run);
    }).sort((a, b) => b.started - a.started);
  }
}
