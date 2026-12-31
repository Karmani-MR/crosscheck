// Holes found on 28502736 (vault lead + Privacy, Dec 30). Each is a permanent test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MARK, defaultsOffer, memoryState, memorySwitch, normalSettings, readSettings, settingsNow, switchSaver, type Binding } from '../../src/memory/settings';
import { fingerprint as F, targetFrom } from '../../src/memory/perplexity';

const fp = (v: string | undefined) => v === undefined ? undefined : F(v);
const bind = (print: Record<string, string | undefined>, ok: Record<string, boolean> = {}): Binding => ({ print: ai => fp(print[ai]), defaultOk: ai => ok[ai] === true });

test('legacy explicit false is kept, is not offered, and stays false across later saves', async () => {
  const legacy = JSON.stringify({ memoryOn: { codex: false, claude: false } });
  const s = settingsNow(() => legacy, false);
  assert.deepEqual(s.memoryOn, { codex: false, claude: false });
  assert.equal(defaultsOffer(legacy, s, () => false), undefined, 'no Turn on offer');
  let file: string | null = legacy;
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false));
  await saver.set('gemini', 'notes');
  assert.deepEqual(JSON.parse(file!).memoryOn, { codex: false, claude: false, gemini: 'notes' });
  assert.equal(defaultsOffer(file, settingsNow(() => file, false), () => false), undefined);
});

test('fresh profile: the first launch writes its defaults, so a restart (freshProfile false) keeps Codex and Claude on', async () => {
  let file: string | null = null;
  const reader = () => file;
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(reader, true));
  await saver.change(saved => saved); // what register.ts does at a fresh first launch, before any Settings use
  assert.deepEqual(JSON.parse(file!), { version: 2, memoryOn: {}, absent: 'off', starts: 'on' });
  const restart = () => file; // a new session: new reader, freshProfile false
  const b = bind({ codex: 'c', claude: 'k' }, { codex: true, claude: true });
  const after = settingsNow(restart, false);
  assert.equal(memorySwitch(after, undefined, undefined, undefined, undefined, b)('codex'), true);
  assert.equal(memorySwitch(after, undefined, undefined, undefined, undefined, b)('claude'), true);
  assert.equal(defaultsOffer(file, after, () => false), undefined);
  // And a file already there is never overwritten by the defaults.
  file = JSON.stringify({ version: 2, memoryOn: { codex: false }, absent: 'off' });
  const s2 = switchSaver(async t => { file = t; }, () => settingsNow(() => file, true));
  await s2.change(saved => saved);
  assert.deepEqual(JSON.parse(file!).memoryOn, { codex: false });
  assert.equal(JSON.parse(file!).starts, undefined);
});

test('fresh default: only a plain built-in (no own program path, allowed model) gets memory', () => {
  const s = readSettings(null, true);
  assert.equal(memoryState(s, undefined, undefined, undefined, undefined, bind({ codex: 'c' }, { codex: true }))('codex'), 'default-on');
  assert.equal(memoryState(s, undefined, undefined, undefined, undefined, bind({ codex: 'c' }, { codex: false }))('codex'), 'off', 'changed executable path or router model: off');
  assert.equal(memoryState(s, undefined, undefined, undefined, undefined, { print: () => 'c', defaultOk: () => { throw new Error('x'); } })('codex'), 'off');
});

test('Turn on grant is bound as a default: other program or router later turns it off', () => {
  const s = normalSettings({ version: 2, memoryOn: { codex: true }, absent: 'off', bound: { codex: DEFAULT_MARK + F('c') } });
  assert.equal(memoryState(s, undefined, undefined, undefined, undefined, bind({ codex: 'c' }, { codex: true }))('codex'), 'default-on');
  assert.equal(memoryState(s, undefined, undefined, undefined, undefined, bind({ codex: 'c' }, { codex: false }))('codex'), 'changed', 'shown as changed, needs his on again');
  assert.equal(memoryState(s, undefined, undefined, undefined, undefined, bind({ codex: 'c2' }, { codex: true }))('codex'), 'changed');
});

