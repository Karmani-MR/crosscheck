import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { NoteRules, UNREADABLE, UNSAVED, UNSAVED_BEFORE, INACCESSIBLE, MISSING, hasQuestions, recoveryMarker } from '../src/app/note-rules';

function setup(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'note-rules-'));
  let existed = false, marker: unknown = null;
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const world = { folder, broken: false, lost: false, targets: { codex: 'codex', claude: 'claude' } as Record<string, string>, refreshed: 0, during: undefined as (() => void) | undefined, file: path.join(folder, 'notes.json') };
  const start = (checkQuestions?: () => void) => {
    const rules = new NoteRules({
      checkQuestions,
      existed: { get: () => existed, set: on => { existed = on; } },
      questionsExist: () => hasQuestions(folder),
      folder: make => { if (make) { world.during?.(); if (world.broken) throw new Error('/secret/path is full'); } return folder; },
      target: ai => world.targets[ai],
      pendingIdentity: () => '',
      changed: () => { world.refreshed++; },
      unsaved: recoveryMarker(() => world.lost ? marker || true : null, value => { marker = value; world.lost = !!value; }),
    });
    rules.load();
    return rules;
  };
  return { world, start };
}
const nothing = (rules: NoteRules) => { const { whole, folders } = rules.bounds(); assert.deepEqual([whole, folders], [false, []]); };

test('the pending switch belongs only to its target and never authorizes a read', t => {
  const { start, world } = setup(t), rules = start();
  world.targets.custom = 'original';
  rules.choose({ scope: 'whole', excluded: ['Private'] });
  world.broken = true;
  assert.throws(() => rules.allow('custom', true), { message: UNSAVED });
  assert.equal(rules.pendingChoice('custom'), true);
  assert.equal(rules.allowed('custom'), false);
  nothing(rules);
  delete world.targets.custom;
  assert.equal(rules.pendingChoice('custom'), false);
  world.targets.custom = 'new address';
  assert.equal(rules.pendingChoice('custom'), false);
  world.broken = false;
  rules.saveAgain();
  assert.equal(rules.allowed('custom'), false);
  nothing(rules);
  assert.deepEqual(rules.choice.excluded, ['Private']);
});

test('a late question blocks wider access before saving, not local revocations', t => {
  let stale = false, calls = 0;
  const { start, world } = setup(t), rules = start(() => { calls++; if (stale) throw new Error('restart'); });
  rules.choose({scope:'off', folders:['Harbor'], leftOut:true, excluded:['Private']});
  rules.allow('codex',true);
  rules.mark('A.md','one');
  stale = true;
  const before = readFileSync(world.file), state = rules.choice;
  for (const write of [
    () => rules.choose({scope:'whole'}), () => rules.choose({scope:'folders'}),
    () => rules.choose({folders:['Harbor','Extra']}), () => rules.choose({chats:true}),
    () => rules.choose({leftOut:false}), () => rules.choose({excluded:[]}),
    () => rules.allow('claude',true), () => rules.mark('B.md','one'), () => rules.mark('A.md','two'),
  ]) {
    calls = 0;
    assert.throws(write, /restart/);
    assert.equal(calls,1);
    assert.deepEqual(readFileSync(world.file),before);
    assert.deepEqual(rules.choice,state);
    assert.deepEqual(rules.always(),[{path:'A.md',print:'one'}]);
    assert.ok(rules.allowed('codex') && !rules.allowed('claude'));
  }
  stale = false;
  rules.choose({scope:'whole', chats:true, leftOut:false});
  stale = true;
  calls = 0;
  rules.choose({scope:'folders', chats:false, leftOut:true});
  rules.choose({folders:[],scope:'off'});
  rules.unmark('A.md');
  rules.allow('codex',false);
  assert.equal(calls,0);
  assert.equal(start().allowed('codex'),false);
  nothing(rules);
});

