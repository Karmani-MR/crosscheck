// New chat's "Turn on", with the real store setup and the real memory registration together. Notes are a stand-in.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';

const node = createRequire(import.meta.url);
function load(entry: string) {
  const code = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['obsidian', 'electron'] }).outputFiles[0]!.text;
  return new Function('require', 'module', 'window', code + '\nreturn module.exports;')(
    (name: string) => name === 'obsidian' || name === 'electron' ? new Proxy({}, { get: () => class {} }) : node(name), {}, { clearTimeout() {} });
}
const { LiveStore } = load('src/app/live-store.ts');
const { registerMemory } = load('src/ui/memory/register.ts');

async function setup(t: { after(f: () => void): void }) {
  const box = mkdtempSync(path.join(tmpdir(), 'crosscheck-context-setup-'));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  const at = (p: string) => path.join(box, p), dir = '.obsidian/plugins/crosscheck';
  mkdirSync(at(dir), { recursive: true });
  const adapter = {
    getBasePath: () => box, exists: async (p: string) => existsSync(at(p)), read: async (p: string) => readFileSync(at(p), 'utf8'),
    write: async (p: string, text: string) => writeFileSync(at(p), text), mkdir: async (p: string) => { mkdirSync(at(p), { recursive: true }); },
    list: async (p: string) => ({ files: readdirSync(at(p)).map(n => p + '/' + n), folders: [] }),
  };
  const layout: (() => Promise<void>)[] = [], ends: (() => void)[] = [];
  const vault = { adapter, getAbstractFileByPath: () => null, getMarkdownFiles: () => [], getFiles: () => [], on: () => ({}) };
  const app = { vault, workspace: { onLayoutReady: (f: () => Promise<void>) => layout.push(f), on: () => ({}) }, metadataCache: { on: () => ({}) } };
  const plugin = { app, manifest: { id: 'crosscheck', dir }, register: (f: () => void) => ends.push(f), registerEvent() {}, addCommand() {} };
  let notesOffer = 'notes-offer', notesTurnedOn = 0;
  const store = Object.assign(Object.create(LiveStore.prototype), {
    plugin, ready: true, closed: false, freshProfile: false, settingUp: false, contextNotice: '',
    agents: { memoryChanged() {} }, emit() {}, get: () => ({ ready: true, settings: { folder: 'Crosscheck' } }), recipient: () => undefined,
    notes: { wholeVaultOffer: () => notesOffer, enableWholeVault: () => { notesTurnedOn++; notesOffer = ''; return { ok: true }; } },
  });
  registerMemory(plugin, store);
  for (const f of layout) await f();
  t.after(() => ends.forEach(f => f()));
  assert.ok(store.memoryDefaults, 'memory put its setup on the store');
  const settings = () => { const dirAt = at(dir + '/memory'); if (!existsSync(dirAt)) return undefined; const name = readdirSync(dirAt).find(n => n.includes('settings')); return name ? JSON.parse(readFileSync(path.join(dirAt, name), 'utf8')) : undefined; };
  const choose = (value: object) => { mkdirSync(at(dir + '/memory'), { recursive: true }); writeFileSync(at(dir + '/memory/memory-settings.json'), JSON.stringify(value)); };
  return { store, settings, choose, turnedOn: () => notesTurnedOn };
}

test('an existing profile is offered setup once; Turn on enables notes and Codex and Claude memory', async t => {
  const s = await setup(t), shown = s.store.contextOffer();
  assert.ok(shown);
  assert.equal(s.settings(), undefined, 'looking writes nothing');
  assert.equal((await s.store.enableContext(shown)).ok, true);
  assert.equal(s.turnedOn(), 1);
  // Changed by the default-recipient rule (Privacy, Dec 30): this stand-in store has no verified plain built-in Codex or Claude
  // (recipient() is undefined), so Turn on writes no memory on for them. The positive case is in test/obsidian/memory.mjs.
  assert.equal(s.settings()?.memoryOn?.codex, undefined);
  assert.equal(s.settings()?.memoryOn?.claude, undefined);
  assert.equal(s.settings()?.memoryOn?.perplexity, undefined);
  assert.equal(s.store.contextOffer(), undefined);
  assert.equal((await s.store.enableContext(shown)).ok, false, 'the same press again does nothing');
  assert.equal(s.turnedOn(), 1);
});

test('a memory choice made elsewhere after the offer was shown is kept, and nothing is turned on', async t => {
  const s = await setup(t), shown = s.store.contextOffer();
  assert.ok(shown);
  s.choose({ version: 2, memoryOn: { codex: false }, absent: 'off' });
  assert.equal((await s.store.enableContext(shown)).ok, false);
  assert.equal(s.turnedOn(), 0);
  assert.deepEqual(s.settings().memoryOn, { codex: false });
});

test('removing an added AI turns its memory off through the real saver; if that is not saved, the AI stays', async t => {
  for (const mode of ['saved', 'write fails']) {
    const s = await setup(t);
    const ai = { id: 'own-12345678', name: 'Added', setup: { name: 'Added', url: 'https://example.invalid/v1' } };
    const local = new Map<string, unknown>([['crosscheck-own-ais', [{ id: ai.id, setup: ai.setup }]]]);
    Object.assign(s.store.plugin.app, {
      loadLocalStorage: (key: string) => local.get(key) ?? null,
      saveLocalStorage: (key: string, value: unknown) => { if (value === null) local.delete(key); else local.set(key, value); },
    });
    Object.assign(s.store, { own: [ai], runs: new Set(), views: new Map(), modelLists: new Map(), probes: new Map(), probe() {} });
    s.store.notes.beforeProvider = () => true;
    s.store.notes.touch = () => {};
    s.choose({ version: 2, memoryOn: { [ai.id]: true }, bound: { [ai.id]: 'demo-binding' }, absent: 'off' });
    if (mode === 'write fails') s.store.plugin.app.vault.adapter.write = async () => { throw new Error('disk'); };
    const removed = await s.store.removeOwn(ai.id);
    assert.equal(removed.ok, mode === 'saved', mode);
    assert.equal(s.settings().memoryOn[ai.id], mode !== 'saved', mode);
    assert.equal(s.store.own.length, mode === 'saved' ? 0 : 1, mode);
    if (mode === 'saved') assert.equal(s.settings().bound, undefined);
  }
});
