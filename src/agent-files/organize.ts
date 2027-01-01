import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { check, fileOf, folderOf, Guard, joinPath, MAX_NOTE, noteName, physical, proposedName, reserved, visibleFold, MAX_DEPTH, type Grant, type Image } from './guard';
import { judge, opening } from '../context/gate';
import { hideKeys } from '../context/private';

/** Trusted local inputs. A chat reply supplies only IDs, a basename or a tag.
 * The host must check the live chat, settings, vault and exclusions on each call.
 * It must never turn a note suggestion into a grant. */
export interface OrganizationHost {
  revision(): string;
  allowed(path: string, access: 'edit' | 'destination' | 'link'): boolean;
  busy(path: string): boolean;
  resolves(source: string, link: string): string | undefined;
  parseYaml(text: string): unknown;
  /** Invoke check immediately before the single change, inside the host's write lock.
   * Rename must refuse existing targets, never trash, copy or rewrite references.
   * Invoke committed synchronously after writing, still inside that same lock.
   * If the host can't guarantee this, don't supply a rename capability. */
  renameExclusive?(from: string, to: string, check: () => void, committed: () => void): Promise<void>;
  /** A host that puts a new file in the note's place gives committed the identity of that file, made by itself. */
  process(path: string, compare: (current: string) => string, committed: (made?: string) => void): Promise<void>;
}

/** Thrown by a host when it is sure that the note is as it was. Its words are for the user. */
export class Untouched extends Error {}
/** Thrown by a host when a save got in the way and it kept the files instead of choosing. Its words name them. */
export class Kept extends Error {}

export type OrganizationAction =
  | { kind: 'move'; note: string; folder: string }
  | { kind: 'rename'; note: string; name: string }
  | { kind: 'tag'; note: string; tag: string }
  | { kind: 'link'; note: string; target: string };

/** For local plain-text display only. No preview or receipt is an outbound message. */
export type OrganizationPreview = Readonly<{
  kind: OrganizationAction['kind']; from: string; to: string;
  before: string; after: string; warning: string;
  /** A folder that approving this change makes first. */
  makes?: string;
}>;
export type OrganizationReceipt = Readonly<{ change: OrganizationPreview }>;

type Location = { path: string; dir: Grant; name: string };
type Note = Location & { image: Image };
/** A folder that does not exist yet, one level under one that does. */
type Planned = { path: string; parent: Grant; name: string };
type Made = { path: string; identity: string };
/** `make`: the folder to make first. `made`: the folder this change made, which Undo takes away again if it is empty. */
type Plan = { view: OrganizationPreview; source: Note; destination: Location; link?: Note; make?: Planned; made?: Made };
const changed = 'The note, destination or permissions changed. Review a new proposal.';
const uncertain = 'The change may have been applied. Check the note before trying again. No automatic Undo is available.';
const invalid = 'Use one selected note and a valid move, rename, tag or link.';
const wait = 'Review the current change, then try again.';
const clean = (s: string) => !hideKeys(s).keys;
const fields = { move: 'folder', rename: 'name', tag: 'tag', link: 'target' } as const;

/** No arbitrary body edits, instructions, authorizations, filesystem paths or extra fields. */
function action(input: unknown): OrganizationAction {
  check(!!input && typeof input === 'object' && !Array.isArray(input), invalid);
  const row = input as Record<string, unknown>, kind = row.kind;
  check(typeof kind === 'string' && Object.hasOwn(fields, kind), invalid);
  const field = fields[kind as keyof typeof fields];
  const keys = Object.keys(row);
  check(keys.length === 3 && ['kind', 'note', field].every(k => keys.includes(k) && typeof row[k] === 'string'), invalid);
  return row as OrganizationAction;
}

/** Undo of a tag or link leaves a new file at the note's name. Older receipts may still find the note by this. */
const successors = new Map<string, string>();
const latest = (file: string) => { for (let next = successors.get(file); next; next = successors.get(file)) file = next; return file; };

