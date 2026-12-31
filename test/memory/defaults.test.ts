// The memory-default-on rule (Marc, Dec 30): an AI whose switch Marc never set follows whether it may get notes.
// An explicit off always wins; Perplexity stays locked; files from before version 2 and broken files follow nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BROKEN_MEMORY_SETTINGS, DEFAULT_MEMORY_SETTINGS, UNCHOSEN_MEMORY_SETTINGS, defaultsOffer, notesUsable, memoryState, memorySwitch, normalSettings, readSettings, settingsNow, switchSaver, type MemorySettings,
} from '../../src/memory/settings';

const notesFor = (...ais: string[]) => (ai: string) => ais.includes(ai);
const v2 = (memoryOn: MemorySettings['memoryOn'], absent: 'notes' | 'off' = 'notes'): MemorySettings => ({ version: 2, memoryOn, absent });

test('fresh profile (no file): Codex and Claude are on with no click, also without notes; other AIs stay off', () => {
  const s = readSettings(null, true);
  assert.deepEqual(s, DEFAULT_MEMORY_SETTINGS);
  const on = memorySwitch(s, () => undefined, undefined, undefined, notesFor('gemini'));
  assert.equal(on('codex'), true); assert.equal(on('claude'), true);
  assert.equal(memoryState(s, () => undefined, undefined, undefined, notesFor())('codex'), 'default-on');
  assert.equal(on('gemini'), false, 'not Codex or Claude: off, also with notes');
  assert.equal(on('own-1'), false, 'an added AI: off');
  assert.equal(memoryState(s, () => undefined, undefined, undefined, notesFor('gemini'))('gemini'), 'off');
  assert.equal(memorySwitch(s, () => undefined, undefined, undefined, () => true)('perplexity'), false, 'Perplexity stays locked');
});

test('an existing profile without a settings file (not fresh): all off, nothing follows notes', () => {
  const s = readSettings(null, false);
  assert.deepEqual(s, UNCHOSEN_MEMORY_SETTINGS);
  for (const ai of ['codex', 'claude', 'gemini']) assert.equal(memorySwitch(s, () => undefined, undefined, undefined, () => true)(ai), false, ai);
});

test('a fresh profile keeps its start once a switch is saved: Claude stays on after Codex is turned off', async () => {
  let file: string | null = null;
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, true));
  await saver.set('codex', false);
  const now = settingsNow(() => file, true);
  assert.deepEqual(JSON.parse(file!), { version: 2, memoryOn: { codex: false }, absent: 'off', starts: 'on' });
  assert.equal(memorySwitch(now)('codex'), false); assert.equal(memorySwitch(now)('claude'), true);
  // The same file read in a profile that is not fresh: the start is in the file, so Claude stays on.
  assert.equal(memorySwitch(settingsNow(() => file, false))('claude'), true);
});

test('an explicit off wins over notes on', () => {
  const s = v2({ codex: false });
  assert.equal(memorySwitch(s, () => undefined, undefined, undefined, notesFor('codex'))('codex'), false);
  assert.equal(memoryState(s, () => undefined, undefined, undefined, notesFor('codex'))('codex'), 'off');
});

test('an explicit on is on, also while notes are off', () => {
  const s = v2({ claude: true });
  assert.equal(memorySwitch(s, () => undefined, undefined, undefined, notesFor())('claude'), true);
  assert.equal(memoryState(s, () => undefined, undefined, undefined, notesFor())('claude'), 'on');
});

test("'notes' (Follow notes again) follows notes, also where absent AIs are off", () => {
  const s = v2({ codex: 'notes' }, 'off');
  assert.equal(memorySwitch(s, () => undefined, undefined, undefined, notesFor('codex'))('codex'), true);
  assert.equal(memorySwitch(s, () => undefined, undefined, undefined, notesFor())('codex'), false);
  assert.equal(memorySwitch(s, () => undefined, undefined, undefined, notesFor('claude'))('claude'), false, 'absent in such a file: off');
});

test('locked stays off: Perplexity and added programs, whatever the switch and notes say', () => {
  for (const s of [v2({ perplexity: true }), v2({}), v2({ perplexity: 'notes' })]) {
    assert.equal(memorySwitch(s, () => undefined, undefined, undefined, () => true)('perplexity'), false);
    assert.equal(memoryState(s, () => undefined, undefined, undefined, () => true)('perplexity'), 'locked');
  }
  assert.equal(memorySwitch(v2({ 'own-2': true }), () => ({ program: true }), undefined, undefined, () => true)('own-2'), false);
});

