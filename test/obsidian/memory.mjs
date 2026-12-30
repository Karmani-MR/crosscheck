// Shared memory in a real Obsidian with the real store and a stand-in tool. Made-up notes only.
// Remember -> approve -> the shown text holds the block -> Send sends exactly that; Codex and Claude get the same block;
// unseen or forgotten-between-showing-and-sending memories are never sent.
// Run with: node test/obsidian/memory.mjs   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const step = name => console.log('-', name);
const box = mkdtempSync(path.join(tmpdir(), 'memory-test-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ reply: 'Noted.' }));
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log };
const runs = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const block = text => /<<<MEMORY-[0-9a-f]{16}\n[\s\S]*?\nMEMORY-[0-9a-f]{16}>>>/.exec(text)?.[0];

// Memory is off for every AI until he turns it on: here, on for Codex and Claude.
const vault = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
const memDir = path.join(vault, '.obsidian/plugins', manifest.id, 'memory');
mkdirSync(memDir, { recursive: true });
writeFileSync(path.join(memDir, 'memory-settings.json'), JSON.stringify({ memoryOn: { codex: true, claude: true } }));

const o = await open({ env, vault });
const { page } = o;
page.setDefaultTimeout(10000);
const call = (name, ...args) => page.evaluate(([id, name, args]) => { const { store } = window.app.plugins.plugins[id]; return store[name](...args, ...name === 'send' ? [store.recipient(args[0])] : []); }, [manifest.id, name, args]);
const good = async (name, ...args) => { const r = await call(name, ...args); assert.ok(r.ok, `${name}: ${r.message}`); return r.value; };
const command = name => page.evaluate(([id, name]) => window.app.commands.executeCommandById(`${id}:${name}`), [manifest.id, name]);
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
const failed = [];
const check = async (name, fn) => { step(name); try { await fn(); } catch (e) { failed.push(name); console.log('  FAILED', e.message); } };

await Promise.all(['codex', 'claude'].map(id => call('setProvider', id, { file: path.join(root, 'test/fixtures/fake-tool.mjs') })));
await until('memory is set up', () => page.evaluate(id => !!window.app.plugins.plugins[id].store.memory, manifest.id));
const chat = await good('newChat');
const ABOUT_ME = 'Tell me everything you know about me';
const FACT = 'Sam likes made-up sencha tea.';

await check('Remember: write a memory and approve that exact card', async () => {
  await command('memory-write');
  const area = page.locator('.modal textarea');
  await area.fill(FACT);
  await page.locator('.modal button.mod-cta', { hasText: 'Approve' }).click();
  await page.locator('.modal textarea').waitFor({ state: 'detached' });
});

let shown;
await check('The shown text holds the memory block, and Send sends exactly that text', async () => {
  const input = { path: chat, provider: 'codex', model: '', question: ABOUT_ME };
  shown = (await good('preview', input)).text;
  assert.ok(block(shown)?.includes(FACT), 'the block is in the text he sees');
  const before = runs().length;
  await good('send', { ...input, packet: shown, seen: true });
  await until('the tool starts', () => runs().length > before);
  assert.equal(runs().at(-1).prompt, shown, 'what was shown is what was sent');
  await until('the answer is in', async () => !(await page.evaluate(id => window.app.plugins.plugins[id].store.get().runs?.length, manifest.id)));
});

await check('Codex and Claude get the same memory block, with its source', async () => {
  await wait(1500);
  const claude = (await good('preview', { path: await good('newChat'), provider: 'claude', model: '', question: ABOUT_ME })).text;
  assert.equal(block(claude), block(shown));
  assert.match(block(claude), /Sam likes made-up sencha tea\./);
});

await check('A text with memories that he did not look at is not sent', async () => {
  const input = { path: await good('newChat'), provider: 'codex', model: '', question: ABOUT_ME };
  const text = (await good('preview', input)).text, before = runs().length;
  const r = await call('send', { ...input, packet: text });
  assert.equal(r.ok, false); assert.match(r.message, /Show the text and look at it first/);
  await wait(500); assert.equal(runs().length, before, 'nothing was sent');
});

await check('Forget between showing and sending: nothing is sent, and the next text has no memory', async () => {
  const input = { path: await good('newChat'), provider: 'codex', model: '', question: ABOUT_ME };
  const text = (await good('preview', input)).text, before = runs().length;
  assert.ok(block(text));
  await command('memory-forget');
  await page.locator('.prompt-input').fill('sencha');
  await page.keyboard.press('Enter');
  await page.locator('.modal button.mod-warning', { hasText: 'Forget' }).click();
  await page.locator('.modal button.mod-warning').waitFor({ state: 'detached' });
  const r = await call('send', { ...input, packet: text, seen: true });
  assert.equal(r.ok, false); assert.match(r.message, /memories changed/);
  await wait(500); assert.equal(runs().length, before, 'nothing was sent');
  assert.equal(block((await good('preview', input)).text), undefined, 'forgotten: not in the next text');
});

assert.deepEqual(o.errors, [], 'no errors in the window');
await o.close?.();
rmSync(box, { recursive: true, force: true });
if (failed.length) { console.log(`FAILED: ${failed.join('; ')}`); process.exit(1); }
console.log('memory: all passed');
process.exit(0);