/** One coordinator per chat. IDs and local receipts die with the session. */
export class Organization {
  private notes = new Map<string, Location & { identity: string }>();
  private folders = new Map<string, Grant | Planned>();
  private current?: Plan;
  private receipts = new WeakMap<OrganizationReceipt, Plan>();
  private writing = false;
  private closed = false;
  private quietUntil = 0;
  private readonly revision: string;

  constructor(private guard: Guard, private host: OrganizationHost,
    selected: readonly string[], destinations: readonly string[], creating?: string) {
    this.revision = host.revision();
    check(!!this.revision && selected.length > 0 && selected.length <= 32 && destinations.length <= 32, invalid);
    for (const path of new Set(selected)) {
      check(host.allowed(path, 'edit') === true || host.allowed(path, 'link') === true, changed);
      const at = this.location(path), stamp = guard.noteStamp(at.dir, at.name);
      check(stamp, changed);
      this.notes.set(randomUUID(), { ...at, identity: fileOf(stamp) });
    }
    for (const path of new Set(destinations)) {
      check(clean(path) && host.allowed(path, 'destination') === true, invalid);
      this.folders.set(randomUUID(), guard.bind(path, true, true));
    }
    if (creating !== undefined) {
      const name = creating.slice(creating.lastIndexOf('/') + 1), parent = folderOf(creating);
      // The same rules as for a new note's name: visible, unambiguous and not reserved.
      proposedName(`${name}.md`);
      check(!reserved(name), invalid);
      check(joinPath(parent, name) === creating && clean(creating) && host.allowed(creating, 'destination') === true, invalid);
      // Asked before anything is made: the guard takes no folder deeper than this, also not the one just created.
      check(creating.split('/').length <= MAX_DEPTH, 'Choose a shallower folder.');
      const planned = { path: creating, parent: guard.bind(parent, true, true), name };
      this.absent(planned);
      this.folders.set(randomUUID(), planned);
    }
  }

  /** Nothing in the parent has the new folder's name, or one that looks the same. */
  private absent(planned: Planned) {
    this.guard.verify(planned.parent);
    const key = visibleFold(planned.name);
    check(!readdirSync(join(this.guard.root, planned.parent.path)).some(other => visibleFold(other) === key),
      'A folder or file with that name is already there.');
  }

  /** Only if it is still the folder that was made, and empty: the system refuses to remove any other. */
  private removeEmpty(made: Made) {
    try {
      if (this.guard.bind(made.path, false, false).identity !== made.identity) return false;
      rmdirSync(join(this.guard.root, made.path));
      return true;
    } catch { return false; }
  }

  /** Local picker only. Even names require a separate reviewed outbound message to share. */
  choices() {
    this.active();
    return {
      notes: Array.from(this.notes, ([id, { path }]) => ({ id, path })),
      folders: Array.from(this.folders, ([id, grant]) => ({ id, path: grant.path })),
    };
  }

  close() { this.closed = true; this.current = undefined; this.notes.clear(); this.folders.clear(); }
  dismiss() { this.current = undefined; }

  private active() {
    check(!this.closed && this.host.revision() === this.revision, changed);
  }

  private location(path: string): Location {
    const name = path.slice(path.lastIndexOf('/') + 1), folder = folderOf(path);
    noteName(name);
    check(joinPath(folder, name) === path && clean(path), invalid);
    return { path, name, dir: this.guard.bind(folder, true, false) };
  }

  private read(at: Location, access: 'edit' | 'link', expected: string): Note {
    this.active();
    check(this.host.allowed(at.path, access) === true && this.host.busy(at.path) === false, changed);
    const image = this.guard.read(at.dir, at.name, expected);
    check(image && judge(opening(image.text), t => this.host.parseYaml(t)) === 'note' && clean(image.text), changed);
    return { ...at, image };
  }

  private selected(id: string, access: 'edit' | 'link'): Note {
    const at = this.notes.get(id);
    check(at, invalid);
    const stamp = this.guard.noteStamp(at.dir, at.name);
    check(stamp && fileOf(stamp) === at.identity, changed);
    const note = this.read(at, access, stamp);
    check(fileOf(note.image.stamp) === at.identity, changed);
    return note;
  }

