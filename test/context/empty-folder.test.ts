// The name of a new, empty folder may go to an agent, or "write the summary into Reports" fails. Every note in it, whatever it is, ends that. On a real folder, with Obsidian's list from the last `sync`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { NotesConnector } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { diskLook, diskReader } from '../../src/context/disk';
import { Finder, type Bounds } from '../../src/context/index';
import { diskEmpty, diskStamp, withRaw } from '../../src/context/raw';
import { oneCase, respell } from './disk-kind';

const WHO: Who = { kind: 'agent', ai: 'codex', folders: ['Work', 'Reports'] }, PLAIN = 'A plain note about a kayak tour.', NEVER = `---\ncrosscheck-context: false\n---\n${PLAIN}`;
const roots: string[] = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

async function vault(more: Record<string, string> = {}, given: Partial<Bounds> = {}, dirs = ['Reports', 'Outside'], agent = WHO) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'empty-')), at = (name: string) => path.join(root, 'vault', name), away = path.join(root, 'away');
  roots.push(root);
  const put = (name: string, text = PLAIN) => { fs.mkdirSync(path.dirname(at(name)), { recursive: true }); fs.writeFileSync(at(name), text); };
  fs.mkdirSync(away);
  for (const [name, text] of Object.entries({ 'Work/Plan.md': PLAIN, 'Private/Secret.md': 'MARKER', ...more })) put(name, text);
  for (const dir of dirs) fs.mkdirSync(at(dir), { recursive: true });
  let notes: string[] = [], folders: string[] = [], version = 0;
  const sync = () => {
    notes = []; folders = []; version++;
    const walk = (dir: string) => { for (const one of fs.readdirSync(at(dir), { withFileTypes: true })) { const name = dir ? `${dir}/${one.name}` : one.name; if (one.isDirectory()) { folders.push(name); walk(name); } else if (/\.md$/i.test(name)) notes.push(name); } };
    walk('');
  };
  sync();
  const base = at(''), bounds: Bounds = { whole: false, folders: ['Work', 'Reports'], excluded: ['Private'], fixed: [], missing: [], chats: false, ...given };
  const shelf = withRaw({ notes: () => notes, folders: () => folders, links: () => ({}), version: () => version, gone: diskLook(base), stamp: diskStamp(base), empty: diskEmpty(base), read: diskReader(base) });
  const finder = new Finder(shelf, { pause: async () => {}, patience: 5 }), connector = new NotesConnector(finder, shelf, { bounds: () => bounds, about: () => ({}), allowed: () => true, always: () => [], version: () => 1 });
  connector.refresh();
  await finder.ready();
  const may = (folder = 'Reports', who = agent) => { const said = connector.mayName(folder, who); return said.use === 'yes' ? 'yes' : said.why; };
  const watch = connector.watch(agent);
  return { root, at, away, put, sync, shelf, finder, connector, may, goes: (folder = 'Reports') => { const said = watch([{ folder }]); if (said) assert.doesNotMatch(said, /Reports|Private|MARKER/); return !said; } };
}
type Vault = Awaited<ReturnType<typeof vault>>;
/** Both say no, or both say yes. */
const both = (v: Vault, yes: boolean, folder = 'Reports', what = folder) => assert.deepEqual([v.may(folder) === 'yes', v.goes(folder)], [yes, yes], what);

test('only agents explicitly given the exact empty folder may name and send it', async () => {
  const v = await vault({ 'Reports/chart.png': 'x', 'Reports/Raw/data.csv': 'x' }, {}, ['Work/New/One/Two', 'Work/New/Three', 'Outside']);
  both(v, true);
  for (const folder of ['Reports/Raw', 'Work/New', 'Work/New/One', 'Work/New/One/Two']) {
    both(v, false, folder);
    const exact = { ...WHO, folders: [folder] };
    assert.equal(v.may(folder, exact), 'yes');
    assert.equal(v.connector.watch(exact)([{ folder }]), undefined);
  }
  for (const who of [{ ...WHO, kind: 'chat' }, { ...WHO, kind: 'call' }, { ...WHO, folders: ['Reports/'] }, { ...WHO, folders: ['reports'] }] as Who[]) {
    assert.notEqual(v.may('Reports', who), 'yes');
    assert.ok(v.connector.watch(who)([{ folder: 'Reports' }]));
  }
  assert.equal(v.may('Reports', { ...WHO, folders: ['Work'] }), 'folder', 'not one of its folders');
  assert.equal(v.may('Reports', { kind: 'agent', ai: 'codex' }), 'folder');
});