test('late questions leave the recovery lock, damaged files and chat exclusions intact', t => {
  let stale = false;
  const { start, world } = setup(t), rules = start(() => { if (stale) throw new Error('restart'); });
  rules.choose({scope:'whole'});
  rules.setRemoved('Chat.md',['One.md']);
  stale = true;
  rules.setRemoved('Chat.md',['One.md','Two.md']); // taking another note out is safe
  const bytes = readFileSync(world.file);
  for (const run of [
    () => rules.setRemoved('Chat.md',['One.md']),
    () => rules.renamed('One.md','New.md'),
    () => rules.renamed('Chat.md','Other.md'),
  ]) {
    assert.throws(run,/restart/);
    assert.deepEqual(readFileSync(world.file),bytes);
    assert.deepEqual(rules.removed('Chat.md'),['One.md','Two.md']);
  }
  writeFileSync(world.file,'{bad');
  assert.throws(() => rules.retryLoad(),/restart/);
  assert.equal(rules.choice.scope,'whole');
  const damaged = start(() => { throw new Error('restart'); });
  assert.throws(() => damaged.startAgain(),/restart/);
  assert.equal(readFileSync(world.file,'utf8'),'{bad');
  assert.deepEqual(readdirSync(world.folder),['notes.json']);
  fs.renameSync(world.file,world.file+'.aside');
  const missing = start(() => { throw new Error('restart'); });
  assert.equal(missing.cleared,MISSING);
  assert.throws(() => missing.acknowledgeNone(),/restart/);
  assert.equal(missing.cleared,MISSING);
  assert.equal(existsSync(world.file),false);
});

test('nothing is open until a scope is chosen and an AI is allowed', t => {
  const { start, world } = setup(t), rules = start();
  nothing(rules);
  assert.equal(existsSync(world.file), false);
  rules.choose({ scope: 'whole', excluded: ['Private'] });
  nothing(rules);
  assert.deepEqual(rules.bounds().excluded, ['Private'], 'exclusions are watched while notes are off');
  rules.allow('claude', true);
  assert.equal(rules.bounds().whole, true);
  assert.equal(rules.allowed('codex'), false);
  rules.choose({ scope: 'folders' });
  nothing(rules);
  rules.choose({ folders: ['Harbor'] });
  assert.deepEqual(rules.bounds().folders, ['Harbor']);
  rules.allow('claude', false);
  nothing(rules);
});

test('it is all there after a restart', t => {
  const { start } = setup(t), rules = start();
  rules.choose({ scope: 'folders', folders: ['Harbor'], excluded: ['Private'], chats: true, leftOut: true });
  rules.allow('codex', true);
  rules.mark('About.md', 'print');
  rules.setRemoved('Chat.md', ['One.md']);
  const again = start();
  assert.deepEqual(again.choice, rules.choice);
  assert.deepEqual([again.allowed('codex'), again.always(), again.removed('Chat.md')], [true, [{ path: 'About.md', print: 'print' }], ['One.md']]);
});

test('another address has to be allowed again', t => {
  const { start, world } = setup(t), rules = start();
  rules.choose({ scope: 'whole' });
  world.targets.own = 'https://one.example.com';
  rules.allow('own', true);
  assert.equal(rules.allowed('own'), true);
  world.targets.own = 'https://two.example.com';
  assert.equal(rules.allowed('own'), false);
  nothing(rules);
  delete world.targets.own;
  assert.equal(rules.allowed('own'), false);
  assert.throws(() => rules.allow('own', true), /no such AI/);
});

test('what is taken away counts before it is saved, what is allowed only after', t => {
  const { start, world } = setup(t), rules = start();
  rules.choose({ scope: 'folders', folders: ['Harbor', 'Trips'], excluded: ['Old'] });
  rules.allow('codex', true);
  let seen: unknown;
  world.during = () => { seen = { ...rules.bounds(), claude: rules.allowed('claude') }; };
  rules.choose({ folders: ['Harbor', 'New'], excluded: ['Private'], chats: true });
  assert.deepEqual(seen, { whole: false, folders: ['Harbor'], excluded: ['Old', 'Private'], chats: false, claude: false });
  assert.deepEqual(rules.bounds(), { whole: false, folders: ['Harbor', 'New'], excluded: ['Private'], chats: true });
  rules.allow('claude', true);
  assert.deepEqual((seen as { claude: boolean }).claude, false);
  assert.equal(rules.allowed('claude'), true);
  rules.allow('claude', false);
  assert.deepEqual((seen as { claude: boolean }).claude, false, 'off before it is saved');
});