  private vacant(at: Location) {
    check(this.host.allowed(at.path, 'destination') === true && this.host.allowed(at.path, 'edit') === true &&
      this.host.busy(at.path) === false, changed);
    check(!this.guard.exists(at.dir, at.name), 'That destination is already in use.');
    this.guard.checkNew(at.dir, at.name);
  }

  private vacantIn(make: Planned, path: string) {
    check(this.host.allowed(path, 'destination') === true && this.host.allowed(path, 'edit') === true &&
      this.host.busy(path) === false, changed);
    this.absent(make);
  }

  /** Calling preview invalidates the prior proposal, even if this request is rejected. */
  preview(input: unknown): OrganizationPreview {
    this.dismiss();
    this.active();
    check(!this.writing, wait);
    const op = action(structuredClone(input)), source = this.selected(op.note, 'edit');
    const before = source.image.text;
    let destination: Location = source, link: Note | undefined, make: Planned | undefined, after = before, warning = '';
    if (op.kind === 'rename' || op.kind === 'move') {
      check(this.host.renameExclusive, 'Safe renaming is unavailable in this vault.');
      const chosen = op.kind === 'move' ? this.folders.get(op.folder) : source.dir;
      check(chosen, invalid);
      if ('parent' in chosen) make = chosen;
      // Until the folder is made, its parent stands in for it.
      const dir = 'parent' in chosen ? chosen.parent : chosen;
      const name = op.kind === 'rename' ? op.name : source.name;
      // Undo must be able to use the old basename as a new destination.
      this.guard.checkRestorable(source.dir, source.name);
      check(this.host.allowed(source.path, 'destination') === true, changed);
      proposedName(name);
      const path = joinPath(chosen.path, name);
      check(clean(path) && visibleFold(path) !== visibleFold(source.path), invalid);
      destination = { dir, path, name };
      if (make) this.vacantIn(make, path); else this.vacant(destination);
      warning = 'Links are not rewritten. Check references to this note after the change.';
    } else {
      let addition: string;
      if (op.kind === 'tag') {
        check(op.tag.length <= 80 && /^[\p{L}_][\p{L}\p{N}_-]*(?:\/[\p{L}\p{N}_-]+)*$/u.test(op.tag), invalid);
        addition = '#' + op.tag;
      } else {
        link = this.selected(op.target, 'link');
        check(link.path !== source.path && this.host.resolves(source.path, link.path) === link.path, invalid);
        addition = '[[' + link.path + ']]';
      }
      check(!before.includes(addition), 'This note already contains that tag or link.');
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      after = before + (before && !before.endsWith('\n') ? eol : '') + addition + eol;
      check(Buffer.byteLength(after) <= MAX_NOTE && clean(after), invalid);
    }
    const view = Object.freeze({ kind: op.kind, from: source.path, to: destination.path, before, after, warning, ...make && { makes: make.path } });
    this.current = { view, source, destination, link, make };
    return view;
  }

  /** A write that failed can still have moved the file's change time. The same file with the same words is still the one. */
  private untouched(plan: Plan): Plan {
    try {
      const { source } = plan, stamp = this.guard.noteStamp(source.dir, source.name);
      if (!stamp || fileOf(stamp) !== latest(fileOf(source.image.stamp))) return plan;
      // The same gate as every other reading: nothing is read that may no longer be.
      const now = this.read(source, 'edit', stamp);
      if (now.image.text === plan.view.before) return { ...plan, source: now };
    } catch { /* then the next press says what is wrong */ }
    return plan;
  }

  /** Whether this Undo can still be pressed. */
  canUndo(receipt: OrganizationReceipt) { return this.receipts.has(receipt); }

  /** Only the exact object displayed locally, never a copy from a chat or disk. */
  async approve(view: OrganizationPreview): Promise<OrganizationReceipt> {
    const plan = this.current;
    check(plan && plan.view === view, wait);
    this.begin();
    this.dismiss();
    try {
      const inverse = await this.commit(plan);
      const receipt = Object.freeze({ change: view });
      this.receipts.set(receipt, inverse);
      return receipt;
    } finally { this.end(); }
  }