test('normalSettings keeps true, false and notes in a version-2 file, and drops anything else', () => {
  assert.deepEqual(normalSettings({ version: 2, memoryOn: { codex: false, claude: true, gemini: 'notes', x: 'yes', y: 1, z: null }, absent: 'notes' }),
    v2({ codex: false, claude: true, gemini: 'notes' }));
  assert.deepEqual(normalSettings({ version: 2, memoryOn: { codex: false } }), v2({ codex: false }), 'a version-2 file without absent: absent AIs follow notes');
  assert.deepEqual(normalSettings({ version: 2, memoryOn: {}, absent: 'whatever' }), v2({}, 'off'), 'an unknown absent: off');
});

test('legacy file (before version 2): only true is kept, every other AI stays off and does not follow notes', () => {
  const s = readSettings(JSON.stringify({ memoryOn: { codex: true, claude: false } }));
  // Changed by the legacy-explicit-false rule (Privacy, Dec 30): his explicit false is kept as false, so no offer can turn it on.
  assert.deepEqual(s, v2({ codex: true, claude: false }, 'off'));
  const on = memorySwitch(s, () => undefined, undefined, undefined, () => true);
  assert.equal(on('codex'), true);
  assert.equal(on('claude'), false, 'notes on does not turn a legacy AI on');
  assert.equal(on('gemini'), false);
  assert.equal(memoryState(s, () => undefined, undefined, undefined, () => true)('claude'), 'off');
});

test('broken or unreadable file: all off, nothing follows notes', () => {
  for (const text of ['', '{', 'null', '[]', '"x"', '{"version":3,"memoryOn":{"codex":true}}', '{"version":2,"memoryOn":[]}', '{"version":2}']) {
    const s = readSettings(text);
    assert.deepEqual(s, BROKEN_MEMORY_SETTINGS, text);
    assert.equal(memorySwitch(s, () => undefined, undefined, undefined, () => true)('codex'), false, text);
  }
  assert.equal(memorySwitch(undefined, () => undefined, undefined, undefined, () => true)('codex'), false, 'no settings at all: off');
});

test('a notes permission that throws counts as off', () => {
  const boom = () => { throw new Error('notes broke'); };
  assert.equal(memorySwitch(v2({}), () => undefined, undefined, undefined, boom)('codex'), false);
  assert.equal(memoryState(v2({}), () => undefined, undefined, undefined, boom)('codex'), 'follows-notes-off');
  assert.equal(memorySwitch(v2({ codex: true }), () => undefined, undefined, undefined, boom)('codex'), true, 'his explicit on does not ask notes');
  assert.equal(memorySwitch(v2({}), () => { throw new Error('about broke'); }, undefined, undefined, () => true)('codex'), false, 'AI information that throws: off');
});

test('existing off choices are preserved: saving one switch keeps the rest, and a legacy file stays off after a save', async () => {
  const disk: string[] = [];
  const legacy = readSettings(JSON.stringify({ memoryOn: { codex: true } }));
  const s = switchSaver(async t => { disk.push(t); }, legacy);
  await s.set('claude', true);
  const saved = JSON.parse(disk.at(-1)!);
  assert.deepEqual(saved, { version: 2, memoryOn: { codex: true, claude: true }, absent: 'off' }, 'written as version 2, still following nothing');
  assert.equal(memorySwitch(readSettings(disk.at(-1)!), () => undefined, undefined, undefined, () => true)('gemini'), false, 'an AI he never set in the old file stays off');
  await s.set('codex', false);
  await s.set('gemini', 'notes');
  const again = readSettings(disk.at(-1)!);
  assert.deepEqual(again, v2({ codex: false, claude: true, gemini: 'notes' }, 'off'));
  const on = memorySwitch(again, () => undefined, undefined, undefined, () => true);
  assert.equal(on('codex'), false, 'his off is kept'); assert.equal(on('gemini'), true, 'follows notes again');
  // A fresh profile: an off is written and kept.
  const fresh: string[] = [], f = switchSaver(async t => { fresh.push(t); }, readSettings(null));
  await f.set('codex', false);
  assert.deepEqual(JSON.parse(fresh.at(-1)!), { version: 2, memoryOn: { codex: false }, absent: 'off', starts: 'on' });
  assert.equal(memorySwitch(readSettings(fresh.at(-1)!), () => undefined, undefined, undefined, () => true)('codex'), false);
  assert.equal(memorySwitch(readSettings(fresh.at(-1)!), () => undefined, undefined, undefined, () => false)('claude'), true);
});