test('an exclusion that is replaced is one change for whoever reads it', t => {
  const { start, world } = setup(t), rules = start();
  rules.choose({ scope: 'whole', excluded: ['Private'] });
  const { refreshed } = world, version = rules.version();
  rules.choose({ excluded: ['Older'] });
  assert.deepEqual([world.refreshed - refreshed, rules.version() - version], [1, 1]);
});

for (const restart of [false, true]) test('a failed save keeps access closed until retry ' + (restart ? 'after restart' : 'in this window'), t => {
  const { start, world } = setup(t), rules = start();
  rules.choose({ scope: 'whole', excluded: ['Old'] });
  rules.allow('codex', true);
  world.broken = true;
  assert.throws(() => rules.choose({ excluded: ['Private'] }), { message: UNSAVED });
  nothing(rules);
  assert.deepEqual([rules.allowed('codex'), rules.problem, rules.bounds().excluded], [false, UNSAVED, ['Old', 'Private']]);
  assert.deepEqual(rules.choice.excluded, ['Private'], 'he still sees what he chose');
  assert.throws(() => rules.mark('About.md', 'print'), { message: UNSAVED });

  world.broken = false;
  if (restart) {
    const again = start();
    nothing(again);
    assert.deepEqual([again.allowed('codex'), again.problem], [false, UNSAVED_BEFORE]);
    again.saveAgain();
    assert.deepEqual([again.allowed('codex'), again.problem, again.bounds().whole], [true, '', true]);
    return;
  }
  rules.saveAgain();
  assert.deepEqual([rules.allowed('codex'), rules.problem, rules.bounds()], [true, '', { whole: true, folders: [], excluded: ['Private'], chats: false }]);
  assert.deepEqual([start().problem, start().bounds().excluded], ['', ['Private']]);
});

for (const [name, edit] of Object.entries({
  renamed: (r: NoteRules) => r.renamed('One.md', 'Two.md'),
  setRemoved: (r: NoteRules) => r.setRemoved('Chat.md', ['Another.md']),
  mark: (r: NoteRules) => r.mark('Extra.md', 'print'),
  unmark: (r: NoteRules) => r.unmark('Always.md'),
  allow: (r: NoteRules) => r.allow('claude', true),
  choose: (r: NoteRules) => r.choose({ chats: true }),
  empty: (r: NoteRules) => r.choose({}),
})) test(name + ' cannot release a failed-save lock, even over another restart', t => {
  const { start, world } = setup(t), first = start();
  first.choose({ scope: 'whole' });
  first.allow('codex', true);
  first.mark('Always.md', 'print');
  first.setRemoved('Chat.md', ['One.md']);
  world.broken = true;
  assert.throws(() => first.allow('codex', false), { message: UNSAVED });
  world.broken = false;
  const second = start();
  edit(second);
  const third = start();
  for (const rules of [second, third]) {
    nothing(rules);
    assert.deepEqual([rules.problem, rules.allowed('codex'), rules.allowed('claude'), world.lost], [UNSAVED_BEFORE, false, false, true]);
  }
  if (name === 'renamed') assert.deepEqual(third.removed('Chat.md'), ['Two.md']);
  third.saveAgain();
  assert.deepEqual([third.problem, world.lost, start().bounds().whole], ['', false, true]);
});

