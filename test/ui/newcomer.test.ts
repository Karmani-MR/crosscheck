import assert from 'node:assert/strict';
import path from 'node:path';
import test, { afterEach } from 'node:test';
import { build } from 'esbuild';
// @ts-expect-error The stand-in page is plain JavaScript.
import { installPage } from '../fixtures/fake-page.mjs';

installPage();
Object.assign(globalThis, { ResizeObserver: class { observe() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} } });
const root = path.resolve(import.meta.dirname, '../..');
const bundle = await build({
  stdin: { contents: `export { Composer } from './src/ui/composer';
    export { modelOptions } from './src/ui/model-menu';
    export { FakeStore } from './test/ui/fake-store';`, resolveDir: root },
  bundle: true, format: 'esm', platform: 'node', write: false,
  alias: { obsidian: path.join(root, 'test/ui/picker-stand-in.mjs') },
});
const { Composer, FakeStore, modelOptions } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'));
const open: { unload(): void }[] = [];
afterEach(() => { for (const composer of open.splice(0)) composer.unload(); });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** A new chat in a vault where no AI was ever chosen, with each AI in the state given. */
async function chat(states: Record<string, string>, { chosen = '', draft = { question: '' } as Record<string, any>, turns = [] as unknown[] } = {}) {
  const app = { workspace: { onLayoutReady() {} }, vault: { getFileByPath: () => null } };
  const store = new FakeStore(app);
  store.settings = { ...store.settings, provider: chosen };
  const set = (id: string, state: string) => store.provider(id, { state });
  for (const [id, state] of Object.entries(states)) set(id, state);
  // The composer's own drawing, without the tab around it.
  const composer = new Composer({ app, store, path: 'New chat.md', isReading: () => false, say() {}, voice: { asked: new WeakMap(), subscribe: () => () => {}, state: () => ({}), get: () => ({}) } }, null, draft, () => {});
  composer.load();
  open.push(composer);
  composer.set({ path: 'New chat.md', status: 'ready', why: '', run: null, page: { title: 'Chat', goal: '', sample: false, decisions: [], questions: [], next: [], turns } });
  await tick();
  const el = composer.el as HTMLElement;
  return {
    store, composer, draft, el, set: async (id: string, state: string) => { set(id, state); await tick(); },
    type(text: string) { composer.question.value = draft.question = text; composer.drawSend(); },
    /** The name on screen, checked against who would really receive the text. */
    to(id: string) {
      assert.equal(composer.provider.value, id, 'the list');
      assert.equal(composer.ask().provider, id, 'who receives it');
      const name = store.get().providers.find((p: { id: string }) => p.id === id).name;
      assert.equal(composer.send.querySelectorAll('span').at(-1).textContent, `Send to ${name}`);
    },
    async add() { store.saveOwn({ id: 'own-00000001', name: 'Router', kind: 'online', url: 'https://example.invalid/v1', model: 'm' }); await tick(); },
    link: () => el.querySelector('[data-cc="add-ai"]'),
  };
}
const NONE = { perplexity: 'missing', codex: 'missing', claude: 'signed-out' };

test('A fresh vault starts with the AI that is ready, not one that is not found', async () => {
  const it = await chat({ perplexity: 'missing', codex: 'unknown' });
  it.to('codex');
  assert.equal(it.link(), null);
});

test('While AIs are being looked at, the start follows what turns out to be ready', async () => {
  const it = await chat({ perplexity: 'checking', codex: 'checking', claude: 'checking' });
  await it.set('perplexity', 'missing');
  await it.set('claude', 'signed-in');
  await it.set('codex', 'missing');
  it.to('claude');
});

test('With none ready there is a way to Settings, and a new AI takes over the empty chat', async () => {
  const it = await chat(NONE);
  it.to('perplexity');
  assert.equal(it.link()!.textContent, 'Add an AI');
  await it.add();
  it.to('own-00000001');
  assert.equal(it.link(), null);
});

