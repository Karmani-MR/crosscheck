// Opening the agents from elsewhere: with no agent named, a tab that is already open goes back to all of them.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const dir = mkdtempSync(path.join(tmpdir(), 'crosscheck-actions-agents-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));

// Only openAgents is run, so everything actions.ts imports is one empty stand-in.
const stub = `export class Events {} export class Notice {} export class MarkdownView {}
export class CrosscheckAgentsView { seen = []; go(place) { this.seen.push(place); } }
export class CrosscheckAssistantView {} export class CrosscheckPageView {} export class PagePicker {} export class PasteChatModal {}
export class Watch {} export const button = 0, tell = 0;
export const AGENTS_VIEW = 'agents', ASSISTANT_VIEW = 'assistant', LIST_VIEW = 'list', PAGE_VIEW = 'page';`;
const bundle = await build({
  stdin: { contents: "export { Actions } from './src/ui/actions'; export { CrosscheckAgentsView } from './src/ui/agents/view';", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false,
  plugins: [{ name: 'stand-in', setup(b) {
    b.onResolve({ filter: /.*/ }, a => a.importer.endsWith('actions.ts') || a.path === './src/ui/agents/view' ? { path: 'stub', namespace: 'stub' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stub, loader: 'js' }));
  } }],
});
writeFileSync(path.join(dir, 'code.mjs'), bundle.outputFiles[0]!.text);
const { Actions, CrosscheckAgentsView } = await import(pathToFileURL(path.join(dir, 'code.mjs')).href);

function app(already: boolean) {
  const view = new CrosscheckAgentsView(), leaf = { view, setViewState: async () => {} };
  const workspace = { getLeavesOfType: () => already ? [leaf] : [], getLeaf: () => leaf, revealLeaf: async () => {}, setActiveLeaf: () => {} };
  return { view, actions: new Actions({ app: { workspace } }, {}, {}) };
}

test('an open agents tab goes to all agents when no agent is named', async () => {
  const s = app(true);
  await s.actions.openAgents();
  assert.deepEqual(s.view.seen, [undefined]);
});

test('a named agent opens its thread, and a new tab is left where it starts', async () => {
  const open = app(true), fresh = app(false);
  await open.actions.openAgents('a1');
  await fresh.actions.openAgents();
  assert.deepEqual(open.view.seen, [{ kind: 'task', id: 'a1' }]);
  assert.deepEqual(fresh.view.seen, []);
});
