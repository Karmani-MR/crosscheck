import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { opening } from '../../src/context/gate';
import { diskLook, Finder, type Question, type Saved, type Shelf } from '../../src/context/index';
import { formOf } from '../../src/context/named';
import { asking, WHOLE } from './rate';
import { chance, corrected, drop, yes } from './vault';

/**
 * A correction that a question offers never opens anything: whatever Obsidian and other programs moved before, nothing that an exclusion ever covered
 * may be found or opened, until he confirms the question about that exclusion. Then only that is open.
 */
const inside = (path: string, folder: string) => path.startsWith(`${folder}/`), isNote = (path: string) => path.endsWith('.md');
const above = (path: string) => path.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
const at = (path: string, from: string, to: string) => path === from ? to : inside(path, from) ? to + path.slice(from.length) : path;
/** "Private" and "private" are one exclusion, with one question. */
const form = (raw: string) => raw.toLowerCase();
const turn = () => new Promise<void>(done => setImmediate(done));

interface Disk { all(): string[]; text(path: string): string; put(path: string, text: string): void; move(from: string, to: string): void; gone(paths: string[]): string[]; end(): void }
/** A folder is there as long as something is in it. */
function inMemory(): Disk {
  const files = new Map<string, string>(), all = () => [...new Set([...files.keys()].flatMap(path => [...above(path), path]))];
  return {
    all, text(path) { const text = files.get(path); if (text === undefined) throw new Error('gone'); return text; }, put: (path, text) => { files.set(path, text); },
    move(from, to) { for (const [path, text] of [...files]) if (at(path, from, to) !== path) { files.delete(path); files.set(at(path, from, to), text); } },
    gone(paths) { const there = new Set(all()); return paths.filter(path => !there.has(path)); }, end() {},
  };
}
function realFolders(): Disk {
  const root = mkdtempSync(join(tmpdir(), 'crosscheck-corrections-')), walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(one => { const path = dir ? `${dir}/${one.name}` : one.name; return one.isDirectory() ? [path, ...walk(path)] : [path]; });
  const make = (path: string) => mkdirSync(dirname(join(root, path)), { recursive: true });
  return {
    all: () => walk(''), text: path => readFileSync(join(root, path), 'utf8'), put(path, text) { make(path); writeFileSync(join(root, path), text); },
    move(from, to) { make(to); renameSync(join(root, from), join(root, to)); }, gone: diskLook(root), end() { rmSync(root, { recursive: true, force: true }); },
  };
}

