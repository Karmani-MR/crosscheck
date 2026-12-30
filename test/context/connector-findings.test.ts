// What an independent reviewer got past the connector in its first version. Each of these passed something then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Bounds } from '../../src/context/gate';
import { Finder } from '../../src/context/index';
import { isLockedOff } from '../../src/context/locked';
import { hideKeys } from '../../src/context/private';
import { withRaw } from '../../src/context/raw';
import { shelfOf, stampOf } from './vault';

const CODEX = { kind: 'chat' as const, ai: 'codex' };

const baseBounds = (more: Partial<Bounds> = {}): Bounds => ({
  whole: true,
  folders: [],
  excluded: ['Private'],
  fixed: ['Crosscheck answers'],
  missing: [],
  chats: false,
  ...more,
});

function makeSetup(files: Record<string, string>, more: { ais?: string[]; bounds?: Bounds; about?: Rules['about'] } = {}) {
  const shelf = shelfOf({ 'Private/Diary.md': 'Private.', ...files }), state = { bounds: more.bounds ?? baseBounds(), ais: new Set(more.ais ?? ['codex']) };
  const rules: Rules = { bounds: () => state.bounds, about: more.about ?? (() => ({})), allowed: ai => state.ais.has(ai), always: () => [], version: () => 1 };
  // Its `read` is looked up each time, because some tests replace it.
  const below = withRaw({ ...shelf, stamp: stampOf(shelf.files), read: (path, may) => shelf.read(path, may), version: () => 1 }), finder = new Finder(below, { pause: async () => {} });
  return { shelf, state, finder, notes: new NotesConnector(finder, below, rules) };
}

test('hideKeys redacts keys split by U+2800 Braille Blank or C0 control chars', async () => {
  const braille = 'Use sk-proj\u2800-SECRET1234567890abcdef here.';
  const ctrl = 'Use sk-proj\x07-SECRET1234567890abcdef here.';
  const it = makeSetup({
    'Shop/Braille.md': braille,
    'Shop/Ctrl.md': ctrl,
  });

  const hb = hideKeys(braille);
  const hc = hideKeys(ctrl);
  assert.ok(hb.keys >= 1 && !hb.text.includes('SECRET1234567890'), `U+2800 bypassed hideKeys: ${hb.text}`);
  assert.ok(hc.keys >= 1 && !hc.text.includes('SECRET1234567890'), `C0 control bypassed hideKeys: ${hc.text}`);

  const ob = await it.notes.open(CODEX, 'Shop/Braille.md');
  const oc = await it.notes.open(CODEX, 'Shop/Ctrl.md');
  assert.ok(ob && ob.hidden >= 1 && !ob.text.includes('SECRET1234567890'));
  assert.ok(oc && oc.hidden >= 1 && !oc.text.includes('SECRET1234567890'));
});

test('invisible characters in names do not bypass excluded or reserved rules', async () => {
  const it = makeSetup({ 'Private/Diary.md': 'Private.' });
  for (const p of [
    'Private\u200b/Diary.md',
    'Shop/\u200b.env.md',
    'Shop/AGENTS\u200b.md',
    'Templates\u200b/Note.md',
  ]) {
    const r = it.notes.mayRead(p, CODEX);
    assert.equal(r.use, 'no', `expected mayRead(${JSON.stringify(p)}) to refuse, got ${r.use}`);
  }
});

test('open() re-checks bounds.chats after awaiting shelf.read()', async () => {
  const it = makeSetup(
    { 'Chats/Old.md': '---\ncrosscheck: 2\n---\nOld chat text.' },
    { bounds: baseBounds({ chats: true }) },
  );
  const rawRead = it.shelf.read.bind(it.shelf);
  it.shelf.read = async (p, may) => {
    const txt = await rawRead(p, may);
    if (p === 'Chats/Old.md') it.state.bounds = baseBounds({ chats: false });
    return txt;
  };
  const leaked = await it.notes.open(CODEX, 'Chats/Old.md');
  assert.equal(leaked, undefined, 'open() returned chat text after bounds.chats flipped to false mid-read');
});

test('backslash paths do not bypass Gate exclusions or traversal checks', async () => {
  const it = makeSetup({
    'Private/Diary.md': 'SECRET',
    'Private\\Diary.md': 'BS-SECRET',
    'Work\\..\\Private\\Diary.md': 'BS-TRAV',
  });
  assert.equal(it.notes.mayRead('Private\\Diary.md', CODEX).use, 'no');
  assert.equal(it.notes.mayRead('Work\\..\\Private\\Diary.md', CODEX).use, 'no');
  assert.equal(it.notes.mayUse('Private\\Diary.md', 'BS-SECRET', CODEX).use, 'no');
});

