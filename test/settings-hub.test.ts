// The settings tab on a stand-in page: the agents in one place, the folded exclusions, and nothing changed by looking.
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
const dir = mkdtempSync(path.join(tmpdir(), 'crosscheck-settings-hub-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
installPage();
const bundle = await build({
  stdin: { contents: "export { CrosscheckSettings } from './src/ui/settings';", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, alias: { obsidian: path.join(root, 'test/ui/stand-in/settings.ts') },
});
writeFileSync(path.join(dir, 'code.mjs'), bundle.outputFiles[0]!.text);
const { CrosscheckSettings } = await import(pathToFileURL(path.join(dir, 'code.mjs')).href);

function show(on: boolean, excluded: string[] = [], cleared = '') {
  const changes: string[] = [], opened: (string | undefined)[] = [], heard = new Set<() => void>();
  const subscribe = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
  const view = {
    on, problem: '', historyProblems: [], runs: [{ id: 'r1', agentId: 'a1', state: 'done', changes: [{ state: 'held' }, { state: 'applied' }] }],
    agents: [{ id: 'a1', name: 'Guide', job: 'Compare routes', enabled: true, problem: '' }, { id: 'a2', name: 'Filer', job: 'Sort notes', enabled: false, problem: '' }],
  };
  const agents = { get: () => view, subscribe, turnOn: () => { changes.push('turnOn'); return { ok: true }; } };
  const store = { get: () => ({ providers: [], settings: { folder: 'Chats', answers: 'Answers', taskFolder: '' } }), subscribe, keysAreSafe: false,
    setSettings: () => changes.push('setSettings'), setProvider: () => changes.push('setProvider') };
  const notes = {
    get: () => ({ choice: { scope: '', folders: [], excluded, chats: false, leftOut: false }, always: [], problem: '', ready: true, cut: false, guarded: [], cleared }),
    questions: () => [], subscribe, name: () => '', setName: () => changes.push('setName'), choose: () => changes.push('choose'), allow: () => changes.push('allow'), never: () => '', permission: () => 'off',
  };
  const tab = new CrosscheckSettings({}, {}, store, agents, notes, (id?: string) => opened.push(id));
  tab.display();
  const all = (selector: string) => [...tab.containerEl.querySelectorAll(selector)] as any[];
  return { tab, all, changes, opened, view, tell: () => heard.forEach(f => f()) };
}

test('every agent is listed with its state, and opening one changes nothing', () => {
  const s = show(true);
  assert.deepEqual(s.all('[data-agent]').map(el => el.children[0].textContent + ': ' + el.children[1].textContent),
    ['Guide: Needs you 1. Compare routes', 'Filer: Turned off. Sort notes']);
  const buttons = s.all('[data-agents="list"] button');
  for (const button of buttons) button.click();
  assert.deepEqual(s.opened, [undefined, 'a1', 'a2']);
  s.view.agents.pop(); s.tell();
  assert.equal(s.all('[data-agent]').length, 1);
  s.tab.hide();
  assert.deepEqual(s.changes, []);
});

test('turned off, only the switch and its warning are shown', () => {
  const s = show(false);
  assert.equal(s.all('[data-agents="list"] button').length, 0);
  assert.match(s.tab.containerEl.textContent, /Off unless you turn it on.*Use a separate vault that is not synced, and keep a copy of it\./);
});

test('exclusions start folded, say how many there are, and folding saves nothing', () => {
  const s = show(false, ['Private']), [fold] = s.all('[data-cc="notes-optional"]');
  assert.equal(fold.open, false);
  assert.match(fold.children[0].textContent, /optional.*1 excluded$/);
  fold.open = true; fold.open = false;
  s.tab.hide();
  assert.deepEqual(s.changes, []);
});

test('a half-typed exclusion is not folded away when the settings are opened again', () => {
  const s = show(false), field = () => s.all('[data-key="exclude"] input')[0];
  field().value = 'Priv';
  for (const l of field().listeners) if (l.type === 'input') l.run({});
  s.tab.hide();
  s.tab.display();
  const [fold] = s.all('[data-cc="notes-optional"]');
  assert.equal(fold.open, true);
  assert.match(fold.children[0].textContent, /typed text is not excluded yet/);
  s.tab.hide();
  assert.deepEqual(s.changes, []);
});

test('"Never use" starts closed with nothing excluded, too', () => {
  const s = show(false), [fold] = s.all('[data-cc="notes-optional"]');
  assert.match(fold.textContent, /Never use/);
  assert.equal(!!fold.open, false);
});

test('"I have no exclusions" opens the folded field when something is typed in it, and confirms nothing', () => {
  const s = show(false, [], 'old-choices.json'), [fold] = s.all('[data-cc="notes-optional"]');
  const field = s.all('[data-key="exclude"] input')[0];
  field.value = 'Priv';
  for (const l of field.listeners) if (l.type === 'input') l.run({});
  fold.open = false;
  const button = s.all('button').find(b => b.textContent === 'I have no exclusions');
  assert.ok(button);
  button.click();
  assert.equal(fold.open, true);
  assert.deepEqual(s.changes, []);
});
