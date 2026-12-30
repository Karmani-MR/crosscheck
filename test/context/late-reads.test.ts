// What a second reviewer got past the connector: changes and failures while notes are read. Each of these passed something then.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotesConnector, type Rules } from '../../src/context/connector';
import type { Kept, Who } from '../../src/context/contract';
import { Finder, type Found } from '../../src/context/index';
import { withRaw } from '../../src/context/raw';
import { shelfOf, stampOf } from './vault';

const CODEX: Who = { kind: 'chat', ai: 'codex' }, AGENT: Who = { kind: 'agent', ai: 'codex', folders: ['Shop', 'People'] };
const RAIN = 'Shop/Rain policy.md', WIND = 'Shop/Wind policy.md', TRAIL = 'Shop/Trail.md', ADA = 'People/Ada.md', NEVER = '---\ncrosscheck-context: false\n---\nMARKER-LATER';
const others = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`Kitchen/Recipe ${i}.md`, `# Recipe ${i}\n\nStir the rice and add ${i} onions.`]));
const base = (): Record<string, string> => ({
  ...others,
  [RAIN]: '# Rain policy\n\nIn a thunderstorm every kayak tour is cancelled with a full refund.',
  [WIND]: '# Wind policy\n\nIn strong wind a kayak tour stays close to the river bank.',
  [TRAIL]: '# Trail\n\nThe kayak tour in a thunderstorm or strong wind ends early at the bridge.',
  [ADA]: '# Ada\n\nBirthday: 1990-03-04\nAda joins the kayak tour in a thunderstorm.',
});
const asking = (more = {}) => ({ question: 'What happens to a kayak tour in a thunderstorm or strong wind?', always: [], last: [], added: [], removed: [], written: {}, ...more });
const kept = (notes: Found[]): Kept[] => notes.filter(note => note.state === 'included').map(({ path, print, text }) => ({ path, print, text }));

/** `hook` runs before each reading of a note, with how many there were. */
async function setup(files = base(), about: Rules['about'] = () => ({})) {
  const shelf = shelfOf(files), now = { excluded: [] as string[], whole: true, allowed: true, about, always: [] as { path: string; print: string }[], version: 0 }, hook: { fn?: (n: number) => Promise<void>; n: number; blind?: true } = { n: 0 };
  let last = '', version = 0;
  const low = { stamp: (path: string) => hook.blind ? 'the same' : stampOf(shelf.files)(path), notes: () => shelf.notes(), folders: () => shelf.folders(), gone: (paths: string[]) => shelf.gone(paths), links: (path: string) => shelf.links(path), version: () => { const list = Object.keys(shelf.files).join('\n'); if (list !== last) { last = list; version++; } return version; }, read: async (...[path, may]: Parameters<typeof shelf.read>) => { hook.n++; await hook.fn?.(hook.n); return shelf.read(path, may); } };
  const below = withRaw(low), finder = new Finder(below, { pause: async () => {} });
  const notes = new NotesConnector(finder, below, { bounds: () => ({ whole: now.whole, folders: [], excluded: now.excluded, fixed: [], missing: [], chats: false }), about: ai => now.about(ai), allowed: () => now.allowed, always: () => now.always, version: () => now.version });
  notes.refresh();
  await finder.ready();
  return { shelf, now, hook, low, below, finder, notes };
}
type It = Awaited<ReturnType<typeof setup>>;

test('whatever changes while pack reads, a text goes out only as he saw it', async () => {
  // `noticed`: whether anything of Crosscheck has to have read the note again for it to be known.
  const ways: [string, (it: It, path: string) => void, boolean][] = [
    ['edited', (it, path) => { it.shelf.files[path] = `NEW ${it.shelf.files[path]}`; }, false],
    ['marked false', (it, path) => { it.shelf.files[path] = NEVER; }, false],
    ['replaced', (it, path) => { delete it.shelf.files[path]; it.shelf.files[path] = 'Another note.'; }, false],
    ['gone', (it, path) => { delete it.shelf.files[path]; }, true],
    ['excluded', (it, path) => { it.now.excluded = [path]; it.now.version++; }, true],
    ['excluded and back', it => { it.now.version += 2; }, true],
    ['taken away', it => { it.now.allowed = false; }, true],
    ['an added program', it => { it.now.about = () => ({ program: true }); }, true],
    ['another address', it => { it.now.about = () => ({ address: 'https://api.perplexity.ai' }); }, true],
    ['switched off', it => { it.now.whole = false; it.now.version++; }, true],
  ];
  let runs = 0;
  for (const [name, change, always] of ways) for (const which of [0, 1, 2]) for (let at = 1; at <= 7; at++) for (const read of always ? [true, false] : [true]) {
    const it = await setup(), list = kept((await it.notes.find(CODEX, asking())).notes);
    assert.equal(list.length, 3);
    const { path } = list[which]!;
    let done = false;
    const act = async () => { done = true; change(it, path); if (read) await it.notes.openForUser(path); };
    it.hook.n = 0;
    it.hook.fn = async n => { if (!done && n === at) await act(); };
    const packed = await it.notes.pack(CODEX, list);
    if (!done) await act();
    assert.ok(!packed.ok || packed.still() !== undefined, `${name}, note ${which + 1}, before reading ${at}`);
    if (always || !packed.ok) { runs++; continue; }
    // The same change, but nothing of Crosscheck has read it yet when the text is packed. Only the last look at the file finds it.
    const quiet = await setup(), seen = kept((await quiet.notes.find(CODEX, asking())).notes);
    quiet.hook.n = 0;
    let changed = false;
    quiet.hook.fn = async n => { if (n === at) { changed = true; change(quiet, path); } };
    const late = await quiet.notes.pack(CODEX, seen);
    if (!changed) change(quiet, path);
    assert.ok(!late.ok || late.still() !== undefined, `${name}, note ${which + 1}, unread, before reading ${at}`);
    runs++;
  }
  assert.equal(runs, 3 * 21 + 7 * 42);
});

