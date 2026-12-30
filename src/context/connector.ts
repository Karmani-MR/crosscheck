import { digest } from '../agent-files/guard';
import type { Connector, Kept, Packed, Refusal, Verdict, Who } from './contract';
import { Gate, judge, opening, type Bounds } from './gate';
import { LIMITS, asBlock, originOf, type Ask, type Finder, type Findings, type Found, type Shelf } from './index';
import { hideKeys, personalDetails } from './private';
import { isLockedOff, type AiInfo } from './locked';
import { WITH_NOTES, WITHOUT_NOTES, WITHOUT_NOTES_LOCKED } from './sentences';

/** What the user allowed on this computer. Asked again each time, so that a permission that is taken away counts at once. */
export interface Rules {
  /** Undefined until he has chosen. Throws if it cannot be told what is excluded, and then nothing may be used. */
  bounds(): Bounds | undefined;
  /** Where the text of this AI goes, and whether it is a program he added. Undefined if there is no such AI, and then it gets nothing. */
  about(ai: string): Pick<AiInfo, 'address' | 'program'> | undefined;
  /** Whether he allowed this AI to get notes. It cannot open one that is locked off. */
  allowed(ai: string): boolean;
  /** Notes he marked as always relevant, with the print of the text he saw. */
  always(): { path: string; print: string }[];
}

const nameOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');
const GAP = '[…]';

/** The only way for a chat, an agent or a call to get text of notes for an AI. A thin layer around the finder, which alone reads. */
export class NotesConnector implements Connector {
  private gate?: Gate;
  private bounds?: Bounds;
  private used?: string;
  private followed?: string;
  private sure = true;
  /** Texts he had on screen since Obsidian started, by path and print. A note with personal details needs that. */
  private seen = new Set<string>();

  constructor(private finder: Finder, private shelf: Pick<Shelf, 'notes' | 'folders'>, private rules: Rules, private parseYaml?: (text: string) => unknown) {}

  /** Has the finder follow what is allowed now. Call it after a change, so that it forgets at once what may no longer be used. */
  refresh() {
    this.look();
    if (this.followed === this.used) return;
    this.followed = this.used;
    this.finder.use(this.bounds);
  }

  /** What is allowed now. It leaves the finder alone, because an answer from mayRead or mayUse may start no reading. */
  private look() {
    let bounds: Bounds | undefined;
    this.sure = true;
    try { bounds = this.rules.bounds(); } catch { this.sure = false; }
    const now = JSON.stringify(bounds ?? null);
    if (now === this.used) return;
    this.used = now;
    this.bounds = bounds && structuredClone(bounds);
    this.gate = this.bounds && new Gate(this.bounds);
  }

  /** Why nothing at all may be used, whatever the note. */
  private closed(who?: Who): Refusal | undefined {
    this.look();
    if (!this.sure) return 'confirm';
    if (!this.gate?.chosen) return 'not-chosen';
    if (this.gate.unsure([...this.shelf.folders(), ...this.shelf.notes()]).length) return 'confirm';
    if (who && (this.locked(who) || !this.rules.allowed(who.ai))) return 'ai';
    return;
  }

  /** Whatever he allowed. Asked again each time, because the address of an added AI can change. */
  private locked({ ai, model }: Who) {
    let about: ReturnType<Rules['about']>;
    try { about = this.rules.about(ai); } catch { /* then nothing is known about it */ }
    return !about || isLockedOff(ai, { ...about, model });
  }

  private path(path: string, folders?: string[]): Refusal | undefined {
    const gate = this.gate!;
    if (gate.excluded(path)) return 'excluded';
    if (!/\.md$/i.test(path)) return 'unreadable';
    return gate.allows(path, folders) ? undefined : 'folder';
  }

  mayRead(path: string, who: Who): { use: 'yes' } | { use: 'no'; why: Refusal } {
    const why = this.closed(who) ?? this.path(path, only(who));
    return why ? { use: 'no', why } : { use: 'yes' };
  }

  mayUse(path: string, text: string, who: Who): Verdict {
    const may = this.mayRead(path, who);
    if (may.use === 'no') return may;
    const kind = text.includes('\0') ? 'unreadable' : judge(opening(text), this.parseYaml);
    if (kind === 'unreadable') return { use: 'no', why: 'unreadable' };
    if (kind === 'excluded' || (kind === 'chat' && !this.gate!.chats)) return { use: 'no', why: 'excluded' };
    const name = hideKeys(nameOf(path)), body = hideKeys(text), hidden = name.keys + body.keys;
    const rest = { print: digest(body.text), text: body.text };
    const details = personalDetails(`${name.text}\n${body.text}`);
    if (details.length) return { use: 'left-out', why: 'personal', details, ...rest, hidden };
    return hidden ? { use: 'keys-hidden', ...rest, hidden } : { use: 'yes', ...rest, hidden: 0 };
  }

