import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readdirSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { FileGate } from '../../src/agent-files';
import { templateFolders } from '../../src/agent-files/obsidian';
import { fixture, monday, op, reply, test, text } from './fixture';

test('direct grants include selected subfolders but exclude siblings and nested protected paths', async t => {
  const f = fixture(t);
  for (const path of ['Shop/.obsidian', 'Shop/April/.git', 'Shop/.claude', 'Shop/.hidden', 'Shop/Custom templates',
    'Shop/Answers', 'Shop/Crosscheck answers', 'Shop/../Other', '/Shop', 'Shop/', 'Shop//April']) {
    mkdirSync(f.path(path), { recursive: true });
    assert.throws(() => f.gate.bind(path, true, true), path);
  }
  assert.throws(() => f.preview(['Other/Other.md']));
  assert.throws(() => f.gate.bind('Shop', false, true));
  const preview = f.gate.preview(f.grants, ['Shop/April/Plan.md'], ['Shop/April']);
  const receipt = await f.gate.apply(preview, reply({ ...f.create, folder: preview.folders[0]!.id },
    { ...f.append, file: preview.files[0]!.id }), f.control);
  assert.deepEqual(receipt.entries.map(e => e.state), ['applied', 'applied']);
  assert.equal(f.read('Shop/April/Handoff.md'), f.create.text);
  assert.equal(f.read('Shop/April/Plan.md'), 'Plan\n' + f.append.text);
});

test('only selected writable notes and opaque identifiers can be changed', async t => {
  const f = fixture(t);
  for (const key of [monday, '../Shop/Monday.md', f.file, f.folder, 'fake', '']) {
    const p = f.preview();
    await assert.rejects(f.gate.apply(p, reply({ ...f.append, file: key }), f.control));
  }
  const read = f.preview(['Archive/April.md']);
  await assert.rejects(f.gate.apply(read, reply({ ...f.append, file: read.files[0]!.id }), f.control));
  const readOnly = f.gate.preview([f.gate.bind('Shop', true, false)], [monday]);
  await assert.rejects(f.gate.apply(readOnly, reply(f.create), f.control));
  assert.throws(() => f.gate.preview(f.grants, [], ['Shop/missing']));
  assert.equal(f.read(monday), text);
});

test('a refused destination skips that operation without canceling independent edits', async t => {
  for (const name of ['../a.md', 'sub/a.md', 'sub\\a.md', 'a//b.md', 'A\u0000.md', '.hidden.md', '..', 'a..md',
    '/a.md', 'C:a.md', 'file://a.md', '%2e%2e.md', 'a.md ', 'a.md.', 'CLAUDE.md', 'AgEnTs.md',
    'a.js', 'data.json', 'a'.repeat(64) + '.json', 'a.markdown', 'a.png', 'ＡＧＥＮＴＳ.md', 'a\u202eb.md',
    'a∕b.md', 'e\u0301.md', 'New folder/Note.md']) {
    const f = fixture(t);
    const p = f.preview();
    const run = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id },
      { ...f.create, name, folder: p.folders[0]!.id }), f.control);
    assert.deepEqual(run.entries.map(e => e.state), ['applied', 'conflict'], name);
    assert.equal(run.entries[1]!.steps.length, 0);
    assert.equal(f.read(monday), text + f.append.text);
  }
  const f = fixture(t);
  await assert.rejects(f.apply(f.append, { ...f.create, name: 'monday.md' }));
  assert.equal(f.gate.history().length, 0);
});

// Most Mac disks take these two spellings for one file. Other disks keep both.
const spellings = [
  ['Handoff.md', 'handoff.md'], ['Éte.md', 'éte.md'], ['Éte.md', 'E\u0301te.md'], ['E\u0301te.md', 'Éte.md'],
  ['Größe.md', 'GRÖẞE.md'],
] as const;