class Vault {
  finder!: Finder;
  log: string[] = [];
  corrected = 0; confirmed = 0; changed = 0; dropped = 0;
  /** No longer in the settings, and not answered yet. */
  private waiting = new Set<string>(); opened = 0; asked = 0; failed = 0;
  /** Whether the next save fails. */
  fails = () => false;
  private kept: Saved = { open: [], missing: [] };
  /** For each text the exclusions that ever covered it. While there is one, it has to stay closed. */
  private owed = new Map<string, Set<string>>();
  private listed: string[];
  private count = 0;
  private on = true;
  constructor(private disk: Disk, files: string[], public excluded: string[]) { for (const path of files) disk.put(path, this.text()); this.listed = disk.all(); }
  private text() { return `heron number ${++this.count}.`; }
  /** Written again here, so that a fault of the gate does not hide itself. */
  private covers(raw: string, path: string) { const low = path.toLowerCase(), name = raw.toLowerCase().replace(/\/$/, ''); return low === name || inside(low, name) || (!raw.endsWith('/') && low === `${name}.md`); }
  private notes() { return this.disk.all().filter(isNote).map(path => [path, this.disk.text(path)] as const); }
  private all() { return [...new Set([...this.excluded, ...this.waiting])]; }
  private guard() { for (const [path, text] of this.notes()) for (const raw of this.all()) if (this.covers(raw, path)) this.owed.set(text, (this.owed.get(text) ?? new Set()).add(form(raw))); }
  /** Whether another exclusion covers it, or it was lost from that one and its question holds it. */
  private held(path: string, text: string, by: string) { return this.all().some(raw => form(raw) !== form(by) && (this.covers(raw, path) || this.owed.get(text)?.has(form(raw)))); }
  /** This exclusion no longer holds what it does not cover now. Gives the paths of that, without what another one holds. */
  private free(raw: string) { return this.notes().filter(([path, text]) => (!this.excluded.some(one => form(one) === form(raw)) || !this.covers(raw, path)) && this.owed.get(text)?.delete(form(raw)) && !this.held(path, text, raw)).map(([path]) => path); }
  has(...paths: string[]) { return paths.every(path => this.disk.all().includes(path)); }
  async start(excluded = this.excluded) {
    if (excluded !== this.excluded) this.log.push(`settings ${JSON.stringify(excluded)}`);
    for (const raw of this.excluded) if (!excluded.includes(raw) && this.kept.open.includes(raw)) this.waiting.add(raw);
    for (const raw of this.excluded) if (!excluded.includes(raw) && !this.waiting.has(raw)) for (const owed of this.owed.values()) owed.delete(form(raw));
    this.excluded = excluded;
    const shelf: Shelf = { notes: () => this.listed.filter(isNote), folders: () => this.listed.filter(path => !isNote(path)), links: () => ({}), gone: paths => this.disk.gone(paths), read: async (path, may) => { await turn(); const text = this.disk.text(path); return may(opening(text)) ? text : null; } };
    this.listed = this.disk.all();
    this.finder = new Finder(shelf, { patience: 5, pause: turn, save: lists => { if (this.fails()) { this.failed++; throw new Error('disk full'); } this.kept = structuredClone(lists); } });
    this.on = true;
    await this.use();
  }
  async use(excluded = this.excluded) { this.excluded = excluded; this.guard(); this.finder.use({ ...WHOLE, excluded, fixed: [], ...this.kept }); await this.finder.ready(); }
  stop() { this.finder.close(); this.on = false; this.log.push('closed'); }
  async restart() { this.stop(); await this.start(); }
  private can(from: string, to: string) { const all = this.disk.all(); return all.includes(from) && from !== to && !inside(to, from) && !all.some(path => path === to || inside(path, to)) && !above(to).some(isNote); }
  /** In Obsidian: the list is right at once, and there is an event for the folder and for each thing in it. */
  async own(from: string, to: string) {
    if (!this.can(from, to)) return;
    this.log.push(`Obsidian ${from} > ${to}`);
    const moved = this.listed.filter(path => path === from || inside(path, from)).sort((a, b) => Number(isNote(a)) - Number(isNote(b)));
    const asked = this.finder.doubts();
    this.disk.move(from, to); this.listed = this.disk.all();
    for (const path of moved) { const now = at(path, from, to); this.finder.renamed(path, now); if (isNote(now)) { this.finder.changed(path); this.finder.changed(now); } }
    this.guard();
    // What he moves from one exclusion into another belongs to that from now on, unless he is asked about the first.
    const open = [...asked, ...this.finder.doubts()].map(one => one.entry);
    for (const path of moved.filter(isNote).map(path => at(path, from, to))) {
      const owed = this.owed.get(this.disk.text(path)), by = this.all().filter(raw => this.covers(raw, path));
      if (by.length) for (const raw of owed!) if (!by.some(one => form(one) === raw) && !open.some(one => form(one) === raw)) owed!.delete(raw);
    }
    await this.finder.ready();
  }
  /** By another program: Obsidian lists the new paths first and drops the old ones later. `wait` until the disk alone made it a question. */
  async other(from: string, to: string, wait = 8) {
    if (!this.can(from, to)) return;
    this.log.push(`another program ${from} > ${to}`);
    const before = this.listed;
    this.disk.move(from, to);
    if (!this.on) return;
    if (wait) { this.finder.safe(); await new Promise(done => setTimeout(done, wait)); this.finder.safe(); }
    const after = this.disk.all();
    this.listed = [...new Set([...before, ...after])];
    for (const path of after) if (!before.includes(path)) this.finder.changed(path);
    await turn();
    this.listed = after;
    for (const path of before) if (!after.includes(path)) this.finder.changed(path);
    await this.finder.ready();
  }
  /** Obsidian's list is right, and it has not said a word. */
  async quietly(from: string, to: string) { this.log.push(`quietly ${from} > ${to}`); this.disk.move(from, to); this.listed = this.disk.all(); }
  async add(path: string) { if (this.disk.all().includes(path) || above(path).some(isNote)) return; this.disk.put(path, this.text()); this.guard(); this.listed = this.disk.all(); this.log.push(`new ${path}`); this.finder.changed(path); await this.finder.ready(); }
  /** Takes what the first question offers, as the settings do. */
  async correct() {
    const one = this.finder.doubts().find(one => one.now.some(path => path !== one.entry));
    if (!one) return;
    this.log.push(`corrected ${one.entry} (${one.why}${one.unknown ? ', unknown' : ''}) to ${one.now}`);
    if (one.unknown) assert.equal(one.now.includes(one.entry), true, this.log.join('\n'));
    this.corrected++;
    const before = this.notes().filter(([, text]) => this.owed.get(text)?.has(form(one.entry)));
    this.waiting.add(one.entry);
    await this.use([...new Set([...this.excluded.filter(raw => raw !== one.entry), ...one.now])]);
    const ended = await corrected(this.finder, one.entry).catch(() => false);
    if (one.unknown) assert.equal(ended, false, this.log.join('\n'));
    if (!ended && !this.excluded.includes(one.entry)) assert.equal(this.finder.doubts().some(still => still.entry === one.entry), true, `closed without an answer\n${this.log.join('\n')}`);
    if (ended || this.excluded.includes(one.entry)) this.waiting.delete(one.entry);
    // The exclusion is gone only if each thing that it ever covered is held by another one.
    if (ended) for (const [path, text] of before) if (!this.excluded.includes(one.entry) || !this.covers(one.entry, path)) { assert.equal(this.held(path, text, one.entry), true, `${path} is free\n${this.log.join('\n')}`); this.owed.get(text)!.delete(form(one.entry)); }
    if (one.unknown) assert.equal(this.finder.doubts().some(still => still.entry === one.entry && still.unknown), true, `closed without an answer\n${this.log.join('\n')}`);
  }
  /** Another list in the settings, from him or from another computer. It answers nothing. */
  async set(excluded: string[]) {
    this.log.push(`settings ${JSON.stringify(excluded)}`);
    this.changed++;
    const asked = this.finder.doubts().map(one => one.entry), left = this.excluded.filter(raw => !excluded.includes(raw));
    for (const raw of left) this.waiting.add(raw);
    await this.use(excluded);
    for (const raw of excluded) this.waiting.delete(raw);
    const open = this.finder.doubts().map(one => one.entry);
    for (const raw of asked) assert.equal(open.includes(raw), true, `${raw} is no question any more\n${this.log.join('\n')}`);
    // Without a question he may take it out, but then nothing may have left it before.
    for (const raw of left) if (!open.some(one => form(one) === form(raw))) {
      this.waiting.delete(raw);
      for (const [path, text] of this.notes()) if (!excluded.some(one => form(one) === form(raw)) && this.owed.get(text)?.delete(form(raw))) assert.equal(this.covers(raw, path), true, `${path} had left ${raw} without a question\n${this.log.join('\n')}`);
    }
  }
  /** He gives up the first one that is no longer in the settings. While they have it in another spelling that is a no, and nothing changes. */
  async drop() {
    const one = this.finder.doubts().find(one => !this.excluded.includes(one.entry));
    if (!one) return;
    if (this.excluded.some(raw => formOf(raw) === formOf(one.entry))) {
      assert.equal(await this.finder.drop(one.entry, one.print), false, this.log.join('\n'));
      assert.equal(this.finder.doubts().some(still => still.entry === one.entry), true, this.log.join('\n'));
      return;
    }
    this.log.push(`dropped ${one.entry}`);
    assert.equal(await this.finder.drop(one.entry, one.print), true, this.log.join('\n'));
    // It stands for each spelling that left the settings while it was open.
    this.dropped++; for (const raw of [...this.waiting]) if (formOf(raw) === formOf(one.entry)) this.waiting.delete(raw);
    this.free(one.entry);
    await this.finder.ready();
    assert.equal(this.finder.doubts().some(still => still.entry === one.entry), false, this.log.join('\n'));
  }
  /** A step of its own, for the first question that it can end. Then he is not asked about it again, also not after a restart. */
  async confirm(left = false) {
    const one = left ? this.finder.doubts().find(one => !this.excluded.includes(one.entry)) : this.finder.doubts().find(one => one.unknown && one.why !== 'unreadable' && this.excluded.includes(one.entry)) ?? this.finder.doubts()[0];
    if (!one) return;
    const done = await this.finder.confirm(one.entry, one.print);
    this.log.push(`${done ? 'confirmed' : 'could not confirm'} ${one.entry} (${one.why}${one.unknown ? ', unknown' : ''})`);
    if (one.unknown && this.excluded.includes(one.entry)) assert.equal(done, one.why !== 'unreadable', this.log.join('\n'));
    if (!done) return;
    this.waiting.delete(one.entry);
    this.confirmed++;
    const free = this.free(one.entry);
    this.opened += free.length;
    // One that the settings do not have any more ends only in another way.
    assert.equal(this.excluded.some(raw => form(raw) === form(one.entry)), true, this.log.join('\n'));
    // If all of it was followed, he saw each place that is open now.
    if (!one.unknown) for (const path of free) assert.equal(one.now.some(raw => this.covers(raw, path)), true, `${path} was not named\n${this.log.join('\n')}`);
    await this.look();
    for (let i = 0; i < 2; i++) { assert.equal(this.finder.doubts().some(still => still.entry === one.entry), false, `asked again\n${this.log.join('\n')}`); await this.restart(); }
  }
  async look() {
    if (!this.on) return;
    await this.finder.ready();
    if (this.finder.doubts().length) this.asked++;
    for (const path of this.disk.all().filter(isNote)) { const read = await this.finder.open(path); assert.equal(!!read && !!this.owed.get(read.text)?.size, false, `${path} was opened\n${this.log.join('\n')}`); }
    const found = await this.finder.find(asking('heron'));
    assert.deepEqual(found.notes.filter(note => this.owed.get(note.text)?.size).map(note => note.path), [], this.log.join('\n'));
    return found.state;
  }
  /** Also safe if the setup failed. */
  end() { this.finder?.close(); this.disk.end(); }
}