test('a note that comes into it after the yes stops it, wherever it is and whoever put it there', async () => {
  for (const name of ['Reports/New.md', 'Reports/Deep/Er/New.MD', 'Reports/.New.md.icloud', 'Reports/.trash/New.md', 'Reports/Folder.md/x.png']) for (const known of [false, true]) {
    const v = await vault();
    both(v, true);
    v.put(name);
    if (known) v.sync();
    both(v, false, 'Reports', `${name} ${known}`);
  }
  // Obsidian has it and the disk not any more.
  const v = await vault();
  v.put('Reports/New.md'); v.sync(); fs.rmSync(v.at('Reports/New.md'));
  both(v, false);
});

test('a link in its place, above it or in it stops it', async () => {
  const acts: Record<string, (v: Vault) => void> = {
    'in its place': v => { fs.rmdirSync(v.at('Reports/In')); fs.symlinkSync(v.away, v.at('Reports/In')); },
    'to a place in the vault': v => { fs.rmdirSync(v.at('Reports/In')); fs.symlinkSync(v.at('Outside'), v.at('Reports/In')); },
    'above it': v => { fs.rmSync(v.at('Reports'), { recursive: true }); fs.mkdirSync(path.join(v.away, 'In')); fs.symlinkSync(v.away, v.at('Reports')); },
    'in it': v => fs.symlinkSync(v.at('Private'), v.at('Reports/In/link')),
    'a file in its place': v => { fs.rmdirSync(v.at('Reports/In')); fs.writeFileSync(v.at('Reports/In'), 'x'); },
    'gone': v => fs.rmdirSync(v.at('Reports/In')),
  };
  for (const [what, act] of Object.entries(acts)) {
    const v = await vault({}, {}, ['Reports/In', 'Outside'], { ...WHO, folders: ['Reports/In'] });
    both(v, true, 'Reports/In', what);
    act(v);
    both(v, false, 'Reports/In', what);
  }
});

test('an excluded folder that becomes this one by another program stops it, before Obsidian knows', async () => {
  const acts: Record<string, (v: Vault) => void> = {
    'emptied and renamed onto it': v => { fs.rmSync(v.at('Private/Secret.md')); fs.rmdirSync(v.at('Reports')); fs.renameSync(v.at('Private'), v.at('Reports')); },
    'its note moved into it': v => fs.renameSync(v.at('Private/Secret.md'), v.at('Reports/Secret.md')),
    'its folder moved into it': v => fs.renameSync(v.at('Private'), v.at('Reports/Private')),
  };
  for (const [what, act] of Object.entries(acts)) for (const asked of [false, true]) {
    const v = await vault();
    if (asked) both(v, true, 'Reports', what);
    act(v);
    both(v, false, 'Reports', what);
    v.sync();
    both(v, false, 'Reports', `${what}, and Obsidian knows`);
  }
});

test('a folder with any note in it follows the rule of before', async () => {
  for (const [what, more, excluded] of [
    ['opted out', { 'Reports/One.md': NEVER }, []], ['opted out, below', { 'Reports/Deep/One.md': NEVER }, []],
    ['excluded', { 'Reports/One.md': PLAIN }, ['Reports/One.md']], ['excluded, below', { 'Reports/Deep/One.md': PLAIN }, ['Reports/Deep']],
    ['unreadable', { 'Reports/One.md': 'a\0b' }, []],
  ] as const) {
    const v = await vault({ ...more }, { excluded: ['Private', ...excluded] });
    both(v, false, 'Reports', what);
  }
  // One that is left out for personal details lets the name out, as it did.
  const v = await vault({ 'Reports/One.md': `${PLAIN}\nBirthday: 1990-03-04` });
  assert.equal(v.connector.mayUse('Reports/One.md', `${PLAIN}\nBirthday: 1990-03-04`, WHO).use, 'left-out');
  both(v, true);
});