test('the offer: only in an existing profile with Codex or Claude never chosen; never with an off; never fresh or broken', () => {
  const unlocked = () => false;
  const none = defaultsOffer(null, readSettings(null, false), unlocked);
  assert.deepEqual(none?.ais, ['codex', 'claude']);
  assert.match(none!.id, /^memory-defaults-[0-9a-f]{8}$/);
  const legacyText = JSON.stringify({ memoryOn: { codex: true } });
  assert.equal(defaultsOffer(legacyText, readSettings(legacyText), unlocked), undefined, 'codex true, claude absent: chosen, no offer');
  const other = JSON.stringify({ memoryOn: { gemini: true } });
  assert.deepEqual(defaultsOffer(other, readSettings(other), unlocked)?.ais, ['codex', 'claude']);
  assert.notEqual(defaultsOffer(other, readSettings(other), unlocked)?.id, none!.id, 'another file, another offer');
  const addedOff = JSON.stringify({ version: 2, memoryOn: { 'own-1': false }, absent: 'off' });
  assert.equal(defaultsOffer(addedOff, readSettings(addedOff), unlocked), undefined, 'one false for an added AI: no offer');
  const follow = JSON.stringify({ version: 2, memoryOn: { claude: 'notes' }, absent: 'off' });
  assert.equal(defaultsOffer(follow, readSettings(follow), unlocked), undefined, "'notes' for Claude is a choice: no offer");
  assert.equal(defaultsOffer(null, readSettings(null, true), unlocked), undefined, 'fresh: already on');
  const off = JSON.stringify({ version: 2, memoryOn: { codex: false }, absent: 'off' });
  assert.equal(defaultsOffer(off, readSettings(off), unlocked), undefined, 'an explicit off: no offer');
  assert.equal(defaultsOffer('{', readSettings('{'), unlocked), undefined, 'broken: no offer');
  const both = JSON.stringify({ memoryOn: { codex: true, claude: true } });
  assert.equal(defaultsOffer(both, readSettings(both), unlocked), undefined, 'nothing would change');
  assert.equal(defaultsOffer(null, readSettings(null, false), () => true), undefined, 'locked: nothing to offer');
});

test('two views over one file: B turns Codex off; A sees it at once and its later save keeps it off', async () => {
  let file: string | null = JSON.stringify({ version: 2, memoryOn: { codex: true }, absent: 'off' });
  const read = () => settingsNow(() => file, false), write = async (t: string) => { file = t; };
  const a = switchSaver(write, read), b = switchSaver(write, read);
  const aOn = (ai: string) => memorySwitch(a.get(), () => undefined, undefined, undefined, () => true)(ai);
  assert.equal(aOn('codex'), true);
  await b.set('codex', false);
  assert.equal(aOn('codex'), false, "A's next use reads the file: no memory");
  await a.set('claude', true);
  assert.deepEqual(JSON.parse(file!).memoryOn, { codex: false, claude: true }, "A's save keeps B's off");
  // A file that can't be read now: all off.
  assert.equal(memorySwitch(settingsNow(() => { throw new Error('no disk'); }, true))('codex'), false);
});

test('notes "None", not ready, a problem, or an error: memory does not follow notes, even with the AI allowed', () => {
  const notes = (scope: string, ready = true, problem = '', permission = 'on', folders: unknown = ['Projects']) => ({ permission: () => permission, get: () => ({ choice: { scope, folders }, ready, problem }) });
  assert.equal(notesUsable(notes('whole'), 'gemini'), true);
  assert.equal(notesUsable(notes('folders'), 'gemini'), true);
  for (const n of [notes('off'), notes(''), notes('whole', false), notes('whole', true, 'Notes could not be read.'), notes('whole', true, '', 'off'), notes('whole', true, '', 'never'), undefined])
    assert.equal(notesUsable(n, 'gemini'), false, JSON.stringify(n && n.get()));
  assert.equal(notesUsable({ permission: () => 'on', get: () => { throw new Error('x'); } }, 'gemini'), false);
  const follows = v2({ gemini: 'notes' }, 'off');
  assert.equal(memorySwitch(follows, () => undefined, undefined, undefined, ai => notesUsable(notes('off'), ai))('gemini'), false, 'None: no memory');
  assert.equal(memorySwitch(follows, () => undefined, undefined, undefined, ai => notesUsable(notes('whole'), ai))('gemini'), true);
});

