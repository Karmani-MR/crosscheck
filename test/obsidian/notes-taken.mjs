// What was switched off while nothing could be saved stays off, also when the old file returns later. All notes are made up.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

// With "excluded", a note is also excluded then, and the question about exclusions offers to keep it.
const excluded = process.argv[2] === 'excluded';
const box = mkdtempSync(path.join(tmpdir(), 'notes-taken-'));
writeFileSync(path.join(box, 'script.json'), JSON.stringify({ mode: 'none' }));
const env = { FAKE_TOOL_SCRIPT: path.join(box, 'script.json'), FAKE_TOOL_LOG: path.join(box, 'log'), XDG_STATE_HOME: path.join(box, 'state') };
const NOTES = {
  'Shop/Thunder.md': '# Thunder\n\nA kayak tour is cancelled without cost when there is thunder. MARK-THUNDER',
  'Prices.md': '# Prices\n\nThe cost of a kayak tour for two is 48, also after thunder. ALLOWED-PRICES',
};
const demo = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
cpSync(path.join(root, 'test/obsidian/vault'), demo, { recursive: true });
const dir = path.join(demo, '.obsidian/plugins', manifest.id);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'data.json'), '{}');
let o = await open({ vault: demo, env });
const inPlugin = (work, arg) => o.page.evaluate(([id, source, arg]) => (0, eval)(`(${source})`)(window.app.plugins.plugins[id].store, arg), [manifest.id, String(work), arg]);
const until = async (what, check) => { for (let i = 0; i < 100; i++) { if (await check()) return; await wait(100); } await o.shot('notes-taken-timeout'); throw new Error(`Timed out: ${what}`); };
for (const [name, text] of Object.entries(NOTES)) { mkdirSync(path.join(demo, path.dirname(name)), { recursive: true }); writeFileSync(path.join(demo, name), text); }
await until('Obsidian lists the notes', () => o.page.evaluate(names => names.every(name => window.app.vault.getAbstractFileByPath(name)), Object.keys(NOTES)));
await inPlugin((store, file) => store.setProvider('codex', { file }), path.join(root, 'test/fixtures/fake-tool.mjs'));
const chat = await inPlugin(async store => (await store.createPage({ title: 'Kayak shop', goal: 'Open in April.' })).value);

const cc = name => o.page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`);
/** The text that would go with a question in this chat. */
const preview = async page => {
  await o.page.evaluate(async page => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: page } }); }, page);
  await wait(1500);
  await cc('provider').selectOption('codex');
  await cc('question').fill('');
  await cc('question').click();
  await cc('question').pressSequentially('What does the kayak tour cost when there is thunder?', { delay: 5 });
  await until('notes are there', async () => (await cc('context').locator('li[data-state="included"]').count()) > 0);
  await wait(800);
  if (!await cc('packet').isVisible()) await cc('preview').click();
  await until('the text is there', async () => (await cc('packet').inputValue()).includes('<notes-'));
  return cc('packet').inputValue();
};

await inPlugin(store => { if (!store.notes.choose({ scope: 'whole' }).ok || !store.notes.allow('codex', true).ok) throw new Error('not saved'); });
assert.match(await preview(chat), /MARK-THUNDER/);

const state = path.join(box, 'state');
const kept = path.dirname(path.join(state, readdirSync(state, { recursive: true }).find(name => path.basename(name) === 'notes.json')));
const file = path.join(kept, 'notes.json');
// Codex is switched off while the settings folder is read-only, and Obsidian is closed like that.
chmodSync(kept, 0o500);
try {
  await inPlugin(store => { store.notes.allow('codex', false); });
  if (excluded) await inPlugin(store => { store.notes.choose({ excluded: ['Prices.md'] }); });
  await until('the plugin says it could not save', () => inPlugin(store => store.notes.get().pendingAis !== undefined));
  await o.close({ keep: true });
} finally { chmodSync(kept, 0o700); }
renameSync(file, `${file}.aside`);
o = await open({ vault: demo, env });

let settings = await o.openSettings();
const retry = settings.getByRole('button', { name: 'Save again', exact: true });
await retry.waitFor({ state: 'visible' });
await retry.click();
await retry.waitFor({ state: 'hidden' });
const none = settings.getByRole('button', { name: excluded ? 'Keep these exclusions' : 'I have no exclusions', exact: true });
if (excluded) await o.shot('notes-kept-exclusions', settings);
await none.click();
await none.waitFor({ state: 'hidden' });
if (excluded) assert.deepEqual(await inPlugin(store => store.notes.get().choice.excluded), ['Prices.md']);
await o.closeSettings();
assert.notEqual(await inPlugin(store => store.notes.permission('codex')), 'on');
await o.close({ keep: true });

// The old choices, with Codex still on, come back. What was taken away stays taken away.
rmSync(file, { force: true });
renameSync(`${file}.aside`, file);
o = await open({ vault: demo, env });
assert.notEqual(await inPlugin(store => store.notes.permission('codex')), 'on');
await o.page.evaluate(async page => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: page } }); }, chat);
await wait(1500);
await cc('provider').selectOption('codex');
await cc('question').click();
await cc('question').pressSequentially('What does the kayak tour cost when there is thunder?', { delay: 5 });
await wait(2500);
if (await cc('preview').isVisible() && !await cc('packet').isVisible()) await cc('preview').click();
await wait(1000);
if (await cc('packet').isVisible()) assert.doesNotMatch(await cc('packet').inputValue(), /MARK-THUNDER|ALLOWED-PRICES/);
assert.equal(await cc('context').locator('li[data-state="included"]').count(), 0);
console.log('PASS', o.version, 'Codex switched off while nothing could be saved stays off after Save again, answering the question about exclusions and the return of the old file');
await o.close();