  /** For a move that made a folder, says whether that folder is gone again. */
  async undo(receipt: OrganizationReceipt): Promise<{ folder: string; removed: boolean } | void> {
    let plan = this.receipts.get(receipt);
    check(plan, wait);
    this.begin();
    this.receipts.delete(receipt);
    this.dismiss();
    // A later Undo can have put a new file with the same words in the note's place. The first press finds it too.
    plan = this.untouched(plan);
    try {
      await this.commit(plan);
      if (plan.made) return { folder: plan.made.path, removed: this.removeEmpty(plan.made) };
    }
    catch (error) {
      // Nothing was written, so the same Undo can be tried again.
      if (!(error instanceof Kept) && !(error instanceof Error && error.message === uncertain)) this.receipts.set(receipt, this.untouched(plan));
      throw error;
    } finally { this.end(); }
  }

  private begin() {
    this.active();
    check(!this.writing && performance.now() >= this.quietUntil, wait);
    this.writing = true;
  }
  private end() { this.writing = false; this.quietUntil = performance.now() + 800; }

  private async commit(plan: Plan): Promise<Plan> {
    const { source, view, link, make } = plan, move = source.path !== plan.destination.path;
    let destination = plan.destination, made: Made | undefined;
    const verify = () => {
      const current = this.read(source, 'edit', source.image.stamp);
      check(current.image.stamp === source.image.stamp && current.image.text === view.before, changed);
      if (link) check(this.read(link, 'link', link.image.stamp).image.stamp === link.image.stamp &&
        this.host.resolves(source.path, link.path) === link.path, changed);
      if (move) {
        this.guard.checkRestorable(source.dir, source.name);
        check(this.host.allowed(source.path, 'destination') === true, changed);
        if (make && !made) this.vacantIn(make, destination.path); else this.vacant(destination);
      }
      this.active();
    };
    verify();
    let stamp: string | null = null, started = false;
    const before = () => {
      check(!started, changed);
      verify();
      if (make) {
        // Not recursive: it fails if anything took the name meanwhile.
        const folder = join(this.guard.root, make.path);
        mkdirSync(folder);
        const which = () => physical(lstatSync(folder, { bigint: true })), own = which();
        let grant: Grant;
        // Whatever refuses it now, the folder made a moment ago is not left behind.
        try { grant = this.guard.bind(make.path, true, true); } catch (error) {
          // Only that one: another put in its place is not ours to remove.
          try { if (which() === own) rmdirSync(folder); } catch { /* gone, or no longer empty */ }
          throw error;
        }
        made = { path: make.path, identity: grant.identity };
        destination = { ...destination, dir: grant };
        verify();
      }
      started = true;
    };
    const committed = (made?: string) => {
      this.active();
      check(started && !stamp, uncertain);
      stamp = this.guard.noteStamp(destination.dir, destination.name);
      check(stamp && fileOf(stamp) === (made ?? fileOf(source.image.stamp)), uncertain);
      if (made && made !== fileOf(source.image.stamp)) successors.set(fileOf(source.image.stamp), made);
    };
    let written: Note;
    try {
      if (move) {
        check(this.host.renameExclusive, changed);
        await this.host.renameExclusive(source.path, destination.path, before, committed);
      } else {
        await this.host.process(source.path, text => { check(text === view.before, changed); before(); return view.after; }, committed);
      }
      check(stamp, uncertain);
      // The write checked itself. If the exclusions can't be checked now, the note is not read again, and Undo waits until they can.
      written = this.host.allowed(destination.path, 'edit') === true ? this.read(destination, 'edit', stamp)
        : { ...destination, image: { ...source.image, text: view.after, stamp } };
      check(written.image.stamp === stamp && written.image.text === view.after &&
        (!move || !this.guard.exists(source.dir, source.name)), uncertain);
    } catch (error) {
      // Nothing was moved into it, or else it is not empty and stays.
      if (made && !stamp) this.removeEmpty(made);
      if (error instanceof Kept || (error instanceof Untouched && !stamp)) throw error;
      throw new Error(started ? uncertain : changed);
    }
    const { makes: _, ...back } = view;
    return {
      source: written, destination: source, made,
      view: Object.freeze({ ...back, from: view.to, to: view.from, before: view.after, after: view.before }),
    };
  }
}
