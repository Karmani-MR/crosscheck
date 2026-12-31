import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { ownAi } from '../src/providers/own';

// The real store methods, without opening Obsidian or running a provider.
const bundled = buildSync({ entryPoints: ['src/app/live-store.ts'], bundle: true, write: false,
  platform: 'node', format: 'cjs', external: ['obsidian', 'electron'] }).outputFiles[0]!.text;
const node = createRequire(import.meta.url);
const { LiveStore } = new Function('require', 'module', 'window', bundled + '\nreturn module.exports;')(
  (name: string) => name === 'obsidian' || name === 'electron' ? new Proxy({}, { get: () => class {} }) : node(name), {}, { clearTimeout() {} });
const setup = { kind: 'server' as const, name: 'Mine', url: 'http://localhost:8000/v1' };
const existing = ownAi('own-01234567', setup);
const updated = { ...setup, name: 'Another', url: 'http://localhost:9000/v1' };
const list = 'pilot-own-ais', prefs = 'pilot-provider-' + existing.id;

function fixture(fail = 0, mode = '') {
  const data = new Map<string, unknown>([[list, [{ id: existing.id, setup }]], [prefs, { model: 'original', listed: ['original'] }]]);
  const previous = structuredClone(data);
  let writes = 0, allowed = true;
  const looked: string[] = [];
  const app = {
    loadLocalStorage: (key: string) => structuredClone(data.get(key) ?? null),
    saveLocalStorage(key: string, value: unknown) {
      if (++writes === fail) {
        if (mode === 'throw') throw new Error('private failure details');
        if (mode === 'ignore') return;
        if (mode === 'partial') { data.set(key, {}); return; }
      }
      if (value === null) data.delete(key);
      else data.set(key, JSON.parse(JSON.stringify(value)));
      if (writes === fail && mode === 'late') throw new Error('private failure details');
    },
  };
  const store = Object.assign(Object.create(LiveStore.prototype), {
    plugin: { app, manifest: { id: 'pilot' } }, own: [existing], runs: new Set(), views: new Map([[existing.id, {}]]),
    revokeOwnMemory: async () => true,
    notes: { beforeProvider(_id: string, revoke: boolean) { if (revoke) allowed = false; return true; }, touch() {} },
    look(ai: typeof existing) { looked.push(ai.id); }, modelLists: new Map(), probes: new Map(), emit() {},
  });
  return { store, data, previous, looked, granted: () => allowed };
}

test('Provider route number reads current storage and advances on each move, even if the old path returns', () => {
  const { store, data } = fixture();
  const ai = store.provider('perplexity');
  const read = () => store.recipient({ provider: 'perplexity', model: '' })?.moved;
  assert.equal(read(), 0);
  store.savePrefs(ai, { file: 'A' });
  assert.equal(read(), 1);
  data.set('pilot-provider-perplexity', { file: 'B', moved: 7 });
  store.savePrefs(ai, { file: 'A' });
  assert.equal(read(), 8);
  store.savePrefs(ai, { model: 'ordinary' });
  assert.equal(read(), 8);
  data.set('pilot-provider-perplexity', { file: 'A', moved: -1 });
  assert.equal(read(), undefined);
});

test('Fresh setup waits for the public snapshot, not the earlier private ready flag', () => {
  const { store } = fixture();
  let ready = false, enabled = 0, pending: (() => void) | undefined;
  store.freshProfile = true;
  store.ready = true;
  store.plugin.register = () => {};
  store.get = () => ({ ready });
  store.subscribe = (fn: () => void) => { pending = fn; return () => { pending = undefined; }; };
  store.notes.wholeVaultOffer = () => ready ? 'fresh' : undefined;
  store.notes.enableWholeVault = () => { enabled++; return { ok: true }; };
  store.startContext();
  assert.equal(enabled, 0);
  ready = true;
  pending?.();
  pending?.();
  assert.equal(enabled, 1);
});

test('New chat setup never enables a missing, disabled or changed offer and one press cannot run twice', async () => {
  const { store } = fixture();
  let notes = '', memory = '', n = 0, m = 0;
  store.ready = true;
  store.notes.wholeVaultOffer = () => notes;
  store.notes.enableWholeVault = () => { n++; return { ok: true }; };
  store.memoryDefaults = { setupOffer: () => memory, enableDefaults: async () => { m++; return { ok: true }; } };
  assert.equal(store.contextOffer(), undefined);
  notes = 'note-a';
  assert.equal(store.contextOffer(), undefined);
  memory = 'memory-a';
  const stale = store.contextOffer();
  memory = 'memory-b';
  assert.equal((await store.enableContext(stale)).ok, false);
  assert.deepEqual([n, m], [0, 0]);
  const shown = store.contextOffer();
  const both = await Promise.all([store.enableContext(shown), store.enableContext(shown)]);
  assert.deepEqual(both.map(it => it.ok), [true, false]);
  assert.deepEqual([n, m], [1, 1]);
  assert.equal(store.contextOffer(), undefined);
});