test('missing choices are distinguished from a first start, persist until reviewed and never restore access', t => {
  for (const evidence of ['local', 'note-questions-device.json', 'NOTE-QUESTIONS-device (conflict copy).JSON']) {
    const { start, world } = setup(t);
    writeFileSync(path.join(world.folder, 'other.json'), '{}');
    assert.equal(start().choice.scope, '');
    if (evidence === 'local') {
      start().choose({ scope: 'whole', excluded: ['Private'] });
      fs.renameSync(world.file, world.file + '.moved');
    } else writeFileSync(path.join(world.folder, evidence), '{}');
    const rules = start();
    assert.deepEqual([rules.choice.scope, rules.cleared], ['off', MISSING]);
    rules.choose({ leftOut: true });
    rules.allow('codex', true);
    assert.throws(() => rules.choose({ scope: 'whole' }), /exclusions first/);
    const again = start();
    nothing(again);
    assert.equal(again.cleared, MISSING);
    if (evidence === 'local') again.acknowledgeNone();
    else again.choose({ excluded: ['Private'] });
    assert.deepEqual([start().cleared, start().choice.scope], ['', 'off']);
  }
});

test('private folder failures disclose no path and can be retried without resetting', t => {
  const { world } = setup(t);
  let denied = true;
  const rules = new NoteRules({
    folder: () => { if (denied) throw new Error('/secret/path'); return world.folder; },
    changed: () => {}, target: () => undefined,
  });
  rules.load();
  assert.equal(rules.problem, INACCESSIBLE);
  assert.throws(() => rules.bounds(), { message: INACCESSIBLE });
  denied = false;
  rules.load();
  assert.deepEqual([rules.problem, rules.cleared, existsSync(world.file)], ['', '', false]);
});

test('the version only goes up, and only for what may be used', t => {
  const { start, world } = setup(t), rules = start();
  let last = rules.version();
  const counts = (run: () => void, up: boolean) => {
    const { refreshed } = world;
    try { run(); } catch { /* A failed save counts too. */ }
    assert.equal(rules.version() > last, up, String(run));
    assert.equal(world.refreshed > refreshed, up, String(run));
    assert.ok(rules.version() >= last);
    last = rules.version();
  };
  counts(() => rules.choose({ scope: 'whole' }), true);
  counts(() => rules.allow('codex', true), true);
  counts(() => rules.allow('codex', false), true);
  counts(() => rules.allow('codex', true), true);
  counts(() => rules.choose({ excluded: ['Private'] }), true);
  counts(() => rules.touch(), true);
  counts(() => rules.choose({ leftOut: true }), false);
  counts(() => rules.mark('About.md', 'print'), false);
  counts(() => rules.setRemoved('Chat.md', ['One.md']), false);
  counts(() => rules.renamed('Chat.md', 'Talk.md'), false);
  world.broken = true;
  counts(() => rules.choose({ leftOut: false }), true);
  world.broken = false;
  counts(() => rules.saveAgain(), true);
});

test('a damaged list allows nothing and is not written over', t => {
  for (const text of ['{', '[]', '{"scope":"whole"}', JSON.stringify({ scope: 'whole', folders: [], excluded: [1], chats: false, leftOut: false, ais: {}, always: [], removed: {} })]) {
    const { start, world } = setup(t);
    writeFileSync(world.file, text);
    const rules = start();
    assert.equal(rules.problem, UNREADABLE);
    assert.throws(() => rules.bounds());
    assert.equal(rules.allowed('codex'), false);
    assert.throws(() => rules.choose({ scope: 'whole' }));
    assert.throws(() => rules.allow('codex', true));
    assert.equal(readFileSync(world.file, 'utf8'), text);
  }
});

/** One of the calls to the disk fails for as long as `run` takes. */
function failing(t: TestContext, name: 'renameSync' | 'writeFileSync', when: (...args: unknown[]) => boolean, run: () => void) {
  const real = fs[name] as (...args: unknown[]) => unknown, fake = t.mock.method(fs, name, ((...args: unknown[]) => { if (when(...args)) throw new Error('/secret/path is full'); return real(...args); }) as never);
  syncBuiltinESMExports();
  try { run(); } finally { fake.mock.restore(); syncBuiltinESMExports(); }
}
const kept = (folder: string) => readdirSync(folder).filter(it => it !== 'notes.json');