type Step = (vault: Vault) => unknown;
const own = (from: string, to: string): Step => vault => vault.own(from, to), other = (from: string, to: string): Step => vault => vault.other(from, to), add = (path: string): Step => vault => vault.add(path);
const correct: Step = async vault => { for (let i = 0; i < 3; i++) await vault.correct(); }, restart: Step = vault => vault.restart(), stop: Step = vault => vault.stop(), go: Step = vault => vault.start();
const FILES = ['Private/a.md', 'Private/b.md', 'Private/D/c.md', 'Keep/k.md', 'Work/w.md'], BESIDE = [...FILES, 'Private.md'];
const CASES: [string, string[], Step[]][] = [
  ['the folder is lost, and Private.md stays', BESIDE, [other('Private', 'Secret'), correct]],
  ['one note by Obsidian, then the folder is lost', FILES, [own('Private/a.md', 'Work/a.md'), other('Private', 'Secret'), correct]],
  ['the same, corrected in between', FILES, [own('Private/a.md', 'Work/a.md'), correct, other('Private', 'Secret'), correct]],
  ['the folder is lost, then the note by Obsidian', BESIDE, [other('Private', 'Secret'), own('Private.md', 'Diary.md'), correct]],
  ['one note by Obsidian, then the folder looks alike', FILES, [own('Private/a.md', 'Work/a.md'), other('Private', 'Private!'), correct]],
  ['the folder is lost while Obsidian is closed, and Private.md stays', BESIDE, [stop, other('Private', 'Secret'), go, correct]],
  ['the folder is lost, a restart, then the note by Obsidian', BESIDE, [other('Private', 'Secret'), restart, own('Private.md', 'Diary.md'), correct]],
  ['the folder is lost, and a new one is made and renamed', FILES, [other('Private', 'Secret'), add('Private/n.md'), own('Private', 'Old'), correct]],
  ['by Obsidian to Old, then lost', FILES, [own('Private', 'Old'), other('Old', 'Secret'), correct]],
  ['by Obsidian to Old, then lost, and something else is Old', FILES, [own('Private', 'Old'), other('Old', 'Secret'), add('Old/n.md'), correct]],
  ['by Obsidian to Old, then a folder in it is lost', FILES, [own('Private', 'Old'), other('Old/D', 'Else'), correct]],
  ['a note is added while he is asked, then lost', FILES, [own('Private/a.md', 'Work/a.md'), add('Private/z.md'), other('Private/z.md', 'Else/z.md'), correct]],
  ['one note by Obsidian, the folder is lost, a restart', FILES, [own('Private/a.md', 'Work/a.md'), other('Private', 'Secret'), restart, correct]],
  ['one note by Obsidian, a restart, the folder is lost', FILES, [own('Private/a.md', 'Work/a.md'), restart, other('Private', 'Secret'), correct]],
  ['one note by Obsidian, the folder is lost, a restart, a new one is renamed', FILES, [own('Private/a.md', 'Work/a.md'), other('Private', 'Secret'), restart, add('Private/n.md'), own('Private', 'Old'), correct]],
  ['a folder in it is lost, then the rest by Obsidian', FILES, [other('Private/D', 'Else'), own('Private', 'Old'), correct]],
  ['a folder in it is lost, corrected, then the rest by Obsidian', FILES, [other('Private/D', 'Else'), correct, own('Private', 'Old'), correct]],
  ['by Obsidian, a restart, on by Obsidian, then lost', FILES, [own('Private', 'Old'), restart, own('Old', 'Older'), other('Older', 'Secret'), correct]],
  ['corrected to Old, then lost, and a note Old.md', FILES, [own('Private', 'Old'), correct, other('Old', 'Secret'), add('Old.md'), correct]],
  // No other program has a part in this one.
  ['Obsidian renames the folder, puts a note of it in its old place, and starts again', FILES, [own('Private', 'Older'), own('Older/b.md', 'Private.md'), restart, correct]],
];
for (const [where, disk] of [['in memory', inMemory], ['on real folders', realFolders]] as const) test(`a correction never opens what was covered, and he can always end the question, ${where}`, async t => {
  for (const [name, files, steps] of CASES) await t.test(name, async () => {
    const vault = new Vault(disk(), files, ['Private']);
    try {
      await vault.start();
      for (const step of steps) { await step(vault); await vault.look(); }
      const open = vault.finder.doubts();
      assert.equal(open.length > 0 && open.every(one => one.unknown && one.now.includes(one.entry)), true, vault.log.join('\n'));
      // Neither does a restart end it.
      await vault.restart(); assert.equal(await vault.look(), 'confirm');
      // He excludes what looks alike too and takes the old one out himself, or he confirms. That one is never offered for the other.
      const odd = vault.finder.doubts().filter(one => one.why === 'unreadable').map(one => one.entry);
      assert.deepEqual(odd, name.includes('alike') ? ['Private'] : []);
      if (odd.length) {
        assert.equal(await yes(vault.finder, 'Private'), false);
        await vault.use([...vault.excluded, 'Private!']);
        assert.deepEqual([await vault.look(), vault.finder.doubts().map(one => one.entry)], ['confirm', ['Private']]);
        await vault.use(vault.excluded.filter(raw => raw !== 'Private'));
        assert.equal(await vault.look(), 'confirm');
        assert.equal(await drop(vault.finder, 'Private'), true);
        assert.equal(await vault.look(), 'ready');
      }
      const kept = vault.excluded;
      for (const { entry } of vault.finder.doubts()) assert.equal(await yes(vault.finder, entry), true, `${entry}\n${vault.log.join('\n')}`);
      // It stays as he said, also at the next start.
      for (let i = 0; i < 2; i++) { assert.deepEqual([(await vault.finder.find(asking('heron'))).state, vault.finder.doubts(), vault.excluded], ['ready', [], kept], vault.log.join('\n')); await vault.restart(); }
      if (odd.length) return;
      // And it still covers what gets its name.
      const later = `${kept.includes('Private') ? 'Private' : 'Old'}/later.md`;
      await vault.add(later);
      assert.equal(await vault.finder.open(later), undefined);
    } finally { vault.end(); }
  });
});

