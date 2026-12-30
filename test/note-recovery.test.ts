import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { NoteRules, recoveryMarker, UNSAVED, UNSAVED_BEFORE } from '../src/app/note-rules';

function fixture(t: TestContext) {
  const folder = mkdtempSync(path.join(tmpdir(), 'pending-ai-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const state = { broken: false, read: true, write: true, clear: true, marker: null as unknown, writes: 0,
    target: 'https://example.invalid/v1' as string | undefined, model: 'one' as string | undefined };
  const start = () => {
    const rules = new NoteRules({
      changed() {},
      folder(make) { if (make && state.broken) throw new Error('full'); return folder; },
      target: id => id === 'test' ? state.target : id,
      pendingIdentity: id => id === 'test' ? state.model : '',
      unsaved: recoveryMarker(() => {
        if (!state.read) throw new Error('unreadable');
        return state.marker;
      }, value => {
        state.writes++;
        if (!state.write && Array.isArray(value)) throw new Error('full');
        if (value !== null || state.clear) state.marker = value;
      }),
    });
    rules.load();
    return rules;
  };
  const rules = start();
  rules.choose({ scope: 'whole', excluded: ['Private'] });
  rules.allow('codex', true);
  const fail = () => {
    state.broken = true;
    assert.throws(() => rules.allow('test', true), { message: UNSAVED });
    state.broken = false;
  };
  const stored = () => Object.keys(JSON.parse(readFileSync(path.join(folder, 'notes.json'), 'utf8')).ais);
  return { start, rules, state, fail, stored, file: path.join(folder, 'notes.json') };
}

for (const change of ['address', 'model', 'removed', 'locked']) test('a pending ' + change + ' round trip cannot restore a permission', t => {
  const { rules, state, fail, stored, start } = fixture(t);
  fail();
  assert.deepEqual(stored(), ['codex']);
  assert.ok(Array.isArray(state.marker) && state.marker.length === 2 && state.marker.every(pin => /^[a-f0-9]{64}$/.test(pin)));
  assert.equal(rules.pendingChoice('test'), true);
  rules.choose({ leftOut: true });
  assert.deepEqual(stored(), ['codex', 'test']);
  assert.equal(rules.allowed('codex'), false);
  const { model, target } = state;
  if (change === 'address') state.target = 'https://other.invalid';
  if (change === 'model') state.model = 'two';
  if (change === 'removed') state.target = undefined;
  if (change === 'locked') state.model = undefined;
  rules.checkPending();
  Object.assign(state, { model, target });
  assert.equal(rules.pendingChoice('test'), false);
  assert.match(rules.recoveryWarning, /turned off/);
  const restarted = start();
  assert.equal(restarted.pendingChoice('test'), false);
  assert.equal(restarted.pendingChoice('codex'), true);
  assert.equal(restarted.allowed('codex'), false);
  assert.throws(() => restarted.saveAgain(['codex', 'test']), /choices changed/);
  assert.equal(restarted.allowed('codex'), false);
  restarted.saveAgain(['codex']);
  assert.deepEqual(stored(), ['codex']);
  assert.equal(state.marker, null);
  assert.equal(start().allowed('test'), false);
});

test('a staged first grant has no disk authority; later verified reselection works', t => {
  const { fail, start, stored } = fixture(t);
  fail();
  const restarted = start();
  assert.equal(restarted.pendingChoice('test'), false);
  restarted.allow('test', true);
  assert.equal(restarted.allowed('test'), false);
  restarted.saveAgain(['codex', 'test']);
  assert.deepEqual(stored(), ['codex', 'test']);
  assert.equal(start().allowed('test'), true);
});

for (const mode of ['legacy', 'malformed', 'unreadable', 'write failure', 'clear failure']) test(mode + ' marker keeps all off until explicit reselection', t => {
  const { state, start, fail, rules, stored } = fixture(t);
  if (mode === 'write failure') state.write = false;
  fail();
  if (mode === 'legacy') state.marker = true;
  if (mode === 'malformed') state.marker = ['bad'];
  if (mode === 'unreadable') state.read = false;
  if (mode === 'clear failure') {
    state.clear = false;
    assert.throws(() => rules.saveAgain(), { message: UNSAVED });
  }
  if (mode.endsWith('failure')) {
    assert.equal(rules.allowed('codex'), false);
    assert.equal(rules.pendingChoice('codex'), false);
    assert.match(rules.recoveryWarning, /lock/);
  }
  const restarted = start();
  assert.equal(restarted.problem, UNSAVED_BEFORE);
  assert.deepEqual(restarted.choice.excluded, ['Private']);
  assert.ok(restarted.recoveryWarning);
  assert.equal(restarted.pendingChoice('codex'), false);
  assert.equal(restarted.pendingChoice('test'), false);
  Object.assign(state, { read: true, write: true, clear: true });
  const ready = mode === 'unreadable' ? start() : restarted;
  ready.allow('codex', true);
  assert.equal(ready.allowed('codex'), false);
  ready.saveAgain(['codex']);
  assert.deepEqual(stored(), ['codex']);
  assert.equal(state.marker, null);
});

test('clean markers do not lock access; a lost marker during recovery cannot widen it', t => {
  const { state, rules, fail, start } = fixture(t);
  for (const marker of [false, null, undefined]) { state.marker = marker; assert.equal(start().allowed('codex'), true); }
  fail();
  state.marker = null;
  assert.throws(() => rules.saveAgain(['codex', 'test']), /Restart Obsidian/);
  assert.equal(rules.allowed('codex'), false);
  assert.equal(rules.pendingChoice('test'), false);
});

test('a recovered second window wins over both retry and ordinary writes from the first', t => {
  const { state, rules, fail, start, stored } = fixture(t);
  fail();
  const newer = start();
  newer.allow('codex', false);
  newer.allow('test', true);
  newer.choose({ excluded: ['Newer'] });
  newer.saveAgain(['test']);
  assert.equal(state.marker, null);
  for (const write of [() => rules.choose({ leftOut: true }), () => rules.saveAgain(), () => rules.allow('codex', true)]) {
    assert.throws(write, /Restart Obsidian/);
    assert.equal(rules.bounds().whole, false);
    assert.deepEqual(stored(), ['test']);
    assert.equal(state.marker, null);
    const check = start();
    assert.equal(check.allowed('codex'), false);
    assert.equal(check.allowed('test'), true);
    assert.deepEqual(check.choice.excluded, ['Newer']);
    assert.equal(check.choice.leftOut, false);
  }
});

for (const mode of ['file', 'marker', 'both', 'read error', 'damaged file']) for (const retry of [false, true]) {
  test('stale ' + mode + ' refuses ' + (retry ? 'retry' : 'ordinary write') + ' without writing either store', t => {
    const { state, rules, fail, file } = fixture(t);
    fail();
    if (mode === 'file' || mode === 'both') {
      const newer = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify({ ...newer, excluded: ['Newer'] }));
    }
    if (mode === 'marker' || mode === 'both') state.marker = [];
    if (mode === 'read error') state.read = false;
    if (mode === 'damaged file') writeFileSync(file, '{bad');
    const before = readFileSync(file), { writes, marker } = state;
    assert.throws(() => retry ? rules.saveAgain() : rules.choose({ leftOut: true }), /Restart Obsidian/);
    assert.equal(rules.allowed('codex'), false);
    assert.deepEqual(readFileSync(file), before);
    assert.equal(state.writes, writes);
    assert.equal(state.marker, marker);
  });
}