test('explicit on is bound to the endpoint: one.invalid -> two.invalid turns it off; re-added id with another target too', async () => {
  let file: string | null = JSON.stringify({ version: 2, memoryOn: {}, absent: 'off' });
  let target = 'one.invalid';
  const print = (ai: string) => ai === 'own-12345678' ? fp(target) : undefined;
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, print);
  await saver.set('own-12345678', true);
  const b: Binding = { print, defaultOk: () => false };
  const info = () => ({ address: 'https://example.invalid/v1' });
  assert.equal(memorySwitch(saver.get(), info, undefined, undefined, undefined, b)('own-12345678'), true);
  target = 'two.invalid';
  assert.equal(memorySwitch(saver.get(), info, undefined, undefined, undefined, b)('own-12345678'), false);
  assert.equal(memoryState(saver.get(), info, undefined, undefined, undefined, b)('own-12345678'), 'changed', 'Settings says it changed');
  // An on without a known target is refused, nothing saved.
  const before = file; target = undefined as unknown as string;
  await assert.rejects(saver.set('own-12345678', true)); assert.equal(file, before);
  // An unbound true (hand-edited) is off.
  assert.equal(memorySwitch(normalSettings({ version: 2, memoryOn: { 'own-1': true } }), () => ({ address: 'https://x.invalid/v1' }), undefined, undefined, undefined, bind({ 'own-1': 'x' }))('own-1'), false);
});

test('revoke: set false durably drops the binding', async () => {
  let file: string | null = JSON.stringify({ version: 2, memoryOn: { 'own-1': true }, bound: { 'own-1': 'x' }, absent: 'notes' });
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, () => 'x');
  await saver.set('own-1', false);
  assert.deepEqual(JSON.parse(file!).memoryOn, { 'own-1': false });
  assert.equal(JSON.parse(file!).bound, undefined);
  const failing = switchSaver(async () => { throw new Error('disk'); }, () => settingsNow(() => file, false));
  await assert.rejects(failing.set('own-1', false));
});

test('Perplexity warning and grant need a resolved program, as the send guard does', () => {
  assert.equal(targetFrom('perplexity', { provider: 'perplexity', file: '/x/pplx', moved: 0 }), undefined);
  assert.equal(targetFrom('perplexity', { provider: 'perplexity', file: '/x/pplx', resolvedFile: '', moved: 0 }), undefined);
});

test('the saved settings file holds no path, address, key name or argument: on grant, later saves, revoke and Perplexity yes', async () => {
  const { fingerprint, targetPrint } = await import('../../src/memory/perplexity');
  const MARKERS = ['/opt/MARKER-path/codex', 'https://MARKER-endpoint.invalid/v1', 'MARKER_KEY_NAME', '--MARKER-arg'] as const;
  const raw = JSON.stringify(['memory-binding', 'own-1', MARKERS[0], MARKERS[0], 0, { args: [MARKERS[3]], key: MARKERS[2] }, { address: MARKERS[1] }]);
  let file: string | null = JSON.stringify({ version: 2, memoryOn: {}, absent: 'off' });
  const files: string[] = [];
  const saver = switchSaver(async t => { file = t; files.push(t); }, () => settingsNow(() => file, false), undefined, () => fingerprint(raw));
  await saver.set('own-1', true);
  await saver.set('gemini', 'notes');
  await saver.accept({ provider: 'perplexity', file: MARKERS[0], resolvedFile: MARKERS[0], moved: 3 }, () => true);
  await saver.set('own-1', false);
  assert.equal(files.length, 4);
  for (const f of files) for (const m of MARKERS) assert.ok(!f.includes('MARKER'), `${m} not in ${f}`);
  assert.deepEqual(JSON.parse(files[0]!).bound, { 'own-1': fingerprint(raw) });
  assert.deepEqual(JSON.parse(files[2]!).perplexityMemoryAccepted.target, targetPrint({ provider: 'perplexity', file: MARKERS[0], resolvedFile: MARKERS[0], moved: 3 }));
  // A raw binding already in a file (from 63a08032) is dropped on read: that on is off, shown changed.
  const old = normalSettings({ version: 2, memoryOn: { 'own-1': true }, bound: { 'own-1': raw } });
  assert.equal(old.bound, undefined);
});