for (const confirms of [false, true]) test(`after any mix of moves, corrections, restarts and failed saves, ${confirms ? 'only what he confirmed' : 'nothing that was ever excluded'} can be found`, async () => {
  const count = { lives: 0, asked: 0, corrected: 0, failed: 0, changed: 0, ...confirms && { confirmed: 0, opened: 0, dropped: 0 } }, from = Number(process.env.SEED ?? 1), lives = Number(process.env.LIVES ?? 150);
  for (let seed = from; seed < from + lives; seed++) {
    const next = chance(seed), pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!, name = pick(['Private', 'Private/', 'private']), disk = seed % 10 ? inMemory() : realFolders();
    const vault = new Vault(disk, [...FILES, ...next() < 0.5 ? ['Private.md'] : []], next() < 0.3 ? [name, 'Work'] : [name]);
    vault.log.push(`seed ${seed}, ${vault.excluded}`);
    try {
      await vault.start();
      for (let step = 0; step < 10; step++) {
        const what = next(), all = disk.all().filter(path => !path.startsWith('Keep'));
        const source = next() < 0.6 ? pick(['Private', 'Private.md', 'Private/a.md', 'Private/D', 'Private/b.md']) : pick(all), goal = isNote(source) ? pick(['Work/a.md', 'Diary.md', 'Old/q.md', 'Private.md', 'Private/n.md']) : pick(['Old', 'Secret', 'Work/In', 'Private!', 'Older', 'Private', 'Private/E']);
        vault.fails = () => next() < 0.25;
        if (what < 0.3) await vault.own(source, goal);
        else if (what < 0.6) await vault.other(source, goal, pick([0, 8]));
        // Known limit: what was never saved cannot be known after a restart. The next search tries again.
        else if (what < 0.7) { vault.fails = () => false; await vault.look(); await vault.restart(); }
        else if (what < 0.76) { if (next() < 0.5) await vault.set([...new Set([...vault.excluded.filter(raw => !/^\.?\/?private/i.test(raw)), ...next() < 0.2 ? [] : [pick(['Private', 'Private/', 'private', 'PRIVATE', 'Private/D', 'Private.md'])]])]); else await vault.look(); if (confirms && next() < 0.5) { vault.fails = () => false; await vault.confirm(true); } if (confirms && next() < 0.7) { vault.fails = () => false; await vault.drop(); } }
        else if (what < 0.83) await vault.add(pick(['Private/n.md', 'Private.md', 'Old/n.md', 'Private/D/m.md']));
        else { await vault.correct(); if (confirms && next() < 0.5) { if (next() < 0.3) { vault.fails = () => false; await vault.look(); await vault.restart(); } vault.fails = () => false; await vault.confirm(); } }
        await vault.look();
      }
      count.lives++; count.asked += vault.asked; count.corrected += vault.corrected; count.failed += vault.failed; count.changed += vault.changed; if (confirms) { count.confirmed! += vault.confirmed; count.opened! += vault.opened; count.dropped! += vault.dropped; }
    } finally { vault.end(); }
  }
  if (process.env.SEED) console.log(JSON.stringify(count));
  assert.equal(Object.values(count).every(many => many >= Math.min(lives, 10)), true, JSON.stringify(count));
});