test('an empty folder outside his folders, excluded or with a key in its name is refused', async () => {
  const KEY = 'sk-proj-MADEUP1234567890abcdefghijkl', dirs = ['Reports', 'Outside', `Reports/${KEY}`, 'Reports/In'], all: Who = { kind: 'chat', ai: 'codex' };
  const open = await vault({}, {}, dirs);
  assert.deepEqual([open.may('Outside', all), open.may(`Reports/${KEY}`), open.may('reports'), open.may('Reports/'), open.may('Reports/../Outside'), open.may('Nowhere')].map(one => one === 'yes'), Array(6).fill(false));
  assert.equal(open.may('Outside', all), 'folder');
  assert.equal(open.goes('Outside'), false);
  for (const entry of ['Reports', 'reports', 'REPORTS/', '/Reports', '\uff32eports', 'Reports/In']) {
    const v = await vault({}, { whole: true, folders: [], excluded: [entry] }, dirs, { ...WHO, folders: ['Reports/In'] });
    both(v, false, 'Reports/In', entry);
  }
});

test('an open question, choices the finder does not follow yet or a disk that does not answer are a no', async () => {
  const lost = await vault({}, { excluded: ['Private', 'Lost'] });
  assert.equal(lost.may(), 'confirm');
  assert.equal(lost.goes(), false);
  const v = await vault(), inner = v.connector as unknown as { followed: string }, { followed } = inner;
  inner.followed = 'other';
  both(v, false);
  inner.followed = followed;
  both(v, true);
  v.shelf.empty = () => { throw new Error('ENOENT /Users/someone/Private'); };
  both(v, false);
  const { empty: _, ...none } = { empty: 0, notes: () => [], folders: () => [], links: () => ({}), version: () => 1, gone: () => [], stamp: () => '', read: async () => null };
  assert.equal(withRaw(none).empty('Reports'), false, 'a shelf that cannot tell');
});

test('it looks at no more than 1,000 names and for a tenth of a second', async () => {
  const v = await vault();
  for (let i = 0; i < 1000; i++) fs.writeFileSync(v.at(`Reports/${i}.png`), '');
  both(v, true);
  fs.writeFileSync(v.at('Reports/more.png'), '');
  both(v, false);
  fs.rmSync(v.at('Reports/more.png'));
  const all = fs as unknown as Record<string, (...args: unknown[]) => unknown>, real = all.opendirSync!;
  try {
    all.opendirSync = (...args) => { const since = performance.now(); while (performance.now() - since < 120); return real(...args); };
    syncBuiltinESMExports();
    both(v, false, 'Reports', 'slow');
    all.opendirSync = () => { throw new Error('EACCES'); };
    syncBuiltinESMExports();
    both(v, false, 'Reports', 'no permission');
  } finally { all.opendirSync = real; syncBuiltinESMExports(); }
  both(v, true);
});

test('its first note, written by the agent, lets the name go again once it has been read', async () => {
  const v = await vault();
  both(v, true);
  v.put('Reports/Summary.md'); v.sync();
  v.connector.changed('Reports/Summary.md');
  both(v, false, 'Reports', 'not read yet');
  await v.finder.ready();
  both(v, true);
});

test('with other capitals on the disk than in the list it is another folder', async () => {
  const v = await vault();
  both(v, true);
  respell(v.at('Reports'), v.at('REPORTS'));
  both(v, false);
  // A disk that ignores capitals has the folder of the list all the same, and only its own spelling tells.
  if (oneCase) assert.equal(fs.existsSync(v.at('Reports')), true);
  v.sync();
  assert.notEqual(v.may('Reports'), 'yes');
});