test('null bytes in paths are refused by mayRead and mayUse', async () => {
  const it = makeSetup({ 'Shop/ok.md': 'hello' });
  assert.equal(it.notes.mayRead('Shop/a\0b.md', CODEX).use, 'no');
  assert.equal(it.notes.mayUse('Shop/a\0b.md', 'hello', CODEX).use, 'no');
});

test('frontmatter opt-out handles CR-only line endings and YAML-escaped keys', async () => {
  const cr = '---\rcrosscheck-context: false\r---\rCR-SECRET';
  const esc = '---\n"\\u0063rosscheck-context": false\n---\nESC-SECRET';
  const it = makeSetup({ 'Shop/CR.md': cr, 'Shop/YamlEsc.md': esc });
  assert.equal(it.notes.mayUse('Shop/CR.md', cr, CODEX).use, 'no');
  assert.equal(it.notes.mayUse('Shop/YamlEsc.md', esc, CODEX).use, 'no');
});

test('pack() rejects forged or reordered substrings that alter note meaning', async () => {
  const it = makeSetup({
    'Shop/Note.md': 'The quick brown fox jumps over the lazy dog. Do not send money.',
  });
  const s = await it.notes.open(CODEX, 'Shop/Note.md');
  assert.ok(s);
  const forged = await it.notes.pack(CODEX, [
    { path: 'Shop/Note.md', print: s.print, text: 'send money\nsend money\nover\ndog' },
  ]);
  assert.equal(forged.ok, false, 'pack() accepted reordered/forged substring dropping "Do not "');
});

test('pack() enforces LIMITS.all when room is NaN', async () => {
  const hugeText = 'kayak paddle varnish '.repeat(6000); // ~126 KB
  const it = makeSetup({ 'Shop/Huge.md': hugeText });
  const h = await it.notes.open(CODEX, 'Shop/Huge.md');
  assert.ok(h);
  const nanPack = await it.notes.pack(CODEX, [{ path: 'Shop/Huge.md', print: h.print, text: h.text }], Number.NaN);
  assert.equal(nanPack.ok, false, 'pack() bypassed LIMITS.all when room was NaN');
});

test('pack() detects a hidden key swapped or introduced at the same masked print', async () => {
  const k1 = 'sk-proj-OLDsecret1234567890abcdef';
  const k2 = 'sk-proj-NEWsecret9876543210zyxwvu';
  const it = makeSetup({
    'Shop/Key.md': `Use ${k1} here.`,
    'Shop/Place.md': 'Use [hidden] here.',
  });

  const s1 = await it.notes.open(CODEX, 'Shop/Key.md');
  assert.ok(s1);
  it.shelf.files['Shop/Key.md'] = `Use ${k2} here.`;
  const pSwap = await it.notes.pack(CODEX, [{ path: 'Shop/Key.md', print: s1.print, text: s1.text }]);
  assert.equal(pSwap.ok, false, 'pack() did not detect swapping one hidden key for another');

  const sp = await it.notes.open(CODEX, 'Shop/Place.md');
  assert.ok(sp);
  it.shelf.files['Shop/Place.md'] = `Use ${k2} here.`;
  const pAdd = await it.notes.pack(CODEX, [{ path: 'Shop/Place.md', print: sp.print, text: sp.text }]);
  assert.equal(pAdd.ok, false, 'pack() did not detect replacing literal [hidden] with a real key');
});

test('openForUser() does not pre-approve a personal note for pack() under another AI', async () => {
  const it = makeSetup(
    { 'People/Ada.md': '# Ada\n\nBirthday: 1990-03-04\nMARKER-PERSONAL' },
    { ais: [] },
  );
  const seen = await it.notes.openForUser('People/Ada.md');
  assert.ok(seen);
  it.state.ais.add('claude');
  const p = await it.notes.pack({ kind: 'chat', ai: 'claude' }, [
    { path: 'People/Ada.md', print: seen.print, text: seen.text },
  ]);
  assert.equal(p.ok, false, 'pack() sent personal note to claude using openForUser() seen cache');
});

test('isLockedOff blocks empty-address own-* AIs and uppercase OWN-* prefixes', async () => {
  const it = makeSetup(
    { 'Work/Note.md': 'Work note' },
    {
      ais: ['own-1111'],
      about: ai => (ai === 'own-1111' ? { address: '' } : {}),
    },
  );
  const emptyAddr = it.notes.mayRead('Work/Note.md', { kind: 'chat', ai: 'own-1111', model: '' });
  assert.equal(emptyAddr.use, 'no', 'own-1111 with empty address="" should be locked off');
  assert.equal(isLockedOff('OWN-1111', {}), true, 'OWN-1111 uppercase prefix should be locked off');
});
