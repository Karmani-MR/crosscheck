// What the model box shows is the model that gets the question. The real Composer over the real store's settings,
// model list and recipient; building the text and sending it are stand-ins that record what they were given.
import assert from 'node:assert/strict';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { build } from 'esbuild';
// @ts-expect-error The stand-in page is plain JavaScript.
import { installPage } from '../fixtures/fake-page.mjs';

installPage();
// The stand-in page has no class of its own for a text field.
Object.assign(globalThis, { HTMLInputElement: class { static [Symbol.hasInstance](el: { tagName?: string }) { return el?.tagName === 'INPUT'; } } });
Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} } });
const root = path.resolve(import.meta.dirname, '../..');
const bundle = await build({
  stdin: { contents: `export { Composer } from './src/ui/composer';
    export { LiveStore } from './src/app/live-store';`, resolveDir: root },
  bundle: true, format: 'esm', platform: 'node', write: false,
  external: ['electron'],
  plugins: [{ name: 'obsidian', setup(b) {
    // The picker's stand-in, and the few names the store imports beside them.
    b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stand-in' }));
    b.onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({ resolveDir: root, contents: `export * from './test/ui/picker-stand-in.mjs';
      export class TFolder {} export class TextFileView {} export class FileSystemAdapter {}
      export const normalizePath = p => p; export const getLinkpath = p => p; export const parseYaml = () => ({});` }));
  } }],
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)});` },
});
const { Composer, LiveStore } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'));
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const open: any[] = [];
afterEach(() => { for (const composer of open.splice(0)) { composer.unload(); composer.el.remove(); } });

const LIST = [{ id: 'gpt-6.2-sol', name: 'sol' }, { id: 'gpt-6.2-mini', name: 'mini' }];
/** A store whose saved AI is Codex with the model sol, and whose model list arrives only when the test says so. */
function world(state = 'checking') {
  const local = new Map<string, unknown>([['cc-provider-codex', { model: 'gpt-6.2-sol' }]]);
  const file = { path: 'Chat.md', basename: 'Chat' };
  const app = {
    loadLocalStorage: (key: string) => structuredClone(local.get(key) ?? null),
    saveLocalStorage: (key: string, value: unknown) => { local.set(key, structuredClone(value)); },
    vault: { getFileByPath: () => file },
  };
  const previewed: string[] = [], sent: string[] = [];
  let list!: () => void;
  const loading = new Promise(resolve => { list = () => resolve(LIST); });
  const store: any = Object.assign(Object.create(LiveStore.prototype), {
    plugin: { app, manifest: { id: 'cc' }, saveData: async () => {} }, own: [], views: new Map(), listeners: new Set(), runs: new Set(), probes: new Map(),
    modelLists: new Map([['codex', { loading }]]), settings: { provider: 'codex' }, looked: true,
    refreshSnapshot(this: any) { this.snapshot = { providers: [...this.views.values()], settings: this.settings }; },
    preview: async (ask: { model: string }) => { previewed.push(ask.model); return { ok: true, value: { text: 'text', invisible: [], omittedTurns: 0 } }; },
    send: async (_ask: unknown, to: { model: string }) => { sent.push(to.model); return { ok: true, value: 't1' }; },
  });
  store.show(store.provider('codex'), state, '');
  store.refreshSnapshot();
  const host = { app, store, path: file.path, isReading: () => false, say() {}, voice: { asked: new WeakMap(), subscribe: () => () => {}, state: () => ({}), get: () => ({}) } };
  const draft: Record<string, any> = { question: '' };
  /** Another tab of the same chat shares its draft. Another chat has its own. */
  const tab = (of = draft) => {
    const composer = new Composer(host, file, of, () => {});
    document.body.appendChild(composer.el);
    composer.load();
    open.push(composer);
    return composer;
  };
  return {
    store, tab, previewed, sent,
    async list() { list(); await tick(); },
    async saved(model: string) { store.setProvider('codex', { model }); await tick(); },
  };
}
const box = (composer: any) => composer.modelBox.querySelector('[data-cc="model"]');
const fire = (el: any, type: string) => { for (const l of [...el.listeners]) if (l.type === type) l.run({ type }); };
async function pick(composer: any, value: string) { box(composer).value = value; fire(box(composer), 'change'); await tick(); }
/** Types and presses Send. Whatever leaves must be what the box of that tab showed at the press. */
async function send(it: ReturnType<typeof world>, composer: any, model: string) {
  composer.question.value = 'A question';
  fire(composer.question, 'input');
  await tick();
  assert.equal(box(composer).value, model, 'the model box');
  await composer.submit();
  assert.deepEqual(it.sent, [model], 'what was sent');
  assert.equal(it.previewed.at(-1), model, 'what the text was built for');
}

test('The model saved while the list is still being read is the one shown and sent', async () => {
  const it = world(), composer = it.tab();
  await it.saved('gpt-6.2-mini');
  await it.list();
  await send(it, composer, 'gpt-6.2-mini');
});

test('Leaving "Another model" empty goes back to the model saved since the list was read', async () => {
  const it = world(), composer = it.tab();
  await it.list();
  await it.saved('gpt-6.2-mini');
  await pick(composer, 'another model');
  fire(box(composer), 'blur');
  await tick();
  await send(it, composer, 'gpt-6.2-mini');
});

test('A typed model name is the one shown and sent', async () => {
  const it = world(), composer = it.tab();
  await it.saved('gpt-6.2-mini');
  await it.list();
  await pick(composer, 'another model');
  box(composer).value = ' my-model ';
  fire(box(composer), 'blur');
  await tick();
  await send(it, composer, 'my-model');
});

test('A second tab of the chat shows the saved model too, after a delayed list', async () => {
  const it = world(), first = it.tab(), second = it.tab();
  await it.saved('gpt-6.2-mini');
  await it.list();
  assert.equal(box(first).value, 'gpt-6.2-mini');
  await send(it, second, 'gpt-6.2-mini');
});

test('A model picked in one tab is shown in the other, also when it is the saved one already', async () => {
  const it = world(), first = it.tab(), second = it.tab();
  await it.list();
  await pick(first, 'gpt-6.2-sol');
  await it.saved('gpt-6.2-mini');
  await pick(first, 'gpt-6.2-mini');
  await send(it, second, 'gpt-6.2-mini');
});

test('A model picked in another chat, while this one\'s list is still being read, is the one shown and sent', async () => {
  const it = world(), other = it.tab(), composer = it.tab({ question: '' });
  // The other chat already has its list. This one's is still on the way.
  const slow = it.store.modelLists.get('codex');
  it.store.modelLists.set('codex', { loading: Promise.resolve(LIST), ready: LIST });
  other.modelsFor = '';
  other.drawProviders();
  await tick();
  it.store.modelLists.set('codex', slow);
  await pick(other, 'gpt-6.2-mini');
  await it.list();
  await send(it, composer, 'gpt-6.2-mini');
});

test('A box that does not show what would be sent stops the send', async () => {
  const it = world('answered'), composer = it.tab();
  await it.list();
  composer.question.value = 'A question';
  fire(composer.question, 'input');
  box(composer).value = 'gpt-6.2-mini';
  await composer.submit();
  assert.deepEqual(it.sent, []);
  assert.match(composer.error.textContent, /nothing was sent/);
  assert.equal(box(composer).value, 'gpt-6.2-sol');
});