test('a name that differs from the one on disk only by capitals or accents never reaches that note', async t => {
  for (const [stored, asked] of spellings) {
    const f = fixture(t);
    f.write('Shop/' + stored, 'Mine');
    const sameFile = f.exists('Shop/' + asked);
    const refused = async () => {
      const before = readdirSync(f.path('Shop')).sort();
      assert.throws(() => f.preview(['Shop/' + asked]));
      for (const change of [{ ...f.create, name: asked }, op('move', { file: f.file, folder: f.folder, name: asked })]) {
        const p = f.preview();
        await assert.rejects(f.gate.apply(p, reply({ ...change, folder: p.folders[0]!.id, file: change.file && p.files[0]!.id }), f.control),
          /spelling|unambiguous/);
      }
      assert.deepEqual(readdirSync(f.path('Shop')).sort(), before);
      assert.equal(f.read('Shop/' + stored), 'Mine');
      assert.equal(f.read(monday), text);
    };
    await refused();
    f.write('Shop/' + asked, 'Mine');
    assert.equal(readdirSync(f.path('Shop')).filter(name => name.endsWith('te.md') || /^(handoff|gr)/i.test(name)).length, sameFile ? 1 : 2);
    await refused();
    // With both on disk, neither can be meant for certain.
    if (!sameFile) assert.throws(() => f.preview(['Shop/' + stored]));
  }
  assert.throws(() => fixture(t).gate.bind('shop', true, true), /spelling/);
});

test('a protected folder stays protected however the setting spells its name', t => {
  for (const [folder, setting] of [['GROẞ', 'groß'], ['groß', 'GROẞ'], ['Éte', 'E\u0301TE'], ['Drafts', 'dRAFTS']]) {
    const f = fixture(t);
    mkdirSync(f.path('Shop/' + folder));
    f.write(`Shop/${folder}/Note.md`, 'Mine');
    f.gate.bind('Shop/' + folder, true, true);
    f.excluded.push('Shop/' + setting);
    assert.throws(() => f.gate.bind('Shop/' + folder, true, true), /protected/, folder);
    assert.throws(() => f.preview([`Shop/${folder}/Note.md`]), /protected/, folder);
  }
});

test('two new notes in one response that differ only by capitals or accents never share a file', async t => {
  for (const [one, two] of spellings) {
    const f = fixture(t);
    const run = f.apply({ ...f.create, name: one, text: 'One' }, { ...f.create, name: two, text: 'Two' });
    const made = () => readdirSync(f.path('Shop')).filter(name => name.endsWith('.md') && name !== 'Monday.md');
    if (one.normalize('NFC') !== two.normalize('NFC')) {
      await assert.rejects(run, /ambiguous spelling/);
      assert.deepEqual(made(), []);
      continue;
    }
    // The decomposed name is refused by itself, so only the other note is made.
    assert.deepEqual((await run).entries.map(e => e.state).sort(), ['applied', 'conflict']);
    assert.deepEqual(made(), ['Éte.md']);
    assert.equal(f.read('Shop/Éte.md'), one === 'Éte.md' ? 'One' : 'Two');
  }
});

test('reject both kinds of links, intermediate links, a replaced grant and a swapped subfolder', async t => {
  const f = fixture(t);
  symlinkSync(f.path('Other'), f.path('Shop/Shortcut'));
  symlinkSync(f.path('Other/Other.md'), f.path('Shop/External.md'));
  symlinkSync(f.path(monday), f.path('Shop/Internal.md'));
  linkSync(f.path('Other/Other.md'), f.path('Shop/Hard.md'));
  for (const name of ['Shortcut/Other.md', 'External.md', 'Internal.md', 'Hard.md']) {
    assert.throws(() => f.preview(['Shop/' + name]));
  }
  await assert.rejects(f.apply({ ...f.create, name: 'External.md' }));
  const p = f.preview(['Shop/April/Plan.md']);
  renameSync(f.path('Shop/April'), f.path('Shop/Original'));
  mkdirSync(f.path('Shop/April'));
  f.write('Shop/April/Plan.md', 'Plan');
  const receipt = await f.gate.apply(p, reply({ ...f.append, file: p.files[0]!.id }), f.control);
  assert.equal(receipt.entries[0]!.state, 'conflict');
  renameSync(f.path('Shop'), f.path('Before'));
  mkdirSync(f.path('Shop'));
  f.write(monday, text);
  assert.throws(() => f.preview());
  assert.equal(f.read('Other/Other.md'), 'Not granted');
});