test('watch refuses a print that nobody allowed, and a newer text or a no ends the older yes', async () => {
  const it = await setup(), stop = it.notes.watch(AGENT), text = it.shelf.files[RAIN]!, yes = it.notes.mayUse(RAIN, text, AGENT);
  assert.ok(yes.use === 'yes');
  const go = () => stop([{ path: RAIN, print: yes.print }]);
  assert.equal(go(), undefined);
  assert.ok(stop([{ path: WIND, print: yes.print }]), 'never asked about');
  assert.ok(stop([{ path: RAIN, print: 'made up' }]));
  // Another agent asks. That this one may not have the note says nothing about the text.
  assert.equal(it.notes.mayUse(RAIN, text, { ...AGENT, folders: ['Kitchen'] }).use, 'no');
  assert.equal(go(), undefined);
  for (const newer of [`${text} More.`, NEVER, 'x\0']) {
    it.notes.mayUse(RAIN, newer, AGENT);
    assert.ok(go(), JSON.stringify(newer));
    it.notes.mayUse(RAIN, text, AGENT);
    assert.equal(go(), undefined, 'the last answer counts');
  }
});

test('watch lets through only the text the finder read last, not whatever that was when the text was checked', async () => {
  const ways: [string, (it: It) => void][] = [
    ['edited', it => { it.shelf.files[RAIN] = 'NEW'; }], ['marked false', it => { it.shelf.files[RAIN] = NEVER; }], ['replaced', it => { delete it.shelf.files[RAIN]; it.shelf.files[RAIN] = 'Another note.'; }],
    ['not readable', it => { it.hook.fn = async () => { throw new Error('EIO'); }; }],
  ];
  for (const [name, change] of ways) {
    const it = await setup(), old = it.shelf.files[RAIN]!, stop = it.notes.watch(AGENT);
    change(it);
    await it.notes.openForUser(RAIN);
    const yes = it.notes.mayUse(RAIN, old, AGENT);
    assert.ok(yes.use === 'yes');
    assert.ok(stop([{ path: RAIN, print: yes.print }]), name);
  }
  // The agent has read a newer text than the finder.
  const it = await setup(), stop = it.notes.watch(AGENT);
  it.shelf.files[RAIN] = '# Rain policy\n\nNew words.';
  const yes = it.notes.mayUse(RAIN, it.shelf.files[RAIN], AGENT);
  assert.ok(yes.use === 'yes');
  assert.ok(stop([{ path: RAIN, print: yes.print }]), 'the finder is behind');
  it.notes.changed(RAIN);
  await it.finder.ready();
  assert.equal(stop([{ path: RAIN, print: yes.print }]), undefined);
});

test('a note that is left out passes watch only if he opened this text for this AI and added it to the run', async () => {
  const it = await setup(), stop = it.notes.watch(AGENT), said = it.notes.mayUse(ADA, it.shelf.files[ADA]!, AGENT);
  assert.ok(said.use === 'left-out');
  const plain = { path: ADA, print: said.print }, added = { ...plain, added: true as const };
  assert.ok(stop([plain]));
  assert.ok(stop([added]), 'never opened');
  await it.notes.openForUser(ADA);
  await it.notes.open({ ...AGENT, ai: 'claude' }, ADA);
  assert.ok(stop([added]), 'only opened in the settings and for another AI');
  await it.notes.open(AGENT, ADA);
  assert.ok(stop([plain]), 'only opened');
  assert.equal(stop([added]), undefined);
  it.shelf.files[ADA] += ' New.';
  it.notes.mayUse(ADA, it.shelf.files[ADA]!, AGENT);
  assert.ok(stop([added]));
});

