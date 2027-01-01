import { randomUUID } from 'node:crypto';
import type { Checked } from '../context/contract';
import type { Review } from './contract';
import { expectedFor, lastLook } from './send-check';
import { checkRead, checkUse, disconnected, folderProblem, leftOut, notSent, RefusedNote, safePath, unchanged, vaultProblem, type Access as NoteAccess, type AgentPolicy, type Usable } from './permission';
import { parseChanges, type Control, type Entry, type Host, type Operation, type Preview, type Receipt, type RecoveryControl, type Step } from './contract';
import { Guard, check, digest, fileOf, fold, MAX_TOTAL, noteName, visibleFold, type Grant, type Image, folderOf, joinPath, TOP } from './guard';
import { Journal } from './journal';
import { canRemember, note, prepare, values } from './prose';

export { CHANGE_SCHEMA, parseReply } from './contract';
export type { Control, Entry, Host, Operation, Preview, Receipt, RecoveryControl, Replacement, Review, Step } from './contract';
export type { Grant } from './guard';
export type Watched = ReturnType<FileGate['watch']>;

type Selected = { grant: Grant; name: string; image: Image; verdict: Usable; edit: boolean };
interface Snapshot {
  access: NoteAccess;
  grants: readonly Grant[];
  additions: Review[];
  files: Map<string, Selected>;
  folders: Map<string, Grant>;
  digest: string;
}
const pathOf = (s: Pick<Step, 'grant' | 'name'>) => joinPath(s.grant.path, s.name);
// Editors have their own line ends.
const plain = (text: string) => text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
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
const withdrawn = 'Your note choice or an exclusion no longer allows this, so it was not written.';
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
  policy: AgentPolicy | (() => AgentPolicy);
  root: string;
  history: string;
  host: Host;
  /** Include current template folders, custom settings and answer folders. */
  excluded: () => readonly string[];
  /** Trusted local selection only. Never take this from the response or vault. */
  localPilot: boolean;
}

/** One instance per vault, created by the local store, never by a chat or tool. */
/** Whose permission to ask for: an AI and its model. A bare text is a model of Codex. */
export type By = string | { ai: string; model?: string };

export class FileGate {
  readonly historyProblems: string[] = [];
  private guard: Guard;
  private journal: Journal;
  private host: Host;
  private readonly resolvePolicy: () => AgentPolicy;
  private reviews = new WeakMap<Review, { path: string; image: Image; verdict: Usable; grants: readonly Grant[]; access: NoteAccess; opened: boolean }>();
  private previews = new WeakMap<Preview, Snapshot>();
  private receipts = new WeakMap<Receipt, string>();
  private running = false;

  get propertyProblem() { return this.journal.propertyProblem; }

  constructor(options: Options) {
    check(options.localPilot === true, 'Choose a separate, local, unsynced pilot vault first.');
    this.host = options.host;
    const policy = options.policy;
    this.resolvePolicy = typeof policy === 'function' ? policy : () => policy ?? disconnected;
    this.guard = new Guard(options.root, options.excluded);
    this.journal = new Journal(options.history, this.guard.vault, options.root);
  }

  selectableFolders(paths: readonly string[], refused?: (path: string, reason: string) => void) {
    return this.guard.selectableFolders(paths, refused);
  }

  bind(path: string, edit = false, create = false) {
    return this.guard.bind(path, edit, create);
  }

  access(grants: readonly Grant[], by?: By): NoteAccess {
    const { ai, model } = typeof by === 'object' ? by : { ai: 'codex', model: by };
    // The whole vault is said with its own field, never with a path: the connector then narrows nothing beyond his note settings.
    const whole = grants.some(g => g.scope === 'vault');
    return { policy: this.resolvePolicy(), who: { kind: 'agent', ai, ...(model && { model }), ...(whole && { whole: true as const }),
      folders: grants.filter(g => !g.scope).map(g => g.path) } };
  }