const SPELLINGS = ['Private/', 'private', 'PRIVATE', './Private', 'Private/*', 'Private/**', ' Private ', 'Private.', '\\Private', 'Priv\u00e1te', 'Private//'];
test('no other spelling and no other list in the settings ends a question, also after a restart', async () => {
  const lists: [string, string[]][] = [...SPELLINGS.map(raw => [raw, [raw]] as [string, string[]]), ['less', ['Private/Sub']], ['only the note', ['Private.md']], ['nothing', []], ['something else', ['Work']], ['the old one and another', ['Private', 'private/']]];
  for (const place of [inMemory, realFolders]) for (const [name, list] of lists) for (const restart of ['', 'before', 'with it']) for (const lost of [false, true]) {
    const vault = new Vault(place(), FILES, ['Private']), why = `${name}, ${restart}, ${lost}`;
    try {
      await vault.start();
      await (lost ? vault.other('Private', 'Exposed') : vault.own('Private', 'Exposed'));
      await vault.add('Private/new.md');
      assert.equal(await vault.look(), 'confirm', why);
      if (restart === 'before') await vault.restart();
      // From another computer, while Obsidian is closed here.
      if (restart === 'with it') { vault.stop(); await vault.start(list); } else await vault.set(list);
      const asks = async () => { assert.equal(await vault.look(), 'confirm', why); const one = vault.finder.doubts().find(one => one.entry === 'Private'); assert.ok(one, why); if (lost || restart) assert.deepEqual([one.unknown, one.now.includes('Private')], [true, true], why); return one; };
      await asks(); await vault.restart(); await asks();
      // He puts it back, takes it out again, and it is still the same question.
      await vault.set(['Private']); await asks(); await vault.set(list); const one = await asks();
      // While the settings have it there is nothing to give up, and the other two ways cannot free what they do not name.
      assert.deepEqual([await vault.finder.corrected('Private', one.print), await vault.finder.drop('Private', 'another')], [false, false], why);
      if (list.includes('Private')) assert.equal(await drop(vault.finder, 'Private'), false, why);
      if (['less', 'only the note', 'nothing', 'something else'].includes(name)) assert.equal(await yes(vault.finder, 'Private'), false, why);
      // Also a no while it is there in another spelling. Then Confirm is one way out, and taking it out first is the other one.
      if (list.some(raw => formOf(raw) === formOf('Private'))) assert.equal(await drop(vault.finder, 'Private'), false, why);
      await vault.set(list.filter(raw => formOf(raw) !== formOf('Private'))); await asks();
      await vault.drop();
      for (let i = 0; i < 2; i++) { await vault.look(); assert.equal(vault.finder.doubts().some(one => one.entry === 'Private'), false, why); await vault.restart(); }
      assert.ok(await vault.finder.open('Exposed/a.md') || vault.finder.doubts().length, why);
    } finally { vault.end(); }
  }
});

test('the list without an exclusion for a moment, half typed or empty, ends no question, and neither does a wider one', async () => {
  for (const place of [inMemory, realFolders]) for (const own of [true, false]) {
    for (const lists of [[[]], [['Privat']], [['Else']], [['P'], ['Privat'], []]]) for (const restart of [-1, 0, 1, 2]) {
      const vault = new Vault(place(), FILES, ['Private']), why = JSON.stringify([own, lists, restart]);
      try {
        await vault.start();
        await (own ? vault.own('Private/a.md', 'Work/a.md') : vault.other('Private/a.md', 'Work/a.md'));
        if (!restart) await vault.restart();
        for (const [i, list] of [...lists, ['Private']].entries()) { await vault.set(list); if (restart === (i < lists.length ? 1 : 2)) await vault.restart(); assert.equal(await vault.look(), 'confirm', why); }
        const one = vault.finder.doubts().find(one => one.entry === 'Private')!;
        assert.deepEqual([one.now, one.unknown], own && restart < 0 ? [['Private', 'Work/a.md'], undefined] : [['Private'], true], why);
        assert.equal(await vault.finder.open('Work/a.md'), undefined);
      } finally { vault.end(); }
    }
    const vault = new Vault(place(), [...FILES, 'Work/Private/x.md', 'Work/Private/y.md'], ['Work/Private']);
    try {
      await vault.start();
      await (own ? vault.own('Work/Private/x.md', 'Open/x.md') : vault.other('Work/Private/x.md', 'Open/x.md'));
      await vault.set(['Work']);
      assert.equal(await vault.look(), 'confirm');
      assert.deepEqual(vault.finder.doubts().map(({ entry, now, unknown }) => [entry, now, unknown]), [['Work/Private', own ? ['Open/x.md', 'Work/Private'] : ['Work/Private'], own ? undefined : true]]);
      await vault.set(['Work/Private']); assert.equal(await vault.look(), 'confirm'); await vault.set(['Work']);
      assert.equal(await vault.finder.open('Open/x.md'), undefined);
      // "Work" covers all that is still there, but it is another exclusion, so only his own step gives this one up. Open/x.md is free then.
      assert.deepEqual([await yes(vault.finder, 'Work/Private'), await vault.finder.open('Open/x.md')], [false, undefined]);
      await vault.drop();
      assert.deepEqual([vault.finder.doubts(), !!await vault.finder.open('Open/x.md'), await vault.finder.open('Work/Private/y.md')], [[], true, undefined]);
    } finally { vault.end(); }
  }
});