test('A chosen AI that cannot answer stays while no other one is ready', async () => {
  const it = await chat({ perplexity: 'missing', codex: 'missing' }, { chosen: 'perplexity' });
  it.to('perplexity');
  await it.add();
  it.to('perplexity');
});

test('An empty chat opens on a ready AI rather than on a chosen one that cannot answer', async () => {
  const it = await chat({ perplexity: 'signed-out', codex: 'answered' }, { chosen: 'perplexity' });
  it.to('codex');
});

test('A chat with history keeps the chosen AI even if it cannot answer', async () => {
  const it = await chat({ perplexity: 'missing', codex: 'answered' }, { chosen: 'perplexity', turns: [{}] });
  it.to('perplexity');
});

test('A chat with a draft keeps its AI when another becomes ready, also if nobody chose it', async () => {
  const it = await chat(NONE);
  it.type('A half-typed question');
  await it.add();
  await it.set('codex', 'answered');
  it.to('perplexity');
});

test('Typing while the AIs are being looked at keeps the one on screen', async () => {
  const it = await chat({ perplexity: 'checking', codex: 'checking', claude: 'checking' });
  it.type('Early');
  await it.set('perplexity', 'missing');
  await it.set('codex', 'answered');
  it.to('perplexity');
});

test('A draft taken out again frees a chat whose AI cannot answer', async () => {
  const it = await chat(NONE);
  it.type('Something');
  it.type('');
  await it.add();
  it.to('own-00000001');
});

test('The Organize offer after Send never brings back a question he edited out of the text, or an unreadable one', async () => {
  const asked = 'organize my notes', offered = async (turn: Record<string, unknown>) => {
    const it = await chat(NONE, { turns: [turn] });
    (it.store as any).organizing = {};
    (it.composer as any).changed();
    return it.el.querySelector<HTMLElement>('[data-cc="organize-offer"]')!.style.display !== 'none' && !!it.el.querySelector('[data-cc="organize-offer-open"]');
  };
  assert.equal(await offered({ question: asked }), true);
  assert.equal(await offered({ question: `${asked}\n\n(The text was edited before it was sent.)` }), true);
  assert.equal(await offered({ question: `${asked}\n\n(The text was edited before it was sent, and this question was not in it.)` }), false);
  assert.equal(await offered({ question: asked, damaged: true }), false);
  assert.equal(await offered({ question: asked, missing: true }), false);
});

test('A chat with history is not switched', async () => {
  const it = await chat(NONE, { turns: [{}] });
  await it.add();
  it.to('perplexity');
});

test('A removed AI takes its model with it, and the chat says who it would go to now', async () => {
  const it = await chat(NONE);
  await it.add();
  it.type('A question for Router');
  it.to('own-00000001');
  it.store.removeOwn('own-00000001');
  await tick();
  const to = it.composer.provider.value;
  it.to(to);
  assert.notEqual(it.composer.ask().model, 'm');
  assert.match(it.composer.error.textContent, /was removed\. It would now go to/);
});

test('An AI picked in the list stays, and is the one that receives the text', async () => {
  const it = await chat({ perplexity: 'missing', codex: 'answered' });
  it.composer.provider.value = 'perplexity';
  for (const l of it.composer.provider.listeners) if (l.type === 'change') l.run();
  await it.add();
  await tick();
  it.to('perplexity');
});

test('The closed model box says only "Default model"; the explanation is in the open list', () => {
  const menu = document.createElement('select') as any;
  menu.empty = () => { menu.textContent = ''; };
  modelOptions(menu, [{ id: '', name: 'Default model', note: 'Default: exact version shown after the answer' }], 'x');
  const [first, note] = menu.querySelectorAll('option');
  assert.equal(first.textContent, 'Default model');
  assert.equal(note.textContent, 'Default: exact version shown after the answer');
  assert.ok(note.hasAttribute('disabled'));
});