for (const action of ['edit', 'remove']) test(action + ': memory must be off before committing any added-AI destination change', async () => {
  for (const mode of ['missing', 'throws', 'false', 'replaced', 'busy', 'changed', 'closed', 'ok']) {
    const f = fixture();
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const calls: string[] = [];
    f.store.revokeOwnMemory = mode === 'missing' ? undefined : async (id: string) => {
      calls.push(id);
      await wait;
      if (mode === 'throws') throw new Error('private failure details');
      return mode !== 'false';
    };
    const pending = action === 'edit' ? f.store.saveOwn({ ...setup, url: updated.url }, 'original', existing.id)
      : f.store.removeOwn(existing.id);
    assert.deepEqual(calls, mode === 'missing' ? [] : [existing.id]);
    assert.deepEqual(f.data, f.previous);
    assert.equal(f.store.provider(existing.id), existing);
    if (mode === 'replaced') f.store.revokeOwnMemory = async () => true;
    if (mode === 'busy') f.store.views.set(existing.id, { state: 'testing' });
    if (mode === 'changed') f.data.set(prefs, { model: 'newer' });
    if (mode === 'closed') f.store.closed = true;
    const prior = structuredClone(f.data);
    finish();
    const result = await pending;
    assert.equal(result.ok, mode === 'ok', mode);
    if (result.ok) {
      assert.equal(f.granted(), false);
      assert.equal(f.store.provider(existing.id)?.setup.url, action === 'edit' ? updated.url : undefined);
    } else {
      assert.doesNotMatch(result.message, /private failure details/);
      assert.deepEqual(f.data, prior);
      assert.equal(f.store.provider(existing.id), existing);
      assert.deepEqual(f.looked, []);
    }
  }
});

test('Changing an ordinary model on the same destination does not reset memory', async () => {
  const f = fixture();
  let calls = 0;
  f.store.revokeOwnMemory = async () => { calls++; return false; };
  assert.equal((await f.store.saveOwn(setup, 'other', existing.id)).ok, true);
  assert.equal(calls, 0);
});

test('Both settings are verified before a new or edited AI can be used; a rollback never reopens note access', async () => {
  for (const id of [undefined, existing.id]) for (const fail of [1, 2]) for (const mode of ['throw', 'ignore', 'partial', 'late']) {
    const f = fixture(fail, mode);
    const result = await f.store.saveOwn(updated, 'next', id);
    assert.equal(result.ok, false, mode);
    assert.doesNotMatch(result.message, /private failure details/);
    assert.deepEqual(f.data, f.previous);
    assert.deepEqual(f.store.own, [existing]);
    assert.equal(f.store.provider(existing.id), existing);
    assert.deepEqual(f.looked, []);
    if (id) assert.equal(f.granted(), false);
  }
});

test('Save and Remove never overwrite a stale, filtered or unreadable list', async () => {
  const row = { id: existing.id, setup };
  for (const newer of [
    [row, { id: 'own-abcdef12', setup: updated }], [row, row], [row, null], [row, { id: 'unknown' }],
    [row, { id: 'own-abcdef12', setup: { ...updated, name: 'sk-' + 'example'.repeat(3) } }],
    [{ ...row, other: true }], { invalid: true }, [],
  ]) {
    const f = fixture();
    f.data.set(list, newer);
    assert.equal((await f.store.saveOwn(updated, 'next')).ok, false);
    assert.equal((await f.store.removeOwn(existing.id)).ok, false);
    assert.deepEqual(f.data.get(list), newer);
    assert.deepEqual(f.data.get(prefs), f.previous.get(prefs));
    assert.equal(f.store.provider(existing.id), existing);
    assert.deepEqual(f.looked, []);
  }
});

test('A competing write after permission revocation is not undone by rollback', async () => {
  for (const action of ['edit', 'remove']) {
    const f = fixture();
    const newer = [{ id: existing.id, setup }, { id: 'own-abcdef12', setup: updated }];
    const save = f.store.app.saveLocalStorage;
    f.store.app.saveLocalStorage = (key: string, value: unknown) => {
      save(key, value);
      if (key === prefs) f.data.set(list, newer);
    };
    const result = action === 'edit' ? await f.store.saveOwn(updated, 'next', existing.id) : await f.store.removeOwn(existing.id);
    assert.equal(result.ok, false);
    assert.deepEqual(f.data.get(list), newer);
    assert.deepEqual(f.data.get(prefs), f.previous.get(prefs));
    assert.equal(f.granted(), false);
  }
});