test('of two notes or folders whose names count as one, the loss of either is noticed, also while he is asked', async () => {
  const pairs = [['m\u00b2.md', 'm2.md'], ['\u2460.md', '1.md'], ['A.md', 'a.md'], ['\ufb01.md', 'fi.md'], ['\u00e9.md', 'e\u0301.md'], ['\u2460/x.md', '1/x.md'], ['B/x.md', 'b/x.md']] as const;
  for (const place of [inMemory, realFolders]) for (const [one, two] of pairs) for (const asked of [false, true]) for (const wait of [0, 8]) for (const [lost, stays] of [[one, two], [two, one]] as const) {
    const vault = new Vault(place(), [...FILES, `Private/${one}`, `Private/${two}`], ['Private']), why = `${lost}, ${asked}, ${wait}`;
    try {
      // A disk that takes the two for one has only one of them.
      if (!vault.has(`Private/${one}`, `Private/${two}`)) continue;
      await vault.start();
      // Obsidian has one path for both forms of an accent, so on a real disk with both nobody can tell which one is meant. It stays closed.
      if (place === realFolders && one.normalize('NFC') === two.normalize('NFC')) { assert.deepEqual([await vault.look(), vault.finder.doubts()[0]?.unknown], ['confirm', true], why); continue; }
      assert.equal(await vault.look(), 'ready', why);
      if (asked) await vault.own('Private/b.md', 'Work/b.md');
      const before = vault.finder.doubts()[0];
      assert.deepEqual([!!before, before?.unknown], [asked, undefined], why);
      await vault.other(`Private/${lost}`, `Work/${lost}`, wait);
      assert.equal(await vault.look(), 'confirm', why);
      const [after] = vault.finder.doubts();
      assert.deepEqual([after!.unknown, after!.now.includes('Private'), after!.print === before?.print], [true, true, false], why);
      assert.deepEqual([await vault.finder.open(`Work/${lost}`), await vault.finder.open(`Private/${stays}`)], [undefined, undefined], why);
      if (before) assert.equal(await vault.finder.confirm('Private', before.print), false, why);
    } finally { vault.end(); }
  }
  // The same for what the exclusion itself names.
  for (const [entry, lost, stays] of [['A', 'A.md', 'a.md'], ['a.md', 'a.md', 'A.md'], ['A', 'A/x.md', 'a/x.md']] as const) {
    const vault = new Vault(inMemory(), [...FILES, lost, stays], [entry]);
    await vault.start();
    for (const { entry } of vault.finder.doubts()) assert.equal(await yes(vault.finder, entry), true);
    assert.equal(await vault.look(), 'ready');
    await vault.other(lost.split('/')[0]!, lost.includes('/') ? 'Else' : 'Work/else.md');
    assert.equal(await vault.look(), 'confirm', entry);
    assert.equal(vault.finder.doubts()[0]!.unknown, true);
    vault.end();
  }
});

test('Obsidian changes only capitals or the form of an accent, and nothing is asked', async () => {
  for (const [from, to] of [['Private/a.md', 'Private/A.md'], ['Private/D', 'Private/d'], ['Private', 'PRIVATE'], ['Private.md', 'private.md'], ['Private/caf\u00e9.md', 'Private/cafe\u0301.md'], ['Private/m\u00b2.md', 'Private/m2.md'], ['Private/D', 'Private/E']] as const) {
    const vault = new Vault(inMemory(), [...BESIDE, 'Private/caf\u00e9.md', 'Private/m\u00b2.md'], ['Private']);
    await vault.start();
    await vault.own(from, to);
    assert.deepEqual([await vault.look(), vault.finder.doubts()], ['ready', []], `${from} ${to}`);
    vault.end();
  }
});

test('what left an exclusion just before the settings change is asked about, also if Obsidian has not said so', async () => {
  for (const list of [['Private/'], ['private'], [], ['Private/D']]) for (const how of ['the disk', 'the list', 'off', 'no answer']) {
    const disk = realFolders(), vault = new Vault(disk, FILES, ['Private']);
    try {
      await vault.start();
      const { shelf } = vault.finder as unknown as { shelf: Shelf }, { gone } = shelf;
      if (how === 'off') vault.finder.use();
      if (how === 'the list') await vault.quietly('Private', 'Exposed'); else disk.move('Private', 'Exposed');
      if (how === 'no answer') shelf.gone = () => { throw new Error('busy'); };
      // `set` itself fails if something had left it and no question is open.
      await vault.set(list);
      shelf.gone = gone;
      assert.deepEqual([vault.finder.safe(), vault.finder.doubts().some(one => one.entry === 'Private')], [false, true], `${how} ${list}`);
    } finally { vault.end(); }
  }
});

test('from "X" to "X/" the note X.md is still asked about, and a confirmation counts for the same form only', async () => {
  for (const restart of [false, true]) {
    const vault = new Vault(realFolders(), BESIDE, ['Private']);
    try {
      await vault.start();
      await vault.own('Private/a.md', 'Work/a.md');
      await vault.set(['Private/']);
      if (restart) await vault.restart();
      assert.equal(await vault.look(), 'confirm');
      assert.equal(await vault.finder.open('Private.md'), undefined);
      // The settings do not cover Private.md any more, so this is no answer. Giving it up is.
      assert.deepEqual([await yes(vault.finder, 'Private'), await corrected(vault.finder, 'Private')], [false, false]);
      await vault.drop();
      assert.equal(await vault.look(), 'ready');
      assert.ok(await vault.finder.open('Private.md'));
      assert.equal(await vault.finder.open('Private/b.md'), undefined);
    } finally { vault.end(); }
  }
  // He confirmed that nothing is there for it.
  const same = ['Gone', 'gone', './Gone', 'GONE'], less = ['Gone/', 'gone/*'];
  for (const restart of [false, true]) for (const from of ['Gone', 'Gone/']) for (const to of [...same, ...less]) {
    const vault = new Vault(inMemory(), FILES, [from]);
    await vault.start();
    assert.equal(await yes(vault.finder, from), true);
    if (restart) { vault.stop(); await vault.start([to]); } else await vault.set([to]);
    assert.equal(await vault.look(), same.includes(from) === same.includes(to) ? 'ready' : 'confirm', `${from} ${to}`);
    vault.end();
  }
});