test('fresh profile: once a file was read, a file that disappears reads as all off, not as fresh defaults', async () => {
  let file: string | null = null;
  const readText = () => file, current = () => settingsNow(readText, true);
  assert.equal(memorySwitch(current())('claude'), true, 'fresh, no file: on');
  const s = switchSaver(async t => { file = t; }, current);
  await s.set('claude', false);
  assert.equal(memorySwitch(current())('claude'), false);
  file = null;
  assert.deepEqual(current(), UNCHOSEN_MEMORY_SETTINGS);
  assert.equal(memorySwitch(current())('claude'), false, 'his off does not come back');
  assert.equal(memorySwitch(current())('codex'), false);
});

test('an AI that follows notes: notes taken away between preview and send, and still() refuses (asked live)', async () => {
  const { MemoryBook } = await import('../../src/memory/index');
  const { MemoryWire, MEMORY_CHANGED } = await import('../../src/memory/wire');
  const typed = { kind: 'typed', path: '', origin: 'marc' } as never;
  const ctx = { excluded: () => false, ownerNames: ['Sam'], standing: () => 'yes', openForUser: () => undefined, stillForUser: () => undefined, stillMissing: () => false } as never;
  const files = new Map<string, string>(), priv = new Map<string, string>();
  const vault = { read: async (p: string) => files.get(p) ?? null, write: async (p: string, t: string) => { files.set(p, t); }, trash: async (p: string) => { files.delete(p); }, list: async (f: string) => [...files.keys()].filter(k => k.startsWith(f + '/')) };
  const io = { read: async (n: string) => priv.get(n) ?? null, write: async (n: string, t: string) => { priv.set(n, t); } };
  const book = await MemoryBook.open({ vault, priv: io, vaultPath: '/v', chatFolder: 'Crosscheck' } as never);
  const d = book.draft('Sam likes made-up tea.', typed, ctx); assert.equal((await book.approve(d.id, ctx)).ok, true);
  let notes = true; const s = v2({ gemini: 'notes' }, 'off');
  const wire = new MemoryWire(book, ctx, (ai: string) => memorySwitch(s, () => undefined, undefined, undefined, () => notes)(ai)); await wire.refresh();
  const p = wire.prepare({ question: 'Tell me everything you know about me', ai: 'gemini' });
  assert.notEqual(p.block, '');
  notes = false;
  assert.equal(p.still(), MEMORY_CHANGED);
  assert.equal(wire.prepare({ question: 'Tell me everything you know about me', ai: 'gemini' }).block, '');
});

test('notes "Only folders you pick" with no folder picked yet ("Until then no notes are used"): memory does not follow notes', () => {
  const follows: MemorySettings = { version: 2, memoryOn: { gemini: 'notes' }, absent: 'off' };
  const folders = (list: unknown) => ({ permission: () => 'on', get: () => ({ choice: { scope: 'folders', folders: list }, ready: true, problem: '' }) });
  for (const list of [[], undefined, null, 'Projects', {}]) {
    assert.equal(notesUsable(folders(list), 'gemini'), false, JSON.stringify(list));
    assert.equal(memorySwitch(follows, () => undefined, undefined, undefined, ai => notesUsable(folders(list), ai))('gemini'), false, JSON.stringify(list));
  }
  assert.equal(memorySwitch(follows, () => undefined, undefined, undefined, ai => notesUsable(folders(['Projects']), ai))('gemini'), true, 'one folder picked: follows');
});

test('fresh profile: Claude turned off is saved, and the file vanishes before anything read it again: Claude stays off', async () => {
  for (const how of ['set', 'change', 'accept'] as const) {
    const disk: (string | null)[] = [null];
    const read = () => disk.at(-1)!;
    const current = () => settingsNow(read, true);
    assert.equal(memorySwitch(current())('claude'), true, 'fresh, no file: on');
    const s = switchSaver(async t => { disk.push(t); }, current);
    if (how === 'set') await s.set('claude', false);
    else if (how === 'change') await s.change(saved => ({ ...saved, memoryOn: { ...saved.memoryOn, claude: false } }));
    else await s.accept({ provider: 'perplexity', file: '/opt/made-up/p', resolvedFile: '/opt/made-up/p', moved: 0 }, () => true);
    disk.push(null); // gone before the next read
    assert.equal(memorySwitch(current())('claude'), false, `${how}: all off, not the fresh defaults`);
    assert.equal(memorySwitch(current())('codex'), false, how);
  }
  // A refused change writes nothing and leaves the fresh defaults as they were.
  const disk: (string | null)[] = [null]; const read = () => disk.at(-1)!; const current = () => settingsNow(read, true);
  const s = switchSaver(async t => { disk.push(t); }, current);
  await assert.rejects(s.change(() => 'no'));
  assert.equal(disk.length, 1); assert.equal(memorySwitch(current())('claude'), true);
});