test('late hard link, open editor, replaced note and new exclusion all prevent a write', async t => {
  for (const change of ['link', 'editor', 'replace', 'exclude']) {
    const f = fixture(t);
    if (change === 'link') linkSync(f.path(monday), f.path('Other/Copy.md'));
    if (change === 'editor') f.busy.add(monday);
    if (change === 'replace') { renameSync(f.path(monday), f.path('Shop/Old.md')); f.write(monday, text); }
    if (change === 'exclude') f.excluded.push('Shop');
    assert.equal((await f.apply(f.append)).entries[0]!.state, 'conflict');
    assert.equal(f.read(monday), text);
  }
});

test('cannot issue previews for Crosscheck pages, oversized notes, or non-Markdown files', t => {
  const f = fixture(t);
  for (const bad of ['---\ncrosscheck: 2\n---\n# Page', '\ufeff---\r\nCROSSCHECK : 1\r\n---',
    '---\n"crosscheck": 2\n---', '---\n<<: *alias\n---', '---\nfoo: 1', 'a'.repeat(131073), 'A\0B']) {
    f.write(monday, bad);
    assert.throws(() => f.preview());
  }
  for (const name of ['AGENTS.md', 'Claude.md', 'a.js', 'a'.repeat(64) + '.json']) {
    f.write('Shop/' + name, 'text');
    assert.throws(() => f.preview(['Shop/' + name]));
  }
});

test('current Templates and Templater settings are consulted, and unknown enabled shapes fail closed', () => {
  const config = {
    internalPlugins: { plugins: { templates: { enabled: true, instance: { options: { folder: 'Shop/Forms' } } } } },
    plugins: { enabledPlugins: new Set(['templater-obsidian']),
      plugins: { 'templater-obsidian': { settings: { templates_folder: 'Shop/Notes' } } } },
  };
  const folders = () => templateFolders(config as never);
  assert.deepEqual(folders(), ['Shop/Forms', 'Shop/Notes']);
  config.internalPlugins.plugins.templates.instance.options.folder = 'Shop/Other';
  assert.equal(folders()[0], 'Shop/Other');
  Reflect.deleteProperty(config.plugins.plugins, 'templater-obsidian');
  assert.throws(folders);
});

test('only an explicit pilot with a private history outside the vault may run', t => {
  const f = fixture(t);
  assert.throws(() => new FileGate({ ...f.options, localPilot: false }));
  assert.throws(() => new FileGate({ ...f.options, history: join(f.root, 'history') }));
  assert.throws(() => new FileGate({ ...f.options, history: f.dir }));
});

test('the packet excludes local paths and checks snapshots and grants again before sending', t => {
  const f = fixture(t);
  const preview = f.gate.preview(f.grants, ['Shop/April/Plan.md'], ['Shop/April']);
  const packet = f.gate.packet(preview, f.control);
  assert.equal(packet.files[0]!.id, preview.files[0]!.id);
  assert.equal(packet.files[0]!.name, 'Plan.md');
  assert.equal(packet.files[0]!.text, 'Plan');
  assert.ok(!JSON.stringify(packet).includes('Shop/'));
  assert.throws(() => f.gate.packet(preview, { ...f.control, authorized: () => false }));
  f.write('Shop/April/Plan.md', 'After preview');
  assert.throws(() => f.gate.packet(preview, f.control));
});

test('a delayed set cannot turn a hidden path into a file operation by changing the preview', async t => {
  const f = fixture(t);
  f.p.files[0]!.path = '../Other.md';
  await assert.rejects(f.apply(op('delete', { file: f.file })));
});
