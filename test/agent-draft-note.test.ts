// The note an AI wrote goes back to that AI only: the same place and the same model. The real agents page, New Agent form and drafter, on a stand-in page.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
// @ts-expect-error The stand-in page is plain JavaScript.
import { installPage } from './fixtures/fake-page.mjs';

const root = path.resolve(import.meta.dirname, '..');
const codeDir = mkdtempSync(path.join(tmpdir(), 'crosscheck-note-code-'));
test.after(() => rmSync(codeDir, { recursive: true, force: true }));
installPage();
const bundle = await build({
  stdin: { contents: `export { CrosscheckAgentsView } from './src/ui/agents/view'; export { AgentDrafter } from './src/app/agent-drafter';
    export { codex } from './src/providers/codex'; export { claude } from './src/providers/claude'; export { ownAi } from './src/providers/own';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, alias: { obsidian: path.join(root, 'test/ui/stand-in/obsidian.ts') },
});
const built = path.join(codeDir, 'code.mjs');
writeFileSync(built, bundle.outputFiles[0]!.text);
const { CrosscheckAgentsView, AgentDrafter, codex, claude, ownAi } = await import(pathToFileURL(built).href);

const wait = (ms = 10) => new Promise(done => setTimeout(done, ms));
/** Longer than a button that just moved ignores a press. */
const rest = () => wait(750);
const opened: (() => void)[] = [];
test.afterEach(() => { for (const end of opened.splice(0)) end(); });

const NOTE = 'Consider PublicKayak for the dates.';
const answer = JSON.stringify({ name: 'Guide', job: 'Compare routes', instructions: '- Check the routes.', note: NOTE, suggestedFolders: [] });

async function form() {
  const state = { folders: ['Notes', 'PublicKayak'], denied: (_folder: string, _ai: string) => false, answer }, heard = new Set<() => void>(), models: Record<string, string> = {};
  const subscribe = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; }, tell = () => heard.forEach(f => f());
  const router = (url: string) => ownAi('own-00000001', { kind: 'online', name: 'Router', url, key: { env: 'KEY' } });
  const all = [codex, claude, router('https://one.example/v1')];
  const list = () => all.map(p => ({ ...p, state: 'signed-in', message: '', signInCommand: 'sign in', modelUse: p.model, model: '', file: '' }));
  const agents = { get: () => ({ on: true, problem: '', historyProblems: [], ais: [{ id: 'codex', name: 'Codex', adds: '', where: '' }], seconds: 60, agents: [], runs: [], handoffs: [] }), subscribe, folders: () => [...state.folders], notes: () => [], holdForDraft: () => ({ ok: true, value: () => {} }) };
  const asked: { to: string; prompt: string }[] = [];
  const drafter = new AgentDrafter({
    mayName: (folder: string, ai: string) => !state.denied(folder, ai), watchNames: () => () => true,
    ai: (id: string) => { const provider = all.find(p => p.id === id); return provider && { provider, model: provider.model === 'needed' ? models[id] ?? 'first-model' : '' }; },
    ask: async (input: { provider: { id: string }; prompt: string }) => { asked.push({ to: input.provider.id, prompt: input.prompt }); return { status: 'answered', text: state.answer }; },
    explain: () => '', closed: () => false, runs: agents,
  });
  const help = { drafter, voice: { step: 'idle', subscribe, speaker: { stop() {} }, cancel() {} }, store: { get: () => ({ providers: list(), settings: { provider: 'codex' } }), subscribe, checkProvider: async () => {}, models: async () => [] } };
  const app = { workspace: { on() {}, iterateAllLeaves() {}, getActiveViewOfType: () => null, getActiveFile: () => null }, vault: { on() {} } };
  const view = new CrosscheckAgentsView({ app }, agents, { tasks: new Map(), forms: new Map(), wishes: new Map() }, async () => [], () => {}, help);
  const leaf = (document as any).body.createDiv({ cls: 'workspace-leaf' });
  leaf.append(view.containerEl);
  view.load();
  await view.onOpen();
  view.go({ kind: 'new', id: '' });
  opened.push(() => { view.unload(); leaf.remove(); });
  const found = (selector: string) => view.containerEl.querySelector(selector) as any;
  const fire = (el: any, type: string) => { for (const l of el.listeners) if (l.type === type) l.run({ target: el }); };
  const set = (field: string, value: string) => { const el = found(`[data-field="${field}"]`); el.value = value; fire(el, field === 'wish' ? 'input' : 'change'); };
  const names = (on: boolean) => { const el = found('[data-field="folder-names"]'); el.checked = on; fire(el, 'change'); };
  // The stand-in lays nothing out, so what is not hidden counts as in view: the point asked about is in the exact-text box.
  (document as any).elementFromPoint = () => found('.crosscheck-exact-text');
  /** Create sends only text he could see, so these presses are made with the exact text open. */
  const open = () => { const show = found('[data-action="show-draft-text"]'); if (show.getAttribute('aria-expanded') !== 'true') show.click(); };
  const ask = async (words: string) => {
    set('wish', words);
    open();
    await rest();
    const before = asked.length, shown = found('.crosscheck-exact-text').textContent;
    found('[data-action="ask-draft"]').click();
    for (let i = 0; i < 100 && asked.length === before; i++) await wait();
    assert.equal(asked.length, before + 1, found('.crosscheck-describe').textContent);
    assert.equal(asked.at(-1)!.prompt, shown, 'what was on screen is what went');
    await wait();
    return asked.at(-1)!;
  };
  /** A press that must send nothing: what would go out is not what was on screen. */
  const held = async (words: string) => {
    set('wish', words);
    open();
    await rest();
    const before = asked.length;
    found('[data-action="ask-draft"]').click();
    await wait();
    assert.equal(asked.length, before);
  };
  return {
    state, models, tell, set, names, ask, held,
    move() { all[2] = router('https://two.example/v1'); tell(); },
    said: () => found('.crosscheck-describe-sent').textContent as string,
    // The exact text is only kept up to date while it is open.
    exact: () => {
      const show = found('[data-action="show-draft-text"]');
      if (show.getAttribute('aria-expanded') !== 'true') show.click();
      return found('.crosscheck-exact-text').textContent as string;
    },
  };
}

async function first(ai = 'codex') {
  const f = await form();
  f.set('draft-ai', ai);
  f.names(true);
  await f.ask('First wish');
  return f;
}

test('Control: the AI that wrote the note gets it back', async () => {
  const f = await first();
  f.set('wish', 'Shorter');
  assert.match(f.said(), /your last message with the note it got/);
  const sent = await f.ask('Shorter');
  assert.equal(sent.to, 'codex');
  assert.ok(sent.prompt.includes(NOTE));
});

test('Another AI does not get the note, though the folder it names was renamed and the names box was switched off and on', async () => {
  const f = await first();
  f.state.folders = ['MovingKayak', 'Notes']; f.tell();
  f.set('draft-ai', 'claude');
  f.names(false); f.names(true);
  f.set('wish', 'Shorten it');
  assert.ok(!f.exact().includes('PublicKayak'), f.exact());
  assert.doesNotMatch(f.said(), /with the note it got/);
  assert.match(f.said(), /Not sent: .*the note you got for your last message/);
  const sent = await f.ask('Shorten it');
  assert.equal(sent.to, 'claude');
  assert.ok(!sent.prompt.includes(NOTE));
  assert.ok(!sent.prompt.includes('PublicKayak'), sent.prompt);
  assert.ok(sent.prompt.includes('"MovingKayak"'));
  assert.ok(sent.prompt.includes('"user": "First wish"'), 'the user\'s own words still go along');
});

test('Another AI does not get the note when nothing was renamed', async () => {
  const f = await first();
  f.set('draft-ai', 'claude');
  assert.ok(!(await f.ask('Shorten it')).prompt.includes(NOTE));
});

test('The note is there again when the user goes back to the AI that wrote it', async () => {
  const f = await first();
  f.set('draft-ai', 'claude');
  assert.ok(!f.exact().includes(NOTE));
  f.set('draft-ai', 'codex');
  assert.ok((await f.ask('Shorten it')).prompt.includes(NOTE));
});

for (const [what, change] of [['model', (f: Awaited<ReturnType<typeof form>>) => { f.models['own-00000001'] = 'second-model'; f.tell(); }], ['address', (f: Awaited<ReturnType<typeof form>>) => f.move()]] as const) {
  test(`The same added AI with another ${what} does not get the note`, async () => {
    const f = await first('own-00000001');
    f.set('wish', 'Shorter');
    assert.ok(f.exact().includes(NOTE), 'as it was, it gets the note');
    change(f);
    assert.ok(!f.exact().includes(NOTE));
    // The first press after such a change sends nothing.
    await rest();
    assert.ok(!(await f.ask('Shorten it')).prompt.includes(NOTE));
  });
}

for (const [what, folders] of [['renamed', ['MovingKayak', 'Notes']], ['taken off the list', ['Notes']], ['renamed with a number in front', ['01 PublicKayak', 'Notes']], ['moved into another folder', ['Trips/PublicKayak', 'Notes']]] as const) {
  test(`The AI that wrote the note does not get it once a folder it was given is ${what}`, async () => {
    const f = await first();
    f.state.folders = [...folders]; f.tell();
    await f.held('Shorten it');
    assert.ok(!f.exact().includes(NOTE), f.exact());
    assert.doesNotMatch(f.said(), /with the note it got/);
    assert.match(f.said(), /Not sent: .*the note you got for your last message/);
    assert.ok(!(await f.ask('Shorten it')).prompt.includes(NOTE));
  });
}

test('Another folder that ends in the same name does not stand in for the one that is gone', async () => {
  const f = await form();
  f.state.folders = ['Notes', 'PublicKayak', 'Trips/PublicKayak']; f.tell();
  f.set('draft-ai', 'codex');
  f.names(true);
  await f.ask('First wish');
  f.state.folders = ['Notes', 'Trips/PublicKayak']; f.tell();
  await f.held('Shorten it');
  assert.ok(!f.exact().includes(NOTE), f.exact());
});

test('A short name the AI itself put into the form does not take the note away', async () => {
  const f = await form();
  f.state.folders = ['Notes', 'Shop/01 Prices']; f.tell();
  f.state.answer = JSON.stringify({ name: 'Guide', job: 'Compare Prices', instructions: '- Check the routes.', note: NOTE, suggestedFolders: [] });
  f.set('draft-ai', 'codex');
  f.names(true);
  await f.ask('First wish');
  assert.ok((await f.ask('Shorten it')).prompt.includes(NOTE));
});

test('A new folder does not take the note away from the AI that wrote it', async () => {
  const f = await first();
  f.state.folders = [...f.state.folders, 'Recipes']; f.tell();
  await f.held('Shorten it');
  assert.ok((await f.ask('Shorten it')).prompt.includes(NOTE));
});

test('An AI that may have no folder names does not get the note another wrote', async () => {
  const f = await form();
  f.state.denied = (_folder, ai) => ai === 'claude';
  f.names(true);
  await f.ask('First wish');
  f.set('draft-ai', 'claude');
  f.set('wish', 'Shorter');
  assert.ok(!f.exact().includes('PublicKayak'), f.exact());
  await rest();
  assert.ok(!(await f.ask('Shorten it')).prompt.includes('PublicKayak'));
});

test('The AI that wrote the note does not get it once it may no longer have a folder it names', async () => {
  const f = await first();
  f.state.denied = folder => folder === 'PublicKayak'; f.tell();
  f.set('wish', 'Shorter');
  assert.ok(!f.exact().includes('PublicKayak'), f.exact());
  await rest();
  assert.ok(!(await f.ask('Shorten it')).prompt.includes('PublicKayak'));
});