  preview(grants: readonly Grant[], paths: string[], destinations?: string[], added: readonly Review[] = [], by?: By): Preview {
    check(grants.length <= 32 && paths.length <= 32 && (destinations?.length ?? 0) <= 32, 'Select fewer files or folders.');
    check(new Set(grants.map(g => fold(g.path))).size === grants.length, 'Choose each folder once.');
    for (const g of grants) this.guard.verify(g);
    const result: Preview = { files: [], folders: [] };
    const access = this.access(grants, by), additions: Review[] = [];
    const files = new Map<string, Selected>(), folders = new Map<string, Grant>();
    const skip = (path: string, error: unknown, local = false) => {
      if (!(error instanceof Error) || 'code' in error || (!local && !(error instanceof RefusedNote))) throw error;
      if (paths.length === 1) throw new Error(notSent(path, error.message));
      (result.skipped ??= []).push({ path, message: error.message });
    };
    let total = 0;
    for (const path of new Set(paths)) {
      const { grant, name } = this.place(grants, path);
      try { checkRead(access, path); } catch (error) { skip(path, error); continue; }
      let image: Image;
      try {
        noteName(name);
        check(!this.host.busy(path), openNote);
        image = this.look(grant, name);
      }
      catch (error) { skip(path, error, true); continue; }
      check((total += Buffer.byteLength(image.text)) <= MAX_TOTAL, 'Too much selected text.');
      let verdict: Usable;
      try { verdict = checkUse(access, path, image.text); } catch (error) { skip(path, error); continue; }
      const approved = verdict.use === 'left-out' && added.find(review => {
        const seen = this.reviews.get(review);
        return seen && seen.opened && seen.access.policy === access.policy && seen.grants === grants && seen.access.who.ai === access.who.ai && seen.access.who.model === access.who.model &&
          seen.path === path && same(seen.image, image) && unchanged(seen.verdict, verdict);
      });
      if (approved) additions.push(approved);
      else if (verdict.use === 'left-out') {
        const review = Object.freeze({ id: randomUUID(), text: verdict.text });
        this.reviews.set(review, { grants, path, image, verdict, access, opened: false });
        (result.skipped ??= []).push({ path, message: leftOut(verdict.details), review });
        continue;
      }
      const reason = verdict.hidden > 0 || safePath(name) !== name
        ? "likely key hidden, so this run can't change it"
        : verdict.text !== image.text ? "text changed before sending, so this run can't change it" : undefined;
      const edit = grant.edit && !reason;
      const id = randomUUID();
      files.set(id, { grant, name, image, verdict, edit });
      result.files.push({ id, path, text: verdict.text, edit, hidden: verdict.hidden, added: verdict.use === 'left-out', reason });
    }
    // With the whole vault, new notes can go to the top or beside a chosen note. No other folder is named.
    const wanted = new Set(destinations ?? [...grants.filter(g => g.create).map(g => g.path),
      ...grants.some(g => g.scope && g.create) ? [...files.values()].map(f => f.grant.path) : []]);
    // A chosen folder inside the whole vault can allow less than the vault does.
    if (!destinations) for (const path of wanted) if (!this.guard.within(grants, path).create) wanted.delete(path);
    check(wanted.size <= 32, 'Select fewer files or folders.');
    for (const path of wanted) {
      const grant = this.guard.within(grants, path);
      check(grant.create && grant.edit, 'Creation is not allowed here.');
      const message = folderProblem(access, path);
      check(!vaultProblem(message), message);
      if (message) {
        (result.skipped ??= []).push({ path, message });
        continue;
      }
      const id = randomUUID();
      folders.set(id, grant);
      result.folders.push({ id, path, create: true });
    }
    this.previews.set(result, { access, grants, additions, files, folders, digest: digest(JSON.stringify(result)) });
    return result;
  }

