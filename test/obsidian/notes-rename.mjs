// What was left out of a chat stays out when notes and folders are renamed while nothing can be saved, also after a restart and Save again. All notes are made up.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'notes-rename-'));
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
const until = async (what, check) => { for (let i = 0; i < 100; i++) { if (await check()) return; await wait(100); } await o.shot('notes-rename-timeout'); throw new Error(`Timed out: ${what}`); };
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
await inPlugin((store, chat) => { if (!store.notes.setRemoved(chat, ['Shop/Thunder.md']).ok) throw new Error('not saved'); }, chat);
assert.doesNotMatch(await preview(chat), /MARK-THUNDER/);

const state = path.join(box, 'state');
const kept = path.dirname(path.join(state, readdirSync(state, { recursive: true }).find(name => path.basename(name) === 'notes.json')));
const moved = chat.replace(/[^/]+\.md$/, 'Kayak talk.md');
// Obsidian is closed while nothing can be saved yet. Were the folder writable again before that, any late
// save in the same session could write the pending choices, and the restart would prove nothing.
chmodSync(kept, 0o500);
try {
  for (const [from, to] of [['Shop', 'Store'], ['Store/Thunder.md', 'Store/Thunder prices.md'], [chat, moved]]) {
    await o.page.evaluate(([from, to]) => window.app.vault.rename(window.app.vault.getAbstractFileByPath(from), to), [from, to]);
    await wait(500);
  }
  await until('the plugin says it could not save', () => inPlugin(store => store.notes.get().pendingAis !== undefined));
  await o.close({ keep: true });
} finally { chmodSync(kept, 0o700); }
o = await open({ vault: demo, env });

const settings = await o.openSettings();
const retry = settings.getByRole('button', { name: 'Save again', exact: true });
await retry.waitFor({ state: 'visible' });
await retry.click();
await retry.waitFor({ state: 'hidden' });
await o.closeSettings();
assert.equal(await inPlugin(store => store.notes.permission('codex')), 'on');
const text = await preview(moved);
assert.match(text, /ALLOWED-PRICES/);
assert.doesNotMatch(text, /MARK-THUNDER/);
console.log('PASS', o.version, 'a left-out note stays out after its folder, its name and the chat were renamed while nothing could be saved');
await o.close();
