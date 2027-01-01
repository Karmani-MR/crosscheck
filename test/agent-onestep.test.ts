// One press on New agent, and the whole-vault tick: which AI the button names, and that nothing goes or is chosen by itself. The real page, form and drafter, on a stand-in page.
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

async function form(chat = 'codex', states: Record<string, string> = {}) {
  const state = { folders: ['Notes', 'PublicKayak'], denied: (_folder: string, _ai: string) => false, answer }, heard = new Set<() => void>(), models: Record<string, string> = {};
  const subscribe = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; }, tell = () => heard.forEach(f => f());
  const router = (url: string) => ownAi('own-00000001', { kind: 'online', name: 'Router', url, key: { env: 'KEY' } });
  const all = [codex, claude, router('https://one.example/v1')];
  const list = () => all.map(p => ({ ...p, state: states[p.id] ?? 'signed-in', message: '', signInCommand: 'sign in', modelUse: p.model, model: '', file: '' }));
  const agents = { get: () => ({ on: true, problem: '', historyProblems: [], ais: [{ id: 'codex', name: 'Codex', adds: '', where: '' }], seconds: 60, agents: [], runs: [], handoffs: [] }), subscribe, folders: () => [...state.folders], notes: () => [], holdForDraft: () => ({ ok: true, value: () => {} }) };
  const asked: { to: string; prompt: string }[] = [];
  const drafter = new AgentDrafter({
    mayName: (folder: string, ai: string) => !state.denied(folder, ai), watchNames: () => () => true,
    ai: (id: string) => { const provider = all.find(p => p.id === id); return provider && { provider, model: provider.model === 'needed' ? models[id] ?? 'first-model' : '' }; },
    ask: async (input: { provider: { id: string }; prompt: string }) => { asked.push({ to: input.provider.id, prompt: input.prompt }); return { status: 'answered', text: state.answer }; },
    explain: () => '', closed: () => false, runs: agents,
  });
  const help = { drafter, voice: { step: 'idle', subscribe, speaker: { stop() {} }, cancel() {} }, store: { get: () => ({ providers: list(), settings: { provider: chat } }), subscribe, checkProvider: async () => {}, models: async () => [] } };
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
    state, models, tell, set, names, ask, held, found, fire, asked, states,
    button: () => found('[data-action="ask-draft"]').textContent as string,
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

test('A chat AI that cannot write drafts gives way to a ready one, named on the button, and nothing is sent by itself', async () => {
  const f = await form('perplexity', { codex: 'signed-out' });
  f.set('wish', 'Summarize my week');
  assert.equal(f.button(), 'Create with Claude');
  await rest();
  assert.equal(f.asked.length, 0);
  assert.equal((await f.ask('Summarize my week')).to, 'claude');
});

test('A signed-out chat AI gives way too, and the AI shown stays when the chat AI starts working', async () => {
  const f = await form('codex', { codex: 'signed-out' });
  f.set('wish', 'Summarize my week');
  assert.equal(f.button(), 'Create with Claude');
  f.states.codex = 'signed-in'; f.states.claude = 'signed-out';
  f.tell();
  assert.equal(f.button(), 'Create with Claude', 'it does not change under a button he has read');
});

test('A working chat AI that later signs out is not replaced', async () => {
  const f = await form();
  f.set('wish', 'Summarize my week');
  assert.equal(f.button(), 'Create with Codex');
  f.states.codex = 'signed-out';
  f.tell();
  assert.equal(f.button(), 'Create with Codex');
});

test('The whole vault is one tick, never ticked for him, and starts as read only', async () => {
  const f = await form(), tick = f.found('[data-field="whole-vault"]');
  assert.ok(!tick.checked);
  tick.checked = true; f.fire(tick, 'change');
  const rows = f.found('.crosscheck-folders').textContent as string;
  assert.match(rows, /Whole vault \(all folders\)/);
  assert.equal(f.found('.crosscheck-folders select').value, 'read');
  tick.checked = false; f.fire(tick, 'change');
  assert.ok(!(f.found('.crosscheck-folders').textContent as string).includes('Whole vault'));
});

test('A press with the exact text closed sends nothing; it opens the text, and the next press sends exactly that', async () => {
  const f = await form(), show = f.found('[data-action="show-draft-text"]');
  f.set('wish', 'Summarize my week');
  if (show.getAttribute('aria-expanded') === 'true') show.click();
  await rest();
  f.found('[data-action="ask-draft"]').click();
  await wait();
  assert.equal(f.asked.length, 0);
  assert.equal(show.getAttribute('aria-expanded'), 'true');
  const shown = f.found('.crosscheck-exact-text').textContent;
  assert.equal((await f.ask('Summarize my week')).prompt, shown);
});

test('A press sends nothing while the open text has not been on screen', async () => {
  const f = await form(), page = document as any, shownAt = page.elementFromPoint;
  f.set('wish', 'Summarize my week');
  page.elementFromPoint = () => null;
  for (let press = 0; press < 3; press++) {
    await rest();
    f.found('[data-action="ask-draft"]').click();
    await wait();
  }
  assert.equal(f.asked.length, 0);
  page.elementFromPoint = shownAt;
  assert.ok((await f.ask('Summarize my week')).prompt.includes('Summarize my week'));
});