  /** Only called when the user opens this exact review. Never upgrade a stale one. */
  async openReview(review: Review): Promise<boolean> {
    const seen = this.reviews.get(review);
    if (!seen) return false;
    const { access: { policy, who }, path, grants, image, verdict } = seen;
    try {
      if (policy !== this.resolvePolicy()) return false;
      if (policy.open) {
        const opened = await policy.open(who, path);
        if (!opened || opened.text !== review.text || opened.print !== verdict.print || opened.hidden !== verdict.hidden) return false;
      }
      if (policy !== this.resolvePolicy()) return false;
      const { grant, name } = this.place(grants, path);
      checkRead(seen.access, path);
      if (this.host.busy(path) || !same(image, this.guard.read(grant, name)) ||
        !unchanged(verdict, checkUse(seen.access, path, image.text)) || this.reviews.get(review) !== seen) return false;
      seen.opened = true;
      return true;
    } catch { return false; }
  }

  /** An old review or preview is never a grant from a new session. */
  private snapshot(preview: Preview) {
    const snapshot = this.previews.get(preview);
    check(snapshot && snapshot.digest === digest(JSON.stringify(preview)), 'Open the original local preview.');
    check(snapshot.access.policy === this.resolvePolicy(), conflict);
    return snapshot;
  }

  /** One set of permissions for this launch. No note text or print goes to the log or form. */
  watch(preview: Preview, expected = expectedFor(preview)) {
    const snapshot = this.snapshot(preview);
    const { policy, who } = snapshot.access;
    const failed = 'A note or its permissions changed. Look at the text again.';
    let still: ReturnType<AgentPolicy['watch']>;
    try { still = policy.watch(who); } catch { throw new Error(failed); }
    const checked: Checked[] = [];
    const files: { grant: Grant; name: string; image: Image; drafts?: string; current: boolean }[] = [];
    const folders: Grant[] = [...snapshot.grants];
    let verified = 0;
    return {
      add: (grant: Grant, name: string, image: Image, print?: string, added = false, current = false, drafts?: string[]) => {
        const path = joinPath(grant.path, name);
        files.push({ grant, name, image, current, drafts: JSON.stringify(drafts) });
        if (print !== undefined) checked.push({ path, print, ...(added && { added: true as const }) });
      },
      folder: (grant: Grant) => { folders.push(grant); checked.push({ folder: grant.path }); },
      // Refresh the finder's raw-file record before sign-in. Never read note text via this
      // route for the model, or count this as the user having opened a left-out note.
      ready: policy.openForUser ? async () => {
        try {
          const seen = new Set<string>();
          for (const item of checked) if ('path' in item && !seen.has(item.path)) {
            const known = await policy.openForUser!(item.path);
            if (!known || known.print !== item.print) throw new Error(failed);
            seen.add(item.path);
          }
          verified = checked.length;
        } catch { throw new Error(failed); }
      } : undefined,
      changed: (gone: ReadonlySet<string> = new Set()) => {
        try {
          if (policy !== this.resolvePolicy() || (policy.openForUser && verified !== checked.length)) return failed;
          const items = expected(checked, gone);
          if (!items) return failed;
          for (const grant of folders) this.guard.verify(grant);
          for (const { grant, name, image, drafts, current } of files) {
            const path = joinPath(grant.path, name);
            if ((current ? this.host.busy(path) : JSON.stringify(this.host.drafts?.(path)) !== drafts) ||
              !same(image, this.guard.read(grant, name))) return failed;
          }
          // The connector's final disk and permission check must be last.
          return lastLook(still, items) === undefined ? undefined : failed;
        } catch { return failed; }
      },
    };
  }

  /** A user can have two previews open. Only one run gets each explicit addition. */
  takeAdditions(preview: Preview) {
    const snapshot = this.previews.get(preview);
    if (!snapshot || snapshot.access.policy !== this.resolvePolicy() || !snapshot.additions.every(r => this.reviews.has(r))) return false;
    for (const review of snapshot.additions) this.reviews.delete(review);
    return true;
  }

  /** Ask before anything is sent. The record of a run holds each changed note before and after. New text can still turn out too long for it. */
  hasRoom({ files }: Preview): boolean {
    return this.journal.fits(files.filter(f => f.edit).reduce((total, f) => total + 2 * Buffer.byteLength(JSON.stringify(f.text)) + 2048, 2048));
  }