test('a note nobody had read before mayUse does not count as unchanged', async () => {
  const it = await setup(), text = it.shelf.files[RAIN]!;
  it.now.whole = false; it.now.version++;
  const below = withRaw(it.low), finder = new Finder(below, { pause: async () => {} }), notes = new NotesConnector(finder, below, { bounds: () => ({ whole: true, folders: [], excluded: [], fixed: [], missing: [], chats: false }), about: () => ({}), allowed: () => true, always: () => [], version: () => 0 });
  const stop = notes.watch(AGENT), yes = notes.mayUse(RAIN, text, AGENT);
  assert.ok(yes.use === 'yes');
  assert.ok(stop([{ path: RAIN, print: yes.print }]), 'not read yet');
  it.shelf.files[RAIN] = NEVER;
  assert.equal(await notes.openForUser(RAIN), undefined);
  assert.ok(stop([{ path: RAIN, print: yes.print }]), 'refused when it was read');
});

test('a note that cannot be read any more after pack stops the text', async () => {
  const it = await setup(), list = kept((await it.notes.find(CODEX, asking())).notes), packed = await it.notes.pack(CODEX, list);
  assert.ok(packed.ok);
  assert.equal(packed.still(), undefined);
  it.hook.fn = async () => { throw new Error('not now'); };
  assert.equal(await it.notes.openForUser(list[0]!.path), undefined);
  assert.match(packed.still() ?? '', /^A note/);
});

test('of two readings of one note the one that began last counts, and a failed one leaves a mark', async () => {
  const waits: ((text: string | null | Error) => void)[] = [], shelf = shelfOf({});
  const raw = withRaw({ ...shelf, stamp: () => 'the same', version: () => 1, read: (_path, may) => new Promise((done, fail) => { may(null); waits.push(text => { if (text instanceof Error) fail(text); else done(text); }); }) });
  const read = () => raw.read('A.md', () => true);
  assert.equal(raw.raw('A.md'), undefined);
  const one = read(), two = read();
  waits[1]!('new'); await two;
  const now = raw.raw('A.md');
  waits[0]!('old'); await one;
  assert.equal(raw.raw('A.md'), now);
  const marks = new Set([now]);
  for (const end of [new Error('gone'), new Error('gone'), 'new', new Error('gone')]) {
    const next = read();
    waits.at(-1)!(end);
    await next.catch(() => {});
    marks.add(raw.raw('A.md'));
  }
  assert.equal(marks.size, 4, 'each failure has its own mark, and the same text its old print');
  // A failure that began first does not end the text that was read after it.
  const early = read(), late = read();
  waits.at(-1)!('new'); await late;
  waits.at(-2)!(new Error('gone')); await early.catch(() => {});
  assert.equal(raw.raw('A.md'), now);
});

test('looking only at the properties of a note is no change, unless they are other ones', async () => {
  const links = Array.from({ length: 12 }, (_, i) => `Extra ${i}`), it = await setup({ ...base(), ...Object.fromEntries(links.map(name => [`Shop/${name}.md`, 'Plain things.'])), 'Chat.md': [...links, 'Rain policy', 'Wind policy'].map(name => `[[${name}]]`).join(' ') });
  const list = kept((await it.notes.find(CODEX, asking())).notes), packed = await it.notes.pack(CODEX, list);
  assert.ok(packed.ok);
  const again = () => it.notes.find(CODEX, asking({ chat: 'Chat.md', question: 'Plain things', removed: [RAIN, WIND] }));
  await again();
  assert.equal(packed.still(), undefined);
  it.shelf.files[RAIN] = NEVER;
  await again();
  assert.match(packed.still() ?? '', /^A note/);
});