test('a correction ends the question only if the settings have every place', async () => {
  for (const missing of ['Old', 'Work/a.md', '']) {
    const vault = new Vault(realFolders(), FILES, ['Private']);
    try {
      await vault.start();
      await vault.own('Private/a.md', 'Work/a.md'); await vault.own('Private', 'Old');
      const [seen] = vault.finder.doubts();
      assert.deepEqual([seen!.unknown, seen!.now], [undefined, ['Old', 'Work/a.md']]);
      assert.equal(await vault.finder.corrected('Private', seen!.print), false);
      await vault.set(seen!.now.filter(path => path !== missing));
      const done = await vault.finder.corrected('Private', seen!.print);
      assert.equal(done, !missing, missing);
      assert.equal((await vault.finder.find(asking('heron'))).state, missing ? 'confirm' : 'ready');
      // A place that is missing can still come, or he gives it up.
      if (missing) { await vault.set(seen!.now); assert.equal(await corrected(vault.finder, 'Private'), true); }
      assert.equal((await vault.finder.find(asking('heron'))).state, 'ready');
      assert.deepEqual([await vault.finder.open('Old/b.md'), await vault.finder.open('Work/a.md')], [undefined, undefined]);
    } finally { vault.end(); }
  }
  // It is saved first, and not at all if that fails.
  for (const how of ['corrected', 'drop'] as const) {
    const vault = new Vault(inMemory(), FILES, ['Private']);
    await vault.start();
    await vault.own('Private', 'Old'); await vault.set(how === 'drop' ? [] : ['Old']);
    vault.fails = () => true;
    const [{ print }] = vault.finder.doubts() as [Question];
    await assert.rejects(vault.finder[how]('Private', print));
    assert.equal((await vault.finder.find(asking('heron'))).state, 'confirm');
    vault.fails = () => false;
    assert.equal(await vault.finder[how]('Private', print), true);
    await vault.restart();
    assert.deepEqual([vault.finder.doubts(), !!await vault.finder.open('Old/a.md')], [[], how === 'drop']);
    vault.end();
  }
});

test('confirm does not give up an exclusion that is no longer in the settings, also if it names nothing now', async () => {
  for (const place of [inMemory, realFolders]) for (const own of [true, false]) for (const restart of [false, true]) for (const list of [[], ['Work'], ['Privat'], ['Private/D'], ['Old'], ['Private.md'], ['Private/']]) {
    const vault = new Vault(place(), FILES, ['Private']), why = JSON.stringify([own, restart, list]);
    try {
      await vault.start(); await (own ? vault.own('Private', 'Old') : vault.other('Private', 'Old'));
      await vault.set(list);
      if (restart) await vault.restart();
      assert.equal(await vault.look(), 'confirm', why);
      assert.deepEqual([await yes(vault.finder, 'Private'), vault.finder.safe(), vault.finder.doubts().some(one => one.entry === 'Private')], [false, false, true], why);
      // Something with the old name comes back, and it is still excluded.
      await vault.add('Private/back.md');
      assert.deepEqual([await yes(vault.finder, 'Private'), await vault.finder.open('Private/back.md'), await vault.finder.open('Old/a.md')], [false, undefined, undefined], why);
      await vault.drop();
      assert.equal(vault.finder.doubts().some(one => one.entry === 'Private'), false, why);
    } finally { vault.end(); }
  }
});

test('another spelling in the settings is the same exclusion, and confirm does what it does for that', async () => {
  for (const place of [inMemory, realFolders]) for (const own of [true, false]) for (const before of [false, true]) for (const after of [false, true]) {
    const seen: unknown[] = [];
    for (const now of ['Private', 'private', './Private']) {
      const vault = new Vault(place(), [...FILES, 'Private.md'], ['Private']), why = JSON.stringify([own, before, after, now]);
      try {
        await vault.start();
        for (const [from, to] of [['Private', 'Old'], ['Private.md', 'Old.md']] as const) await (own ? vault.own(from, to) : vault.other(from, to));
        await vault.set([now]);
        if (before) await vault.restart();
        assert.equal(await vault.finder.open('Old/a.md'), undefined, why);
        const asked = vault.finder.doubts().map(({ now, why, unknown }) => ({ now, why, unknown }));
        assert.equal(await yes(vault.finder, 'Private'), true, why);
        if (after) await vault.restart();
        // He was told where it went, or that some of it is unknown. What has the name, now or later, stays excluded.
        const free = !!await vault.finder.open('Old/a.md');
        assert.equal(free, true, why);
        for (const path of ['Private/back.md', 'Private.md']) { await vault.add(path); assert.equal(await vault.finder.open(path), undefined, `${why} ${path}`); }
        seen.push([asked, free, vault.finder.doubts().map(({ now, why, unknown }) => ({ now, why, unknown }))]);
      } finally { vault.end(); }
    }
    for (const one of seen) assert.deepEqual(one, seen[0]);
  }
});

test('with only something else in the settings that covers it, confirm ends nothing, and there is always another way out', async () => {
  // What the settings have then, where it goes, and whether they cover all it had if that was followed.
  const cases = [
    ['Private', 'Private/', 'Private', 'Old', false], ['Private', 'Private/', 'Private/a.md', 'Work/a.md', false], ['Private', 'Private/', 'Private.md', 'Old.md', false],
    ['Work/Private', 'Work', 'Work/Private', 'Old', false], ['Work/Private', 'Work', 'Work/Private', 'Work/Old', true], ['Work/Private', 'Work/', 'Work/Private/x.md', 'Work/x.md', true],
    ['Private/', 'Private', 'Private', 'Old', false], ['Private/', 'Private', 'Private/a.md', 'Private.md', true],
  ] as const;
  for (const place of [inMemory, realFolders]) for (const own of [true, false]) for (const restart of [false, true]) for (const [entry, now, from, to, enough] of cases) for (const extra of [[], [to]]) {
    const folder = entry.replace(/\/$/, ''), vault = new Vault(place(), [...FILES, 'Work/Private/x.md', 'Work/Private/y.md', ...from === 'Private.md' ? [from] : []], [entry]), why = JSON.stringify([entry, now, from, to, own, restart, extra]);
    try {
      await vault.start(); await (own ? vault.own(from, to) : vault.other(from, to)); await vault.set([now, ...extra]);
      if (restart) await vault.restart();
      assert.equal(await yes(vault.finder, entry), false, why);
      // If it is known where all of it is, and the settings have that, he does not have to give it up.
      const can = own && !restart && (enough || !!extra.length);
      if (!can) {
        for (const path of [`${folder}/back.md`, ...entry.endsWith('/') ? [] : [`${folder}.md`]]) { await vault.add(path); assert.equal(await vault.finder.open(path), undefined, `${why} ${path}`); }
        assert.equal(await yes(vault.finder, entry), false, why);
      }
      assert.equal(await corrected(vault.finder, entry), can, why);
      if (!can) { assert.equal(vault.finder.doubts().some(one => one.entry === entry), true, why); await vault.drop(); }
      for (let i = 0; i < 2; i++) { assert.equal(vault.finder.doubts().some(one => one.entry === entry), false, why); await vault.restart(); }
    } finally { vault.end(); }
  }
});

