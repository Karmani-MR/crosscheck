import assert from 'node:assert/strict';
import fs, { mkdirSync, renameSync, symlinkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import type { TestContext } from 'node:test';
import { AgentRuns } from '../../src/app/agents';
import { fixture, test } from './fixture';

function picker(t: TestContext, folders: string[]) {
  const f = fixture(t);
  const agents = new AgentRuns({
    folder: () => f.dir, gate: () => f.gate, closed: () => false, tool: () => '',
    tree: () => ({ folders, notes: [] }), ask: async () => { throw new Error('No AI in the picker.'); },
  });
  assert.ok(agents.turnOn(true).ok);
  return { ...f, agents };
}

test('The form can explain every unavailable folder without exposing a system path or granting it', t => {
  const f = picker(t, ['Shop', 'Shop/Answers', 'Missing', 'Not a folder', '.hidden', 'AGENTS.md']);
  f.write('Not a folder', 'Body');
  const reasons = new Map<string, string>();
  assert.deepEqual(f.agents.folders((path, reason) => reasons.set(path, reason)), ['Shop']);
  assert.equal(reasons.size, 5);
  assert.match(reasons.get('Shop/Answers')!, /protected/i);
  assert.match(reasons.get('Missing')!, /missing/i);
  assert.match(reasons.get('Not a folder')!, /folder/i);
  assert.match(reasons.get('.hidden')!, /name/i);
  assert.match(reasons.get('AGENTS.md')!, /reserved/i);
  assert.ok(![...reasons.values()].join(' ').includes(f.root));
});

test('The picker reads each parent directory once, not once for every sibling', t => {
  const names = Array.from({ length: 40 }, (_, i) => 'Shop/Folder ' + i);
  const f = picker(t, names);
  for (const name of names) mkdirSync(f.path(name));
  const read = t.mock.method(fs, 'readdirSync');
  syncBuiltinESMExports();
  try {
    assert.deepEqual(f.agents.folders(), [...names].sort());
    assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), [f.root, f.path('Shop')]);
  } finally {
    read.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Listing choices agrees with fresh checks on nested, protected, missing, hidden and linked folders', t => {
  const names = ['Shop/April', 'Other', 'Shop/Custom templates', 'Shop/Answers', 'Shop/Unknown', 'Shop',
    'Shop/April/Out', 'shop', 'Archive', 'Not a folder', '.Hidden', 'Symlink', 'AGENTS.md', 'Shop//April'];
  const f = picker(t, names);
  mkdirSync(f.path('.Hidden'));
  mkdirSync(f.path('AGENTS.md'));
  symlinkSync(f.path('Shop'), f.path('Symlink'));
  f.write('Not a folder', 'Body');
  const direct = () => names.filter(n => { try { f.gate.bind(n); return true; } catch { return false; } }).sort();
  assert.deepEqual(f.agents.folders(), direct());
  assert.deepEqual(f.agents.folders(), ['Archive', 'Other', 'Shop', 'Shop/April']);
  renameSync(f.path('Shop/April'), f.path('Shop/June'));
  f.excluded.push('Other');
  assert.deepEqual(f.agents.folders(), ['Archive', 'Shop']);
  f.excluded.push('../x');
  assert.deepEqual(f.agents.folders(), []);
});

test('An unreadable directory yields no choices until the next refresh', t => {
  const f = picker(t, ['Shop/April', 'Shop/June', 'Archive']);
  mkdirSync(f.path('Shop/June'));
  const read = fs.readdirSync;
  let attempts = 0;
  const failure = t.mock.method(fs, 'readdirSync', (dir: string) => {
    if (dir === f.path('Shop') && ++attempts === 1) throw new Error('Unavailable');
    return read(dir);
  });
  syncBuiltinESMExports();
  try {
    const reasons: string[] = [];
    assert.deepEqual(f.agents.folders((_, reason) => reasons.push(reason)), ['Archive']);
    assert.equal(reasons.length, 2);
    assert.match(reasons[0]!, /could not check this folder/i);
    assert.equal(reasons[1], reasons[0], 'the second folder is also unavailable, not missing');
    assert.equal(attempts, 1);
    assert.deepEqual(f.agents.folders(), ['Archive', 'Shop/April', 'Shop/June']);
  } finally {
    failure.mock.restore();
    syncBuiltinESMExports();
  }
});

test('The entire directory counts, not just the picker results, including other spellings and ancestors', t => {
  const names = ['Shop/April', 'Archive', 'Other', 'Straße'];
  const f = picker(t, names);
  mkdirSync(f.path('Straße'));
  assert.deepEqual(f.agents.folders(), [...names].sort());
  const read = fs.readdirSync;
  // Simulate extra entries even on a disk that cannot store both spellings together.
  const extra = t.mock.method(fs, 'readdirSync', (dir: string) =>
    dir === f.root ? [...read(dir), 'shop', 'STRASSE', 'straße', 'Ａrchive'] : read(dir));
  syncBuiltinESMExports();
  try {
    assert.deepEqual(f.agents.folders(), ['Other']);
    assert.throws(() => f.gate.bind('Shop/April'), /Ambiguous/);
    assert.throws(() => f.gate.bind('Straße'), /Ambiguous/);
    const draft = { name: 'Editor', job: '', instructions: 'Check.', model: '', enabled: true,
      folders: [{ path: 'Archive', edit: true, create: true }] };
    assert.equal(f.agents.saveAgent(draft).ok, false, 'the picker never granted access');
  } finally {
    extra.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(f.agents.folders(), [...names].sort());
});
