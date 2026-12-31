// A run that began with another agent's reply, after that reply can't be read any more. The real Agents view, on a stand-in page.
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
const codeDir = mkdtempSync(path.join(tmpdir(), 'crosscheck-passed-code-'));
test.after(() => rmSync(codeDir, { recursive: true, force: true }));
installPage();
const bundle = await build({
  stdin: { contents: `export { CrosscheckAgentsView } from './src/ui/agents/view';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, alias: { obsidian: path.join(root, 'test/ui/stand-in/obsidian.ts') },
});
const built = path.join(codeDir, 'code.mjs');
writeFileSync(built, bundle.outputFiles[0]!.text);
const { CrosscheckAgentsView } = await import(pathToFileURL(built).href);

const wait = (ms = 10) => new Promise(done => setTimeout(done, ms));
/** Longer than a button that just moved ignores a press. */
const rest = () => wait(750);
const opened: (() => void)[] = [];
test.afterEach(() => { for (const end of opened.splice(0)) end(); });

const run = (id: string, over: object) => ({ id, agentId: id, agent: id.toUpperCase(), task: '', model: '', startedAt: 0, state: 'done', message: '', reply: '', noteChanges: 'none', leftOut: false, took: [], handoff: null, activity: '', written: [], stopping: false, changes: [], ...over });

for (const [name, source] of [['is gone', ''], ['was changed', 'Other words.']]) {
  test(`A handed run whose source reply ${name} still says who passed it, and shows nothing in its place`, async t => {
    const runs = [run('a', { task: 'Look', reply: source }), run('b', { reply: 'Noted.', handoff: { run: 'a', agent: 'A', step: 1 }, message: 'The message of A that it was given cannot be read.' })];
    const agents = { get: () => ({ on: true, problem: '', historyProblems: [], ais: [{ id: 'codex', name: 'Codex', adds: '', where: '' }], seconds: 60, most: 3, agents: [], runs, handoffs: [] }), subscribe: () => () => {}, folders: () => [], notes: () => [], sentText: () => undefined };
    const app = { workspace: { on() {}, iterateAllLeaves() {}, getActiveViewOfType: () => null, getActiveFile: () => null }, vault: { on() {} } };
    const view = new CrosscheckAgentsView({ app }, agents, { tasks: new Map(), forms: new Map(), wishes: new Map() }, async () => [], () => {});
    const leaf = (document as any).body.createDiv({ cls: 'workspace-leaf' });
    leaf.append(view.containerEl);
    view.load();
    await view.onOpen();
    t.after(() => { view.unload(); leaf.remove(); });
    const turn = view.containerEl.querySelector('[data-turn="b"]') as any, asked = turn.querySelector('.crosscheck-asked');
    assert.notEqual(asked.style.display, 'none');
    assert.match(asked.querySelector('.crosscheck-asked-by').textContent, /A.*B/s);
    assert.equal(asked.querySelector('.crosscheck-bubble').style.display, 'none', 'no empty bubble');
    assert.match(turn.textContent, /The message of A that it was given cannot be read\./);
    assert.doesNotMatch(asked.textContent, /Other words/);
  });
}