  private place(grants: readonly Grant[], path: string) {
    const slash = path.lastIndexOf('/');
    check(slash > 0 || (slash < 0 && grants.some(g => g.scope === 'vault')), 'Choose a note in a granted folder.');
    return { grant: this.guard.within(grants, folderOf(path)), name: path.slice(slash + 1) };
  }

  private look(grant: Grant, name: string): Image {
    const image = this.guard.read(grant, name);
    check(image, 'This note is missing.');
    values(note(image.text, this.host.parseYaml), this.host.parseYaml);
    return image;
  }

  /** What to remember about the notes of a preview: which files they are and what was held back. Never sent. */
  sources(preview: Preview): { path: string; identity: string; hidden: number }[] {
    const snapshot = this.snapshot(preview);
    return [...snapshot.files.values()].map(f => ({ path: pathOf(f), identity: fileOf(f.image.stamp), hidden: f.verdict.hidden }));
  }

  /** Only a verified absence counts. A link, unreadable file or protected path is not a missing note. */
  absent(grants: readonly Grant[], path: string) {
    try {
      const { grant, name } = this.place(grants, path);
      return !this.guard.exists(grant, name);
    } catch { return false; }
  }

  /**
   * For the words on screen only. Whether this AI may be told what became of a note: it may still have the name of the note's folder,
   * and the connector holds nothing against the note but, perhaps, that it is missing. With `gone`, that has to be what it says, and be so on disk.
   */
  maySayWhatBecame(grants: readonly Grant[], path: string, by?: By, gone = false): boolean {
    try {
      const { policy, who } = this.access(grants, by), read = policy.mayRead(path, who);
      if (read.use === 'no' && read.why !== 'missing') return false;
      if (policy.mayName(folderOf(path), who).use !== 'yes') return false;
      return !gone || read.use === 'no' && this.absent(grants, path);
    } catch { return false; }
  }

  /** For the list on screen of a whole-vault agent: a note that is kept out does not show its name. Reads no note. */
  listable(grants: readonly Grant[], paths: readonly string[], by?: By) {
    return paths.filter(path => {
      try {
        const { grant, name } = this.place(grants, path);
        noteName(name);
        this.guard.verify(grant);
        return this.guard.exists(grant, name) && !this.refusal(grants, path, by);
      } catch { return false; }
    });
  }

  /** Why the connector keeps this path from the agent now, or an empty text. Reads nothing. */
  refusal(grants: readonly Grant[], path: string, by?: By): string {
    try { checkRead(this.access(grants, by), path); return ''; } catch (error) { return (error as Error).message; }
  }

  /**
   * How a note that was sent before stands now: read again by the rules of `preview`, with the connector asked about its present text.
   * Throws if it is gone or no longer a note the agent can have. It may be open in a tab. Gives out no text and allows nothing.
   */
  recall(grants: readonly Grant[], path: string, by?: By, watched?: Watched): { identity: string; print: string; prints: string[]; hidden: number; personal: boolean } | { refused: string } {
    const { grant, name } = this.place(grants, path), refused = this.refusal(grants, path, by);
    if (refused) return { refused };
    const image = this.look(grant, name);
    try {
      const access = this.access(grants, by), drafts = this.host.drafts?.(path);
      // Judge each open editor too. Judge the disk last: only its raw print can
      // match the finder. A draft is never sent here or passed off as a disk read.
      const others = drafts?.filter(text => plain(text) !== plain(image.text)).map(text => checkUse(access, path, text)) ?? [];
      const disk = checkUse(access, path, image.text);
      const personal = disk.use === 'left-out' || others.some(v => v.use === 'left-out');
      watched?.add(grant, name, image, disk.print, false, false, drafts);
      return { identity: fileOf(image.stamp), print: digest((others[0] ?? disk).text), prints: [...new Set([disk, ...others].map(v => digest(v.text)))],
        hidden: Math.max(disk.hidden, ...others.map(v => v.hidden)), personal };
    } catch (error) { return { refused: (error as Error).message }; }
  }

  refusalName(grants: readonly Grant[], path: string, by?: By, watched?: Watched): string {
    try {
      const grant = this.guard.within(grants, path);
      const reason = folderProblem(this.access(grants, by), path);
      if (!reason) watched?.folder(grant);
      return reason;
    } catch { return 'Crosscheck cannot check this folder.'; }
  }

