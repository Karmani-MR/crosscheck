// What was taken away stays taken away, also where only the file can be written and when an older file returns. All notes are made up.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

// With "excluded", a note is also excluded then, and the question about exclusions offers to keep it.
// "storage": Obsidian's local storage refuses every write. "renamed": only the old name of a renamed note is put back.
// "moved": an excluded folder is renamed, which saves cleanly and so does not change his list.
const mode = process.argv[2];
assert.ok(['storage', 'renamed', 'moved'].includes(mode));
const box = mkdtempSync(path.join(tmpdir(), 'notes-back-'));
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
const until = async (what, check) => { for (let i = 0; i < 100; i++) { if (await check()) return; await wait(100); } await o.shot('notes-back-timeout'); throw new Error(`Timed out: ${what}`); };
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
const older = readFileSync(file, 'utf8');

if (mode === 'storage') {
  await inPlugin(store => {
    const real = window.app.saveLocalStorage;
    window.app.saveLocalStorage = () => { throw new Error('No room.'); };
    try { store.notes.allow('codex', false); } finally { window.app.saveLocalStorage = real; }
  });
  const held = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([held.scope, held.ais], ['off', {}], 'the file itself is closed');
  await o.close({ keep: true });
  o = await open({ vault: demo, env });
  assert.notEqual(await inPlugin(store => store.notes.permission('codex')), 'on');
  console.log('PASS', o.version, 'Codex switched off while local storage refused every write stays off after a restart');
} else if (mode === 'moved') {
  await inPlugin(store => { if (!store.notes.choose({ excluded: ['Shop/'] }).ok) throw new Error('not saved'); });
  await o.page.evaluate(() => window.app.vault.rename(window.app.vault.getAbstractFileByPath('Shop'), 'Store'));
  await wait(2000);
  assert.deepEqual(await inPlugin(store => store.notes.get().choice.excluded), ['Shop/']);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).excluded, ['Shop/']);
  // He is asked instead, and no notes are used until he answers.
  const questions = await inPlugin(store => store.notes.questions());
  assert.equal(questions.length, 1, JSON.stringify(questions));
  console.log('PASS', o.version, 'a saved folder rename does not change his list of exclusions, and he is asked about it');
} else {
  await inPlugin((store, chat) => { if (!store.notes.setRemoved(chat, ['Shop/Thunder.md']).ok) throw new Error('not saved'); }, chat);
  chmodSync(kept, 0o500);
  try {
    await o.page.evaluate(() => window.app.vault.rename(window.app.vault.getAbstractFileByPath('Shop/Thunder.md'), 'Shop/Storm.md'));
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
  // Only the old name is put back. Then the file from before anything was left out returns.
  await inPlugin((store, chat) => { if (!store.notes.setRemoved(chat, ['Shop/Storm.md']).ok) throw new Error('not saved'); }, chat);
  await o.close({ keep: true });
  writeFileSync(file, older);
  o = await open({ vault: demo, env });
  const text = await preview(chat);
  assert.match(text, /ALLOWED-PRICES/);
  assert.doesNotMatch(text, /MARK-THUNDER/);
  console.log('PASS', o.version, 'a renamed note stays left out after only its old name was put back and an older file returned');
}
await o.close();