  async find(who: Who, ask: Omit<Ask, 'agent'>): Promise<Findings & { refusal?: Refusal }> {
    const none = (refusal: Refusal): Findings & { refusal: Refusal } => ({
      state: refusal === 'not-chosen' ? 'off' : refusal === 'confirm' ? 'confirm' : 'ready', refusal,
      missing: refusal === 'confirm' && this.sure ? this.gate!.unsure([...this.shelf.folders(), ...this.shelf.notes()]) : [],
      building: false, broad: false, notes: [], refused: [],
    });
    const before = this.closed(who);
    if (before) return none(before);
    this.refresh();
    const folders = only(who), found = await this.finder.find({ ...ask, ...(folders ? { agent: { folders } } : {}) });
    // It can be taken away while the notes are read.
    const after = this.closed(who);
    if (!after && this.used !== this.followed) return this.find(who, ask);
    return after ? none(after) : { ...found, notes: found.notes.filter(note => !this.path(note.path, folders)) };
  }

  async open(who: Who, path: string) { return this.mayRead(path, who).use === 'yes' ? this.show(path, only(who), who) : undefined; }

  /** The same for the settings, where he marks a note and no AI is about to get it. Everything but the permission of an AI counts. */
  async openToMark(path: string) { return this.closed() || this.path(path) ? undefined : this.show(path); }

  private async show(path: string, folders?: string[], who?: Who) {
    this.refresh();
    const note = await this.finder.open(path, folders);
    if (!note || this.closed(who) || this.path(path, folders)) return;
    this.seen.add(`${path}\n${note.print}`);
    return note;
  }

  async pack(who: Who, kept: Kept[], room: number = LIMITS.all): Promise<Packed> {
    // Also for an AI without permission: it only learns that it got none, never that some were left out.
    if (!kept.length) return { ok: true, lead: this.locked(who) ? WITHOUT_NOTES_LOCKED : WITHOUT_NOTES, block: '', notes: [] };
    const changed: { path: string; why: Refusal | 'changed' }[] = [], notes: Pick<Found, 'name' | 'origin' | 'text' | 'shortened' | 'state'>[] = [];
    const paths = new Set<string>(), known = new Set([...this.seen, ...this.rules.always().map(({ path, print }) => `${path}\n${print}`)]);
    const most = Math.max(0, Math.min(room, LIMITS.all));
    this.look();
    const { used } = this;
    let size = 0;
    for (const { path, print, text } of kept) {
      const may = this.mayRead(path, who);
      if (may.use === 'no') { changed.push({ path, why: may.why }); continue; }
      this.refresh();
      const note = await this.finder.open(path, only(who));
      if (!note) { changed.push({ path, why: 'unreadable' }); continue; }
      size += text.length;
      const right = note.print === print && partOf(note.text, text) && (!note.personal.length || known.has(`${path}\n${print}`));
      if (!right || paths.has(path) || paths.size >= LIMITS.notes || size > most) { changed.push({ path, why: 'changed' }); continue; }
      paths.add(path);
      notes.push({ name: note.name, origin: originOf(note.text), text, shortened: text !== note.text, state: 'included' });
    }
    // Reading takes time. An early note can have changed while a later one was read.
    for (const { path, print } of kept) {
      if (changed.some(it => it.path === path)) continue;
      this.refresh();
      if ((await this.finder.open(path, only(who)))?.print !== print) changed.push({ path, why: 'changed' });
    }
    // The last word on what may be used is the newest, and nothing is waited for after it.
    for (const { path } of kept) {
      const may = this.mayRead(path, who);
      if (may.use === 'no' && !changed.some(it => it.path === path)) changed.push({ path, why: may.why });
    }
    // Also a choice that names no path, such as the one about other chats.
    if (!changed.length && this.used !== used) changed.push(...kept.map(({ path }) => ({ path, why: 'changed' as const })));
    if (changed.length) return { ok: false, changed };
    return { ok: true, lead: WITH_NOTES, block: asBlock(notes), notes: kept.map(({ path, print }) => ({ path, print })) };
  }
}

/** An agent that brings no folders gets nothing, instead of everything. */
const only = ({ kind, folders }: Who) => kind === 'agent' ? folders ?? [] : folders;

/** Whether every line of it is in the note as it is now, so that nothing else can go out under its name. */
function partOf(whole: string, part: string) {
  return part === whole || (!!part.trim() && part.split('\n').every(line => !line.trim() || line === GAP || whole.includes(line)));
}