  /** Raw hashes, for the local record of an agent's own changes: first of the file, then of each open editor that says something else. Either can be ahead of the other. Neither these nor the text are sent. */
  fingerprint(grants: readonly Grant[], path: string, watched?: Watched): { identity: string; prints: string[] } {
    const { grant, name } = this.place(grants, path), image = this.look(grant, name);
    const all = this.host.drafts?.(path), drafts = (all ?? []).filter(text => plain(text) !== plain(image.text)).map(digest);
    watched?.add(grant, name, image, undefined, false, false, all);
    return { identity: fileOf(image.stamp), prints: [...new Set([image.hash, ...drafts])] };
  }

  /** Only this projection, not the preview or local receipt, belongs in the model request. */
  packet(preview: Preview, control: Control, watched?: Watched) {
    const snapshot = this.snapshot(preview);
    const files = [...snapshot.files].map(([id, { grant, name, image, verdict, edit }]) => {
      check(permitted(control), stopped);
      const path = joinPath(grant.path, name);
      checkRead(snapshot.access, path);
      check(!this.host.busy(path), conflict);
      const actual = this.guard.read(grant, name);
      check(actual && unchanged(verdict, checkUse(snapshot.access, path, actual.text)) && same(image, actual), conflict);
      watched?.add(grant, name, actual, verdict.print, verdict.use === 'left-out', true);
      return { id, name: safePath(name), text: verdict.text, edit };
    });
    const folders = [...snapshot.folders].map(([id, grant]) => {
      check(permitted(control), stopped);
      this.guard.verify(grant);
      const problem = folderProblem(snapshot.access, grant.path);
      check(!problem, problem);
      watched?.folder(grant);
      // Folders found by way of the whole vault can share a last name. Then the whole path tells them apart.
      const last = (path: string) => path.split('/').at(-1)!;
      const twice = [...snapshot.folders.values()].filter(g => last(g.path) === last(grant.path)).length > 1;
      return { id, name: grant.path === TOP ? 'The top of the vault' : safePath(twice ? grant.path : last(grant.path)), create: true };
    });
    check(permitted(control), stopped);
    return { files, folders };
  }