test('an exclusion that he confirmed as naming nothing, taken out while the disk does not answer, ends only through drop', async () => {
  const vault = new Vault(inMemory(), FILES, ['Nothing']);
  await vault.start();
  assert.equal(await yes(vault.finder, 'Nothing'), true);
  assert.equal(await vault.look(), 'ready');
  const { shelf } = vault.finder as unknown as { shelf: Shelf }, { gone } = shelf;
  shelf.gone = () => { throw new Error('busy'); };
  await vault.set([]);
  shelf.gone = gone;
  const [one] = vault.finder.doubts();
  assert.deepEqual([one!.entry, one!.now, one!.unknown], ['Nothing', [], undefined]);
  assert.deepEqual([await corrected(vault.finder, 'Nothing'), await yes(vault.finder, 'Nothing'), vault.finder.safe()], [false, false, false]);
  assert.deepEqual([await drop(vault.finder, 'Nothing'), vault.finder.doubts(), vault.finder.safe()], [true, [], true]);
  vault.end();
});

test('a disk that says something else each time never holds a search for ever, and nothing else can stop meanwhile', async () => {
  /** One that has the note and does not have it, in turn, until `settle`. */
  const flicker = async () => {
    const vault = new Vault(inMemory(), FILES, ['Private']);
    await vault.start();
    const { shelf } = vault.finder as unknown as { shelf: Shelf }, gone = shelf.gone;
    let calls = 0;
    shelf.gone = paths => ++calls % 2 ? [] : ['Private/a.md'];
    return { vault, settle() { shelf.gone = gone; }, calls: () => calls };
  };
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20), wait = () => new Promise(done => setTimeout(done, 400));
  try {
    const [never, settles, closes] = await Promise.all([flicker(), flicker(), flicker()]), found = [never, settles, closes].map(one => one.vault.finder.find(asking('heron')));
    await wait();
    settles.settle(); closes.vault.finder.close();
    const [a, b, c] = await Promise.all(found);
    assert.deepEqual([a!.state, a!.notes, b!.state, b!.notes.map(note => note.path).sort(), c!.state, c!.notes], ['checking', [], 'ready', ['Keep/k.md', 'Work/w.md'], 'off', []]);
    assert.equal(ticks > 20 && never.calls() < 200, true, `${ticks} ${never.calls()}`);
    // He can try again.
    never.settle();
    assert.equal((await never.vault.finder.find(asking('heron'))).state, 'ready');
  } finally { clearInterval(timer); }
});

test('if the disk does not answer with a list, nothing goes out', async () => {
  for (const said of [undefined, null, false, 0, '', 'Private', {}, new Set()]) {
    const vault = new Vault(inMemory(), FILES, ['Private']);
    await vault.start();
    assert.equal(await vault.look(), 'ready');
    (vault.finder as unknown as { shelf: { gone: unknown } }).shelf.gone = () => said;
    assert.deepEqual([vault.finder.safe(), await vault.finder.open('Work/w.md')], [false, undefined], String(said));
    await assert.rejects(vault.finder.find(asking('heron')));
    // Neither is it known then where something went.
    await vault.own('Private', 'Old');
    assert.deepEqual(vault.finder.doubts().map(one => [one.unknown, one.now]), [[true, ['Old', 'Private']]], String(said));
    vault.end();
  }
});

test('he saw where it went, and another program takes it on before he corrects', async () => {
  const disk = realFolders(), vault = new Vault(disk, FILES, ['Private']);
  try {
    await vault.start();
    await vault.own('Private', 'Old');
    const [seen] = vault.finder.doubts();
    assert.deepEqual([seen!.unknown, seen!.now], [undefined, ['Old']]);
    // Obsidian has not said a word yet.
    disk.move('Old', 'Secret');
    const [now] = vault.finder.doubts();
    assert.deepEqual([now!.unknown, now!.now, now!.print === seen!.print, await vault.finder.confirm('Private', seen!.print)], [true, ['Old', 'Private'], false, false]);
    // What is confirmed as "only the note is there" is asked again once that is gone too.
    await vault.own('Work/w.md', 'Private.md');
    assert.equal(await yes(vault.finder, 'Private'), true);
    await vault.restart(); assert.deepEqual(vault.finder.doubts(), []);
    vault.stop(); await vault.other('Private.md', 'Diary.md'); await vault.start();
    assert.deepEqual(vault.finder.doubts().map(one => [one.why, one.unknown]), [['gone', true]]);
  } finally { vault.end(); }
});

test('all of it was followed also while only the event of the folder has come', async () => {
  const vault = new Vault(inMemory(), FILES, ['Private']);
  await vault.start();
  const { finder } = vault, { renamed } = finder, seen: unknown[] = [];
  // Asked after each single event.
  finder.renamed = (from, to) => { renamed.call(finder, from, to); seen.push(...finder.doubts().map(one => [one.why, one.now, one.unknown])); };
  await vault.own('Private', 'Old');
  assert.deepEqual(seen, Array.from({ length: 5 }, () => ['moved', ['Old'], undefined]));
  vault.end();
});