test('starting again keeps the damaged file, turns everything off and warns until exclusions are restored', t => {
  const { start, world } = setup(t);
  writeFileSync(world.file, '{"scope":"whole","excluded":["Private"');
  world.lost = true;
  const rules = start(), version = rules.version();
  assert.equal(rules.cleared, '');
  rules.startAgain();
  assert.equal(rules.problem, '');
  assert.match(rules.cleared, /^notes-damaged-\d{4}-\d\d-\d\d-\d{6}\.json$/);
  assert.deepEqual(kept(world.folder), [rules.cleared]);
  assert.equal(readFileSync(path.join(world.folder, rules.cleared), 'utf8'), '{"scope":"whole","excluded":["Private"');
  assert.ok(rules.version() > version);
  nothing(rules);
  assert.deepEqual(rules.choice, { scope: 'off', folders: [], excluded: [], chats: false, leftOut: false });
  // It is said after a restart too, and while he fills his list again.
  const again = start();
  assert.deepEqual([again.problem, again.cleared], ['', rules.cleared]);
  again.choose({ excluded: ['Private'] });
  again.choose({ scope: 'off' });
  again.allow('codex', true);
  assert.equal(again.cleared, '');
  again.choose({ scope: 'folders' });
  assert.deepEqual([again.cleared, start().cleared, start().choice.excluded], ['', '', ['Private']]);
  assert.equal(kept(world.folder).length, 1);
});

test('choices that can be read are never cleared', t => {
  const { start, world } = setup(t), rules = start();
  rules.choose({ scope: 'whole', excluded: ['Private'] });
  const text = readFileSync(world.file, 'utf8');
  rules.startAgain();
  assert.deepEqual([readFileSync(world.file, 'utf8'), kept(world.folder), rules.choice.excluded], [text, [], ['Private']]);
  // Damaged on the screen, but mended by the time he presses.
  writeFileSync(world.file, '{');
  const late = start();
  assert.equal(late.problem, UNREADABLE);
  writeFileSync(world.file, text);
  late.startAgain();
  assert.deepEqual([late.problem, late.cleared, late.choice.excluded, kept(world.folder)], ['', '', ['Private'], []]);
});

test('if the damaged file cannot be kept or the new one not saved, nothing changes', t => {
  const { start, world } = setup(t);
  writeFileSync(world.file, '{');
  const rules = start(), same = () => { assert.deepEqual([rules.problem, rules.cleared, readdirSync(world.folder), readFileSync(world.file, 'utf8')], [UNREADABLE, '', ['notes.json'], '{']); assert.throws(() => rules.bounds()); };
  failing(t, 'renameSync', () => true, () => assert.throws(() => rules.startAgain(), { message: "The old file couldn't be kept under another name, so nothing was changed." }));
  same();
  failing(t, 'writeFileSync', () => true, () => assert.throws(() => rules.startAgain(), { message: "Your new choices couldn't be saved, so nothing was changed." }));
  same();
  // Not even the old name can be given back: he is told where the file is, and nothing is open.
  failing(t, 'renameSync', (_, to) => to === world.file, () => assert.throws(() => rules.startAgain(), /^Error: Your new choices couldn't be saved\. The old file is now called "notes-damaged-.+\.json"\.$/));
  assert.deepEqual([rules.problem, kept(world.folder), start().cleared], ['', [rules.cleared], rules.cleared]);
  assert.equal(rules.choice.scope, 'off');
  nothing(rules);
});

test('up to three notes are always included, and a renamed note stays out of a chat', t => {
  const { start, world } = setup(t), rules = start();
  for (const name of ['A.md', 'B.md', 'C.md']) rules.mark(name, name);
  assert.throws(() => rules.mark('D.md', 'D'), /up to 3/);
  rules.mark('A.md', 'new');
  assert.equal(rules.always().length, 3);
  rules.setRemoved('Chat.md', ['One.md']);
  rules.renamed('One.md', 'Two.md');
  rules.renamed('Chat.md', 'Talk.md');
  assert.deepEqual([rules.removed('Talk.md'), rules.removed('Chat.md')], [['Two.md'], []]);
  const saved = JSON.parse(readFileSync(world.file, 'utf8'));
  saved.always.push({ path: 'D.md', print: 'D' });
  writeFileSync(world.file, JSON.stringify(saved));
  const again = start();
  assert.deepEqual([again.cut, again.always().length], [true, 3]);
});