test('Late writes to either slot survive rollback, including rows this version cannot read', async () => {
  for (const action of ['edit', 'remove']) for (const [slot, newer] of [
    [list, [{ id: 'own-abcdef12', setup: updated }]], [list, [{ unknown: true }]],
    [prefs, { model: 'changed-elsewhere' }], [prefs, { future: 'unknown' }],
  ] as const) {
    const f = fixture();
    const save = f.store.app.saveLocalStorage;
    let once = true;
    f.store.app.saveLocalStorage = (key: string, value: unknown) => {
      save(key, value);
      if (key === list && once) { once = false; f.data.set(slot, newer); }
    };
    const result = action === 'edit' ? await f.store.saveOwn(updated, 'next', existing.id) : await f.store.removeOwn(existing.id);
    assert.equal(result.ok, false);
    assert.deepEqual(f.data.get(slot), newer);
    const other = slot === list ? prefs : list;
    assert.deepEqual(f.data.get(other), f.previous.get(other));
    assert.equal(f.store.provider(existing.id), existing);
    assert.equal(f.granted(), false);
    assert.deepEqual(f.looked, []);
  }
});

test('Only verified removal changes the runtime list and rollback cannot restore access', async () => {
  for (const fail of [1, 2]) for (const mode of ['throw', 'ignore', 'partial', 'late']) {
    const f = fixture(fail, mode);
    const result = await f.store.removeOwn(existing.id);
    assert.equal(result.ok, false, mode);
    assert.doesNotMatch(result.message, /private failure details/);
    assert.deepEqual(f.data, f.previous);
    assert.equal(f.store.provider(existing.id), existing);
    assert.equal(f.store.views.has(existing.id), true);
    assert.equal(f.granted(), false);
  }
  const f = fixture();
  assert.equal((await f.store.removeOwn(existing.id)).ok, true);
  assert.equal(f.granted(), false);
  assert.equal(f.store.provider(existing.id), undefined);
  assert.equal(f.store.views.has(existing.id), false);
  assert.deepEqual(f.data.get(list), []);
  assert.equal(f.data.has(prefs), false);
});

test('A verified save publishes the correct destination and model exactly once', async () => {
  for (const id of [undefined, existing.id]) {
    const f = fixture();
    const result = await f.store.saveOwn(updated, 'next', id);
    assert.ok(result.ok);
    assert.equal(f.store.own.length, id ? 1 : 2);
    assert.deepEqual(f.store.provider(result.value).setup, updated);
    assert.deepEqual(f.data.get('pilot-provider-' + result.value), { model: 'next' });
    assert.deepEqual(f.looked, [result.value]);
  }
});

test('Perplexity keeps its checked route across redraws but never borrows it for a different setting or failed check', () => {
  const { store, data } = fixture();
  const provider = store.provider('perplexity'), ask = { provider: provider.id, model: 'first' };
  const verified = '/synthetic/verified';
  store.show(provider, 'signed-in', 'ok', verified);
  assert.equal(store.views.get(provider.id).resolvedFile, verified);
  assert.equal(store.recipient(ask).resolvedFile, verified);
  data.set('pilot-provider-perplexity', { model: 'next' });
  for (const state of ['checking', 'testing', 'answered']) {
    store.show(provider, state, '');
    assert.equal(store.recipient(ask).resolvedFile, verified);
  }
  data.set('pilot-provider-perplexity', { file: '/another' });
  assert.equal(store.recipient(ask).resolvedFile, undefined);
  store.show(provider, 'checking', '');
  assert.equal(store.views.get(provider.id).resolvedFile, undefined);
  store.show(provider, 'signed-in', '', verified);
  store.show(provider, 'unknown', '', null);
  assert.equal(store.recipient(ask).resolvedFile, undefined);
});

test('LiveStore binds Perplexity notes and memories, never silently falling back to an unverified path', async () => {
  for (const context of [{ notes: [{}] }, { memory: 'test' }, { packet: 'MEMORY-0123456789abcdef' }, {}]) {
    for (const resolvedFile of [undefined, '/synthetic/verified']) {
      const { store } = fixture();
      const provider = store.provider('perplexity');
      const ask = { provider: provider.id, packet: 'example', model: '', ...context };
      const sent: unknown[] = [];
      store.ask = (input: { expectedFile?: string }) => { sent.push(input.expectedFile); store.closed = true; };
      await store.finishRun({ control: new AbortController() }, provider, { file: '', resolvedFile }, {}, ask, () => '');
      assert.deepEqual(sent, [Object.keys(context).length ? resolvedFile ?? '' : undefined]);
    }
  }
});