  /** Validate every operation before making even one change. */
  private plan(snapshot: Snapshot, operations: Operation[]): Entry[] {
    const allowed = this.journal.properties();
    const touched = new Set<string>();
    const proposed = new Set<string>();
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
        if (!source.edit) return refuse(safePath(source.name), new Error('This note is only for reading.'));
        reserve(pathOf(source));
      }
      if (grant) {
        const name = op.name!;
        try { noteName(name); }
        catch (error) { return refuse(name, error); }
        const path = joinPath(grant.path, name);
        const previous = [...snapshot.files.values()].find(f => pathOf(f) === path);
        // A note with a hidden key is only for reading in a folder that is not.
        if (previous && !previous.edit) return refuse(safePath(name), new Error('The destination is read-only.'));
        reserve(path);
        if (previous) {
          entry.reasons.push('Overwrite a selected note.');
        } else if (this.guard.exists(grant, name)) {
          entry.state = 'conflict';
          entry.message = 'A destination already exists outside the selection. Select it explicitly to review an overwrite.';
        } else {
          try { this.guard.checkNew(grant, name); }
          catch (error) {
            if (error instanceof Error && 'code' in error) throw error;
            return refuse(name, error);
          }
          const key = joinPath(grant.path, visibleFold(name));
          check(!proposed.has(key), 'Two operations use the same note or an ambiguous spelling.');
          proposed.add(key);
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

  /** Throws unless the note choice and exclusions of now still allow this step. `made` are the new notes this action wrote. */
  private stillAllowed({ policy, who }: NoteAccess, s: Step, made: readonly Step[]) {
    check(policy === this.resolvePolicy(), withdrawn);
    let yes = false;
    try {
      const may = s.before ? policy.mayRead(pathOf(s), who) : policy.mayName(s.grant.path, who);
      yes = may.use === 'yes';
      // A folder that was empty until this action's own first note there has nothing the finder read yet.
      if (!yes && may.use === 'no' && may.why === 'unreadable' && !s.before && policy.mayFill) {
        const ours = made.filter(m => m.grant.path === s.grant.path).map(m => {
          const image = this.guard.read(m.grant, m.name);
          check(image && image.text === m.after?.text, withdrawn);
          return { path: pathOf(m), text: image.text };
        });
        yes = policy.mayFill(s.grant.path, ours, who);
      }
    } catch { /* what cannot be told is a no */ }
    check(yes, withdrawn);
  }

  private async change(s: Step, undo: boolean, control: Access, start: () => void, copy?: Step, mode?: number, localNotes?: string[], allowed?: () => void) {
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
      // Last: his note choice and exclusions as they are at this moment, not as they were when he pressed Run.
      allowed?.();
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

  private async execute(run: Receipt, control: Access, mode: 'apply' | 'approve' | 'undo', trashCreated = false, only?: ReadonlySet<Entry>, access?: NoteAccess) {
    check(!this.running, 'Another file operation is in progress.');
    const undo = mode === 'undo';
    checkAction(control, undo, run.id);
    this.running = true;
    try {
      this.journal.save(run, mode === 'apply');
      // Folders this very action has written to, which the finder may not have read again yet.
      const made: Step[] = [];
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
            // Every step of a change before its first one: a move must not copy from a note that is no longer allowed.
            if (access && !undo) this.stillAllowed(access, s, made);
          }
        } catch (error) {
          entry.state = 'conflict';
          entry.message = error instanceof Error && [openNote, edited, withdrawn].includes(error.message) ? error.message : undo ? undoConflict : conflict;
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
            const allowed = access && !undo ? () => this.stillAllowed(access, s, made) : undefined;
            await this.change(s, undo, control, () => { started = true; }, copy, mode, entry.localNotes, allowed);
            if (!s.before) made.push(s);
            s.state = undo ? 'undone' : 'done';
          } catch (error) {
            entry.state = permitted(control, undo) ? 'conflict' : 'stopped';
            entry.message = entry.state === 'stopped' ? stopped : undo ? undoConflict : conflict;
            if (error instanceof Error && [openNote, indexing, edited, withdrawn].includes(error.message)) entry.message = error.message;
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
    const snapshot = this.snapshot(preview);
    this.previews.delete(preview);
    check(permitted(control), stopped);
    const entries = this.plan(snapshot, parseChanges(rawChanges));
    const decisionIds = [...(control.decisionIds ?? [])];
    check(decisionIds.length <= 256 && decisionIds.every(id => /^d\d{1,20}$/.test(id)), 'Invalid decision reference.');
    return this.execute({ id: control.runId ?? randomUUID(), started: Date.now(), decisionIds, entries }, control, 'apply', false, undefined, snapshot.access);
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
  async approve(receipt: Receipt, control: Control, indexes: readonly number[], alwaysAllow: readonly string[] = [], grants?: readonly Grant[], by?: By) {
    const { run, chosen } = this.selection(receipt, indexes);
    const held = [...chosen];
    const access = this.access(grants ?? held.flatMap(e => e.steps.map(s => s.grant)), by);
    for (const entry of held) for (const step of entry.steps) {
      if (step.before) checkRead(access, pathOf(step));
      else {
        const problem = folderProblem(access, step.grant.path);
        check(!problem, problem);
      }
    }
    const offered = new Set(held.flatMap(e => e.allowProperties ?? []));
    check(Array.isArray(alwaysAllow), 'Choose only the properties offered for this review.');
    const names = [...new Set(alwaysAllow)];
    check(names.every(n => offered.has(n) && canRemember(n)), 'Choose only the properties offered for this review.');
    // The user may have opened a note to review it. Keep the whole selection retryable.
    for (const entry of held) for (const step of entry.steps) check(!this.host.busy(pathOf(step)), openNote);
    const result = await this.execute(run, control, 'approve', false, chosen, access);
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