test('no error of the vault comes out of any question, and the answer is no', async () => {
  const none = asking({ question: 'kayak tour thunderstorm', chat: 'Chat.md' });
  const parts = ['notes', 'folders', 'version', 'links', 'read'] as const;
  let failed = 0;
  for (const part of parts) for (let at = 1; at <= 8; at++) for (const call of ['find', 'pack', 'open', 'openForUser', 'mayRead', 'mayUse', 'mayName', 'standing', 'watch', 'still'] as const) {
    const it = await setup({ ...base(), 'Chat.md': '[[Rain policy]]' }), list = kept((await it.notes.find(CODEX, asking())).notes), packed = await it.notes.pack(CODEX, list), stop = it.notes.watch(CODEX), text = it.shelf.files[RAIN]!, yes = it.notes.mayUse(RAIN, text, CODEX);
    assert.ok(packed.ok && yes.use === 'yes');
    const right = it.below[part].bind(it.below) as (...given: unknown[]) => unknown;
    let n = 0, broke = false;
    Object.assign(it.below, { [part]: (...given: unknown[]) => { if (++n >= at) { broke = true; throw new Error('ENOENT /Users/someone/Private/MARKER.md'); } return right(...given); } });
    const ask = async (): Promise<[said: unknown, no: boolean]> => {
      switch (call) {
        case 'find': return [await it.notes.find(CODEX, none), true];
        case 'pack': { const said = await it.notes.pack(CODEX, list); return [said, !said.ok]; }
        case 'open': case 'openForUser': { const said = call === 'open' ? await it.notes.open(CODEX, RAIN) : await it.notes.openForUser(RAIN); return [said, !said]; }
        case 'mayRead': case 'mayUse': case 'mayName': { const said = call === 'mayRead' ? it.notes.mayRead(RAIN, CODEX) : call === 'mayUse' ? it.notes.mayUse(RAIN, text, CODEX) : it.notes.mayName('Shop', CODEX); return [said, said.use === 'no']; }
        case 'standing': { const said = it.notes.standing(RAIN); return [said, said !== 'yes']; }
        case 'watch': { const said = stop([{ path: RAIN, print: yes.print }]); return [said, !!said]; }
        case 'still': { const said = packed.still(); return [said, !!said]; }
      }
    };
    let said: unknown, no = true;
    try { [said, no] = await ask(); } catch (error) { said = String(error) + String((error as Error).cause ?? ''); assert.equal(call, 'find', `${call}, ${part} fails at ${at}`); }
    assert.doesNotMatch(JSON.stringify(said) ?? '', /ENOENT|MARKER|someone/, `${call}, ${part} fails at ${at}`);
    if (broke && part !== 'links') { failed++; assert.ok(no, `${call}, ${part} fails at ${at}`); }
  }
  assert.ok(failed > 40, String(failed));
});

test('an error inside the finder does not come out of pack or open either', async () => {
  for (const part of ['open', 'raw'] as const) {
    const it = await setup(), list = kept((await it.notes.find(CODEX, asking())).notes);
    const fail = () => { throw new Error('ENOENT /Users/someone/Private/MARKER.md'); };
    if (part === 'raw') Object.assign(it.below, { raw: fail }); else Object.assign(it.finder, { open: async () => fail() });
    assert.deepEqual(await it.notes.pack(CODEX, list), { ok: false, changed: list.map(({ path }) => ({ path, why: 'unreadable' })) }, part);
    // Opening a note does not ask `raw`: its print comes from the reading itself.
    if (part === 'open') for (const note of [await it.notes.open(CODEX, RAIN), await it.notes.openForUser(RAIN)]) assert.equal(note, undefined);
    else assert.match(it.notes.stillForUser(RAIN, (await it.notes.openForUser(RAIN))!.print) ?? '', /^[^/]+$/);
  }
});

test('a list for one model is not packed for another', async () => {
  const it = await setup(base(), () => ({ address: 'https://a.example' })), who: Who = { kind: 'chat', ai: 'own-x', model: 'example/one' }, list = kept((await it.notes.find(who, asking())).notes);
  assert.ok(list.length);
  assert.ok((await it.notes.pack(who, list)).ok);
  for (const other of [{ ...who, model: 'example/two' }, { ...who, model: 'sonar' }, { kind: 'chat', ai: 'own-x' } as Who]) assert.ok(!(await it.notes.pack(other, list)).ok, other.model);
});

test('the name of a folder waits for a note in it that was really read and may be used', async () => {
  const it = await setup({ ...base(), 'Hidden/One.md': NEVER, 'Mixed/One.md': NEVER, 'Mixed/Two.md': 'Plain.', 'Later/One.md': 'Plain.' }), may = (folder: string) => it.notes.mayName(folder, CODEX).use;
  assert.deepEqual(['Hidden', 'Mixed', 'Later'].map(may), ['no', 'yes', 'yes']);
  it.shelf.files['Later/One.md'] = NEVER;
  it.notes.changed('Later/One.md');
  assert.equal(may('Later'), 'no', 'not by what it was before');
  let go!: () => void, reading = false;
  it.hook.fn = () => new Promise(done => { reading = true; go = done; });
  while (!reading) await new Promise(done => setTimeout(done));
  assert.equal(may('Later'), 'no', 'while it is read');
  it.hook.fn = undefined;
  go();
  await it.finder.ready();
  assert.equal(may('Later'), 'no');
  delete it.shelf.files['Hidden/One.md'];
  it.shelf.files['Hidden/One.md'] = 'Plain.';
  it.notes.changed('Hidden/One.md');
  await it.finder.ready();
  assert.equal(may('Hidden'), 'yes');
});
