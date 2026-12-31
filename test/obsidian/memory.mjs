// Shared memory in a real Obsidian with the real store and a stand-in tool. Made-up notes only.
// Remember -> approve -> the shown text holds the block -> Send sends exactly that; Codex and Claude get the same block;
// unseen or forgotten-between-showing-and-sending memories are never sent.
// Run with: node test/obsidian/memory.mjs   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const step = name => console.log('-', name);
const box = mkdtempSync(path.join(tmpdir(), 'memory-test-'));
const script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ reply: 'Noted.' }));
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') };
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

// Changed by the bound-switch rule (Privacy, Dec 30): an on is kept only for the program it was turned on for, so a hand-written
// true from before is off; he turns Codex and Claude on here, for the stand-in program they now have.
{ // He sees why: the earlier on is shown as changed, not silently moved to the new program.
  await command('memory-ai-switches');
  const row = page.locator('.modal .setting-item[data-memory-ai="codex"]'); await row.waitFor();
  assert.equal(await row.getAttribute('data-memory-state'), 'changed');
  assert.match(await row.innerText(), /turn it on again/);
  // Changed by the no-hidden-grant rule (Privacy, Dec 30): a paused row has no switch, only Turn off; then the plain off row can be turned on.
  assert.equal(await row.locator('.checkbox-container').count(), 0, 'no switch on a paused row');
  for (const ai of ['codex', 'claude']) { await page.locator(`.modal .setting-item[data-memory-ai="${ai}"] button`, { hasText: 'Turn off' }).click(); await wait(1000); } // a second row right after is quiet (one-click rule), so a pause between
  await page.keyboard.press('Escape'); await wait(300);
}
await memorySwitch('Codex', true); await memorySwitch('Claude', true);
{ // Fingerprint-only rule (Privacy, Dec 30): the saved file, which may sync, holds no program path.
  const text = readFileSync(path.join(memDir, 'memory-settings.json'), 'utf8');
  assert.ok(!text.includes('fake-tool') && !text.includes(root) && !text.includes('/'), text);
  assert.match(JSON.parse(text).bound.codex, /^[0-9a-f]{64}$/);
}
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

const writeMemory = async fact => {
  await command('memory-write');
  await page.locator('.modal textarea').fill(fact);
  await page.locator('.modal button.mod-cta', { hasText: 'Approve' }).click();
  await page.locator('.modal textarea').waitFor({ state: 'detached' });
};
/** His own switch for one AI, through the screen he uses. */
async function memorySwitch(name, on) {
  await command('memory-ai-switches');
  const row = page.locator('.modal .setting-item', { hasText: name }), box = row.locator('.checkbox-container');
  await box.waitFor();
  if (await box.evaluate(el => el.classList.contains('is-enabled')) !== on) await box.click();
  await wait(300);
  await page.keyboard.press('Escape');
}
const leaf = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`);
const openChat = async at => page.evaluate(async path => {
  const { workspace } = window.app, l = workspace.getLeaf('tab');
  await l.setViewState({ type: 'crosscheck-page', state: { path }, active: true });
  workspace.setActiveLeaf(l, { focus: true });
}, at);

await check('Two memories, Show the text at the top, no scrolling: Send refuses and names the memory; after reading, Send sends', async () => {
  await writeMemory('Sam rows on made-up Lake Ober.');
  await writeMemory('Sam reads made-up harbor reports.');
  const at = await good('newChat');
  await openChat(at);
  await leaf('provider').selectOption('codex');
  await leaf('question').fill(ABOUT_ME);
  await wait(400);
  await leaf('preview').click();
  const packet = leaf('packet');
  await packet.waitFor();
  await until('the text is built', async () => (await packet.inputValue()).includes('<<<MEMORY-'));
  await packet.evaluate(el => { el.scrollTop = 0; });
  const summary = await page.locator('.workspace-leaf.mod-active').innerText();
  assert.match(summary, /Sends .*2 memories \(/, `the summary names the memories and their source: ${summary.match(/Sends[^\n]*/)?.[0]}`);
  const before = runs().length;
  await wait(900);
  await leaf('send').click();

  await until('Send refuses', async () => /Read .*memor(y|ies)/.test(await page.locator('.workspace-leaf.mod-active').innerText()));
  await wait(500); assert.equal(runs().length, before, 'memories never in view are not sent');
  // He reads it: every line of the block comes into view.
  await packet.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await wait(1500);
  await leaf('send').click();
  await until('sent after reading', () => runs().length > before);
  assert.ok(runs().at(-1).prompt.includes('Sam rows on made-up Lake Ober.') && runs().at(-1).prompt.includes('Sam reads made-up harbor reports.'));
});

await check('Codex turned off for memory right after Send is pressed: Codex gets no memory', async () => {
  const at = await good('newChat');
  const input = { path: at, provider: 'codex', model: '', question: ABOUT_ME };
  const text = (await good('preview', input)).text, before = runs().length;
  assert.ok(block(text));
  await command('memory-ai-switches');
  const box = page.locator('.modal .setting-item', { hasText: 'Codex' }).locator('.checkbox-container');
  await box.waitFor();
  // The press and the switch in the same turn: the switch lands while Send is still on its way.
  const r = await page.evaluate(([id, input, text]) => {
    const { store } = window.app.plugins.plugins[id];
    const p = store.send({ ...input, packet: text, seen: true }, store.recipient(input));
    document.querySelector('.modal .setting-item .checkbox-container') && [...document.querySelectorAll('.modal .setting-item')].find(el => el.textContent.includes('Codex')).querySelector('.checkbox-container').click();
    return p;
  }, [manifest.id, input, text]);
  await page.keyboard.press('Escape');
  await wait(800);
  const got = runs().slice(before).map(x => x.prompt);
  assert.ok(!got.some(pr => pr.includes('<<<MEMORY-')), `no memory went to Codex (send said ${JSON.stringify(r)})`);
  await memorySwitch('Codex', true);
});

await check('An agent: every memory is listed word for word before Run, and the run sends exactly those', async () => {
  const agents = (name, ...args) => page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store.agents[name](...args), [manifest.id, name, args]);
  const r = await agents('turnOn', true); assert.ok(r.ok !== false, r.message);
  await o.allowNotes();
  const agent = await agents('saveAgent', { name: 'Helper', job: 'Answer questions', instructions: '', model: '', enabled: true, folders: [{ path: 'Harbor', edit: false, create: false }] });
  assert.ok(agent.ok, agent.message);
  const plan = await page.evaluate(([id, ask]) => { const p = window.app.plugins.plugins[id].store.agents.prepare(ask); return p.ok ? { memories: p.value.memories, text: p.value.text } : p; }, [manifest.id, { agent: agent.value, task: ABOUT_ME, notes: [] }]);
  assert.equal(plan.memories?.length, 2, JSON.stringify(plan));
  for (const m of plan.memories) assert.ok(plan.text.includes(m), 'each listed line is in the text, as sent');
  // Turned off before Run: nothing with memory goes.
  await memorySwitch('Codex', false);
  const ran = await page.evaluate(([id, ask]) => { const a = window.app.plugins.plugins[id].store.agents, p = a.prepare(ask); return p.ok ? { memories: p.value.memories.length } : p; }, [manifest.id, { agent: agent.value, task: ABOUT_ME, notes: [] }]);
  assert.equal(ran.memories, 0, 'off: the plan has no memory');
  await memorySwitch('Codex', true);
});

await check('Review lists the memories in use, each with Forget, and no false message about a move', async () => {
  await command('memory-review');
  const modal = page.locator('.modal.crosscheck-modal').last();
  await modal.locator('[data-cc="memories-in-use"] li').first().waitFor();
  const n = await modal.locator('[data-cc="memories-in-use"] li').count();
  assert.ok(n >= 2, `rows: ${n}`);
  assert.equal(await modal.locator('[data-cc="memories-in-use"] li button', { hasText: 'Forget' }).count(), n);
  assert.ok(!/moved/.test(await modal.innerText()), 'nothing about a move');
  await page.keyboard.press('Escape');
});

await check('Two quick switch clicks: Codex off then Claude on leaves Codex off', async () => {
  await command('memory-ai-switches');
  await page.locator('.modal .setting-item', { hasText: 'Codex' }).locator('.checkbox-container').waitFor();
  await page.evaluate(() => {
    const row = name => [...document.querySelectorAll('.modal .setting-item')].find(el => el.textContent.includes(name)).querySelector('.checkbox-container');
    row('Codex').click(); row('Claude').click(); row('Claude').click();
  });
  await wait(1000);
  await page.keyboard.press('Escape');
  const saved = JSON.parse(readFileSync(path.join(memDir, 'memory-settings.json'), 'utf8'));
  // Changed by the memory-default-on rule (Marc, Dec 30): his off is kept as an explicit false (version 2), no longer as a missing key.
  assert.equal(saved.memoryOn.codex, false, `codex is off: ${JSON.stringify(saved)}`);
  // Changed by the one-click rule (vault lead and Privacy, Dec 30): a second click on the same row right after the first is ignored,
  // so Claude stays where its first click put it (off) instead of being turned back on by the second.
  assert.equal(saved.memoryOn.claude, false);
  await memorySwitch('Codex', true); await memorySwitch('Claude', true);
});

await check('A text read for one model is not sent to another with the same text: its memories must be read again', async () => {
  const at = await good('newChat');
  await openChat(at);
  await leaf('provider').selectOption('claude');
  await leaf('question').fill(ABOUT_ME);
  await wait(400);
  await leaf('preview').click();
  const packet = leaf('packet');
  await until('the text is built', async () => (await packet.inputValue()).includes('<<<MEMORY-'));
  await packet.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await wait(1500);
  const models = await leaf('model').locator('option').allTextContents();
  const other = models.find(m => /small/i.test(m)) ?? models.at(-2);
  await leaf('model').selectOption({ label: other });
  await wait(900);
  const before = runs().length;
  await leaf('send').click();
  await wait(1500);
  if (runs().length > before) assert.ok(!runs().at(-1).prompt.includes('<<<MEMORY-') || /small/i.test(JSON.stringify(runs().at(-1))) === false, 'memories went to a model they were not read for');
  assert.equal(runs().length, before, 'nothing sent before the memories are read for this model');
});

await check('An agent notices a memory note edited on disk: the plan drops it', async () => {
  const agents = (name, ...args) => page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store.agents[name](...args), [manifest.id, name, args]);
  const list = await agents('get');
  const agent = list.agents[0].id;
  const plan = () => page.evaluate(([id, ask]) => { const p = window.app.plugins.plugins[id].store.agents.prepare(ask); return p.ok ? p.value.memories : p; }, [manifest.id, { agent, task: ABOUT_ME, notes: [] }]);
  const before = await plan();
  assert.equal(before.length, 2, JSON.stringify(before));
  const files = await page.evaluate(() => window.app.vault.getMarkdownFiles().map(f => f.path).filter(p => /Memory\//.test(p)));
  const target = [];
  for (const f of files) if (readFileSync(path.join(o.vault, f), 'utf8').includes('Lake Ober')) target.push(f);
  assert.equal(target.length, 1, JSON.stringify(files));
  const full = path.join(o.vault, target[0]);
  writeFileSync(full, readFileSync(full, 'utf8').replace('Lake Ober', 'Lake Unter'));
  await until('the plan drops the edited memory', async () => (await plan()).length === 1);
  assert.ok(!(await plan()).some(m => /Ober|Unter/.test(m)));
});

await check('An agent Run right after a memory note is edited on disk, before Obsidian says so: nothing with that memory goes', async () => {
  const agents = (name, ...args) => page.evaluate(([id, name, args]) => window.app.plugins.plugins[id].store.agents[name](...args), [manifest.id, name, args]);
  const agent = (await agents('get')).agents[0].id;
  const before = runs().length;
  const r = await page.evaluate(([id, ask]) => {
    const a = window.app.plugins.plugins[id].store.agents, fs = window.require('fs'), base = window.app.vault.adapter.getBasePath();
    const p = a.prepare(ask);
    if (!p.ok) return { prepared: p.message };
    const file = window.app.vault.getMarkdownFiles().map(f => f.path).find(f => /Memory\//.test(f) && fs.readFileSync(`${base}/${f}`, 'utf8').includes('harbor reports'));
    // The edit and the Run in the same turn: no vault event can come in between.
    fs.writeFileSync(`${base}/${file}`, fs.readFileSync(`${base}/${file}`, 'utf8').replace('harbor reports', 'river reports'));
    const run = a.run(p.value);
    return { memories: p.value.memories.length, run: run.ok ? 'started' : run.message };
  }, [manifest.id, { agent, task: ABOUT_ME, notes: [] }]);
  assert.ok(r.memories >= 1, JSON.stringify(r));
  await wait(2000);
  const sentNow = runs().slice(before).map(x => x.prompt);
  assert.ok(!sentNow.some(pr => /harbor reports|river reports/.test(pr)), `the edited memory did not go: ${JSON.stringify(r)}`);
});


// Review of a67a2f6d (Privacy Reviewer): the question said the file stays; the approved copy is put back while it is open; Forget trashes nothing.
const findNote = fact => { const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.name.startsWith('.') ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]); return walk(vault).find(f => f.endsWith('.md') && readFileSync(f, 'utf8').includes(fact)); };
const watchTrash = () => page.evaluate(() => { const v = window.app.vault; window.__trashed = []; if (!window.__realTrash) window.__realTrash = v.trash.bind(v); v.trash = async f => { window.__trashed.push(f.path); throw new Error('held by the test'); }; });
const trashed = () => page.evaluate(() => window.__trashed.length);
const unwatchTrash = () => page.evaluate(() => { window.app.vault.trash = window.__realTrash; });
for (const way of ['review list', 'Forget picker']) await check(`${way}: the question says the changed file stays; the approved copy comes back before the press; nothing is trashed`, async () => {
  const fact = `Sam likes made-up ${way === 'review list' ? 'lanterns' : 'compasses'}.`;
  await writeMemory(fact);
  await until('note written', () => !!findNote(fact));
  const file = findNote(fact), approved = readFileSync(file, 'utf8');
  await watchTrash();
  try {
    if (way === 'review list') {
      await command('memory-review');
      const row = page.locator('.modal [data-cc="memories-in-use"] li', { hasText: fact });
      await row.waitFor();
      writeFileSync(file, '# Groceries\nMade-up shopping list.\n');
      await row.locator('button', { hasText: 'Forget' }).click();
    } else {
      writeFileSync(file, '# Groceries\nMade-up shopping list.\n');
      await wait(500);
      await command('memory-forget');
      await page.locator('.prompt-input').fill('Groceries');
      await page.locator('.suggestion-item', { hasText: path.basename(file, '.md') }).first().waitFor();
      await page.keyboard.press('Enter');
    }
    const confirm = page.locator('.modal', { hasText: 'stays where it is' }).last();
    await confirm.waitFor();
    writeFileSync(file, approved);
    await wait(300);
    await confirm.locator('button', { hasText: 'Forget' }).last().click();
    await wait(1500);
    assert.equal(await trashed(), 0, 'no trash call at all');
    assert.equal(readFileSync(file, 'utf8'), approved, 'left exactly as it is');
  } finally { await unwatchTrash(); for (let i = 0; i < 3; i++) await page.keyboard.press('Escape'); }
});

await check('review list: the row shows changed words; the original comes back before Forget is pressed; the question names the original, the one that moves', async () => {
  const fact = 'Sam likes made-up oolong tea.';
  await writeMemory(fact);
  await until('note written', () => !!findNote(fact));
  const file = findNote(fact), approved = readFileSync(file, 'utf8');
  writeFileSync(file, approved.replace(fact, 'Sam likes made-up cocoa.'));
  await wait(800);
  await watchTrash();
  try {
    await command('memory-review');
    const row = page.locator('.modal li', { hasText: 'cocoa' }).first();
    await row.waitFor();
    writeFileSync(file, approved);
    await wait(300);
    await row.locator('button', { hasText: 'Forget' }).click();
    const confirm = page.locator('.modal', { hasText: 'Forget this memory?' }).last();
    await confirm.waitFor();
    const text = await confirm.innerText();
    assert.ok(text.includes('oolong') && !text.includes('cocoa'), `the question names the file as it is now: ${text}`);
    await confirm.locator('button', { hasText: 'Forget' }).last().click();
    await wait(1500);
    assert.ok(await trashed() >= 1, 'the original, which the question named, is what moves');
  } finally { await unwatchTrash(); for (let i = 0; i < 3; i++) await page.keyboard.press('Escape'); }
});

await check('Forget picker: two memories with the same long start are told apart; the question shows every word and the file, and that file is the one that moves', async () => {
  const pre = 'Sam likes made-up hojicha from the fictional bakery near the old town square every Sunday. ';
  await writeMemory(`${pre}Red balloon.`); await writeMemory(`${pre}Blue balloon.`);
  await until('notes written', () => !!findNote('Red balloon.') && !!findNote('Blue balloon.'));
  const red = path.relative(vault, findNote('Red balloon.')).split(path.sep).join('/');
  await watchTrash();
  try {
    await command('memory-forget');
    await page.locator('.prompt-input').fill('hojicha');
    const rows = page.locator('.suggestion-item', { hasText: 'hojicha' });
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    const texts = await rows.allInnerTexts();
    assert.ok(texts.some(t => t.includes('Red balloon.')) && texts.some(t => t.includes('Blue balloon.')), texts.join(' | '));
    await page.locator('.suggestion-item', { hasText: 'Red balloon.' }).click();
    const confirm = page.locator('.modal', { hasText: 'Forget this memory?' }).last();
    await confirm.waitFor();
    const said = await confirm.innerText();
    assert.ok(said.includes('Red balloon.') && !said.includes('Blue balloon.') && said.includes(red), said);
    await confirm.locator('button', { hasText: 'Forget' }).last().click();
    await wait(1500);
    const paths = await page.evaluate(() => window.__trashed);
    assert.ok(paths.length >= 1 && paths.every(p => p === red), JSON.stringify(paths));
  } finally { await unwatchTrash(); for (let i = 0; i < 3; i++) await page.keyboard.press('Escape'); }
});

await check('Forget picker: same short first line, different second line: both rows and the question show the second line', async () => {
  const writeTwoLines = async text => { await command('memory-write'); await page.locator('.modal textarea').fill(text); await page.locator('.modal button.mod-cta', { hasText: 'Approve' }).click(); await page.locator('.modal textarea').waitFor({ state: 'detached' }); };
  await writeTwoLines('Sam has a made-up kite list.\nColour: green.'); await writeTwoLines('Sam has a made-up kite list.\nColour: violet.');
  await until('notes written', () => !!findNote('Colour: green.') && !!findNote('Colour: violet.'));
  const violet = path.relative(vault, findNote('Colour: violet.')).split(path.sep).join('/');
  await watchTrash();
  try {
    await command('memory-forget');
    await page.locator('.prompt-input').fill('kite list');
    await page.locator('.suggestion-item', { hasText: 'Colour: violet.' }).waitFor();
    assert.equal(await page.locator('.suggestion-item', { hasText: 'Colour: green.' }).count(), 1);
    await page.locator('.suggestion-item', { hasText: 'Colour: violet.' }).click();
    const confirm = page.locator('.modal', { hasText: 'Forget this memory?' }).last();
    await confirm.waitFor();
    const said = await confirm.innerText();
    assert.ok(said.includes('Colour: violet.') && !said.includes('Colour: green.') && said.includes(violet), said);
    await confirm.locator('button', { hasText: 'Forget' }).last().click();
    await wait(1500);
    const paths = await page.evaluate(() => window.__trashed);
    assert.ok(paths.length >= 1 && paths.every(p => p === violet), JSON.stringify(paths));
  } finally { await unwatchTrash(); for (let i = 0; i < 3; i++) await page.keyboard.press('Escape'); }
});

// Candidate 2, Privacy's design (Dec 30): another program for Codex pauses his memory; Settings asks once, shows before and now here only; one click allows Codex only.
await check('Another program for Codex: memory pauses, the question names the program, one click allows it for Codex only', async () => {
  const other = path.join(path.dirname(vault), 'other-codex.mjs'); if (!existsSync(other)) symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), other);
  const ask = async () => block((await good('preview', { path: await good('newChat'), provider: 'codex', model: '', question: ABOUT_ME })).text);
  assert.ok(await ask(), 'on before');
  await call('setProvider', 'codex', { file: other });
  await until('paused', async () => (await ask()) === undefined);
  assert.ok(block((await good('preview', { path: await good('newChat'), provider: 'claude', model: '', question: ABOUT_ME })).text), 'Claude unchanged');
  await command('memory-ai-switches');
  const row = page.locator('.modal .setting-item[data-memory-ai="codex"]'); await row.waitFor();
  assert.equal(await row.getAttribute('data-memory-state'), 'program-changed');
  const said = await row.innerText();
  assert.match(said, /The program used for Codex changed\. Allow this program to use approved memories\?/);
  assert.match(said, /Before: .*fake-tool\.mjs/); assert.ok(said.includes('Now: ' + other) || said.includes('other-codex.mjs'));
  assert.ok(!readFileSync(path.join(memDir, 'memory-settings.json'), 'utf8').includes('/'), 'no path in the synced file');
  // No-hidden-grant rule (Privacy, Dec 30): the row has no switch; with the window still open the program changes again (C):
  // every positive action on that row grants nothing.
  assert.equal(await row.locator('.checkbox-container').count(), 0, 'no switch on the paused row');
  assert.equal(await row.locator('.clickable-icon').count(), 0, 'no follow-notes shortcut');
  const third = path.join(path.dirname(vault), 'third-codex.mjs'); if (!existsSync(third)) symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), third);
  await call('setProvider', 'codex', { file: third });
  await wait(300);
  const stale = page.locator('.modal .setting-item[data-memory-ai="codex"] button', { hasText: 'Allow this program' });
  // A pointer double click at its edge (vault lead, Dec 30): the first is refused and redraws Now: C; the second must not allow C.
  const disk = () => readFileSync(path.join(memDir, 'memory-settings.json'), 'utf8');
  for (const where of ['edge', 'center']) {
    const s2 = page.locator('.modal .setting-item[data-memory-ai="codex"] button', { hasText: 'Allow this program' });
    if (!(await s2.count())) break;
    const bx = await s2.first().boundingBox(), before = disk();
    const [x, y] = where === 'edge' ? [bx.x + bx.width - 15, bx.y + bx.height - 6] : [bx.x + bx.width / 2, bx.y + bx.height / 2];
    // Each pass with a program he was not shown (the row shows the one before): a stale Allow.
    if (where === 'center') { const fifth = path.join(path.dirname(vault), 'fifth-codex.mjs'); if (!existsSync(fifth)) symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), fifth); await call('setProvider', 'codex', { file: fifth }); await wait(300); }
    await page.mouse.dblclick(x, y, { delay: 65 }); await wait(900);
    assert.equal(disk(), before, `${where} double click: the saved file is unchanged`);
    // Not greyed out for good: the redrawn Allow can be pressed again deliberately (vault lead, Dec 30).
    assert.ok(await page.locator('.modal .setting-item[data-memory-ai="codex"] button', { hasText: 'Allow this program' }).first().isEnabled(), `${where}: Allow usable again`);
    await wait(300);
  }
  await page.keyboard.press('Escape'); await wait(300);
  assert.equal(await ask(), undefined, 'the stale Allow for the shown program grants nothing for the unseen one');
  await command('memory-ai-switches'); await page.locator('.modal .setting-item[data-memory-ai="codex"]').waitFor();
  await page.keyboard.press('Escape'); await wait(300);
  await call('setProvider', 'codex', { file: other });
  await until('back to the shown one, still paused', async () => (await ask()) === undefined);
  await command('memory-ai-switches');
  await page.locator('.modal .setting-item[data-memory-ai="codex"]').waitFor();
  await page.locator('.modal .setting-item[data-memory-ai="codex"] button', { hasText: 'Allow this program' }).click();
  await until('Codex on', async () => (await page.locator('.modal .setting-item[data-memory-ai="codex"]').getAttribute('data-memory-state')) === 'on');
  await page.keyboard.press('Escape'); await wait(300);
  assert.ok(await ask(), 'on again for the shown program');
  assert.ok(!readFileSync(path.join(memDir, 'memory-settings.json'), 'utf8').includes('/'), 'still no path');
  await call('setProvider', 'codex', { file: path.join(root, 'test/fixtures/fake-tool.mjs') });
  await until('paused again for the first program (A→B→A)', async () => (await ask()) === undefined);
  await command('memory-ai-switches');
  await page.locator('.modal .setting-item[data-memory-ai="codex"] button', { hasText: 'Allow this program' }).click();
  await wait(300); await page.keyboard.press('Escape'); await wait(300);
  assert.ok(await ask());
  // A double click near the edge of Turn off (vault lead, Dec 30): the second click lands where the redrawn switch is; it must not turn memory on.
  const fourth = path.join(path.dirname(vault), 'fourth-codex.mjs'); if (!existsSync(fourth)) symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), fourth);
  await call('setProvider', 'codex', { file: fourth });
  await until('paused for the fourth', async () => (await ask()) === undefined);
  await command('memory-ai-switches');
  const off = page.locator('.modal .setting-item[data-memory-ai="codex"] button', { hasText: 'Turn off' }); await off.waitFor();
  const box = await off.boundingBox();
  await page.mouse.dblclick(box.x + box.width - 15, box.y + box.height - 6, { delay: 65 });
  await wait(1200);
  const saved = JSON.parse(readFileSync(path.join(memDir, 'memory-settings.json'), 'utf8'));
  assert.equal(saved.memoryOn.codex, false, 'the second click saved nothing');
  assert.equal(await page.locator('.modal .setting-item[data-memory-ai="codex"]').getAttribute('data-memory-state'), 'off');
  await page.keyboard.press('Escape'); await wait(300);
  assert.equal(await ask(), undefined, 'no memory');
  await memorySwitch('Codex', true);
  assert.ok(await ask(), 'a later, separate click still works');
});

// Last, because it moves the chat folder and reloads the plugin. Privacy review of 9c7c1e15: two identical copies, one confirmation, one file.
await check('two identical copies after a chat-folder move: the picker and the review list each move only the one file they name', async () => {
  const facts = ['Sam likes made-up genmaicha.', 'Sam likes made-up matcha.'];
  for (const f of facts) await writeMemory(f);
  await until('notes written', () => facts.every(f => !!findNote(f)));
  const olds = facts.map(f => path.relative(vault, findNote(f)).split(path.sep).join('/'));
  const fresh = olds.map(p => p.replace(/^[^/]+\//, 'Fresh/'));
  for (let i = 0; i < 2; i++) { mkdirSync(path.dirname(path.join(vault, fresh[i])), { recursive: true }); writeFileSync(path.join(vault, fresh[i]), readFileSync(path.join(vault, olds[i]), 'utf8')); }
  await page.evaluate(async id => { await window.app.plugins.plugins[id].store.setSettings({ folder: 'Fresh' }); await window.app.plugins.disablePlugin(id); await window.app.plugins.enablePlugin(id); }, manifest.id);
  await wait(3000);
  await watchTrash();
  try {
    for (const [i, way] of [[0, 'picker'], [1, 'review list']]) {
      await page.evaluate(() => { window.__trashed = []; });
      if (way === 'picker') {
        await command('memory-forget');
        await page.locator('.prompt-input').fill('genmaicha');
        await page.locator('.suggestion-item', { hasText: 'genmaicha' }).first().click();
      } else {
        await command('memory-review');
        // In use or waiting (after the move it may wait for approval): the row of this memory, whichever list it is in.
        const row = page.locator('.modal li', { hasText: 'Sam likes made-up matcha.' }).first();
        await row.waitFor();
        await row.locator('button', { hasText: 'Forget' }).click();
      }
      const confirm = page.locator('.modal', { hasText: 'Forget this memory?' }).last();
      await confirm.waitFor();
      const said = await confirm.innerText();
      const named = [fresh[i], olds[i]].filter(p => said.includes(p));
      assert.equal(named.length, 1, `exactly one file named: ${said}`);
      await confirm.locator('button', { hasText: 'Forget' }).last().click();
      await wait(1500);
      const paths = await page.evaluate(() => window.__trashed);
      assert.ok(paths.length >= 1 && paths.every(p => p === named[0]), `${way}: ${JSON.stringify(paths)} vs ${named[0]}`);
      for (let k = 0; k < 3; k++) await page.keyboard.press('Escape');
    }
  } finally { await unwatchTrash(); }
});

assert.deepEqual(o.errors, [], 'no errors in the window');
await o.close?.();

// The memory-default-on rule (Marc, Dec 30), in a fresh profile: no memory settings file at all.
{
  const vault2 = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
  cpSync(path.join(root, 'test/obsidian/vault'), vault2, { recursive: true });
  writeFileSync(script, JSON.stringify({ reply: 'Noted.' }));
  // Changed by the default-recipient rule (Privacy, Dec 30): the fresh default holds only for the plain built-in tools, found on PATH
  // with no program set, as notes' own default; so the stand-in is put on PATH as codex and claude instead of set as their program.
  const bin2 = path.join(path.dirname(vault2), 'bin'); mkdirSync(bin2, { recursive: true });
  for (const name of ['codex', 'claude']) symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), path.join(bin2, name));
  symlinkSync(process.execPath, path.join(bin2, 'node'));
  const env2 = { ...env, PATH: bin2 + ':/usr/bin:/bin' };
  let o2 = await open({ env: env2, vault: vault2 });
  let p2 = o2.page; p2.setDefaultTimeout(10000);
  const call2 = (name, ...args) => p2.evaluate(([id, name, args]) => { const { store } = window.app.plugins.plugins[id]; return store[name](...args); }, [manifest.id, name, args]);
  const good2 = async (name, ...args) => { const r = await call2(name, ...args); assert.ok(r.ok, `${name}: ${r.message}`); return r.value; };
  const until2 = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } throw new Error(`Timed out: ${what}`); };
  await until2('memory is set up', () => p2.evaluate(id => !!window.app.plugins.plugins[id].store.memory, manifest.id));
  const FACT2 = 'Sam keeps made-up blue kites.';
  const preview2 = async provider => (await good2('preview', { path: await good2('newChat'), provider, model: '', question: ABOUT_ME })).text;

  const settingsFile = path.join(vault2, '.obsidian/plugins', manifest.id, 'memory/memory-settings.json');
  const fresh = await p2.evaluate(id => window.app.plugins.plugins[id].store.freshProfile === true, manifest.id);
  console.log(`  (store.freshProfile is ${fresh}: ${fresh ? 'zero-click default' : 'no vault-lead hook yet, so the existing-profile offer path is used'})`);

  await check('A new vault, no Settings clicks: one typed memory, a new chat, Codex: the preview holds the memory and Send after reading delivers it', async () => {
    await p2.evaluate(id => window.app.commands.executeCommandById(`${id}:memory-write`), manifest.id);
    await p2.locator('.modal textarea').fill(FACT2);
    await p2.locator('.modal button.mod-cta', { hasText: 'Approve' }).click();
    await p2.locator('.modal textarea').waitFor({ state: 'detached' });
    if (!fresh) {
      // Before the vault lead's freshProfile: an existing profile with nothing chosen is off, and the one offer turns it on.
      await wait(800);
      assert.equal(block(await preview2('codex')), undefined, 'not fresh and nothing chosen: off');
      const offer = await p2.evaluate(id => window.app.plugins.plugins[id].store.memoryDefaults?.setupOffer(), manifest.id);
      assert.match(offer ?? '', /^memory-defaults-/);
      const stale = await p2.evaluate(id => window.app.plugins.plugins[id].store.memoryDefaults.enableDefaults('memory-defaults-00000000'), manifest.id);
      assert.equal(stale.ok, false, 'a stale offer changes nothing');
      assert.ok(!existsSync(settingsFile), 'nothing written for a stale offer');
      const r = await p2.evaluate(([id, offer]) => window.app.plugins.plugins[id].store.memoryDefaults.enableDefaults(offer), [manifest.id, offer]);
      assert.ok(r.ok, r.message);
      assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')).memoryOn, { codex: true, claude: true });
      assert.equal(await p2.evaluate(id => window.app.plugins.plugins[id].store.memoryDefaults.setupOffer(), manifest.id), undefined, 'nothing more to offer');
    } else assert.equal(await p2.evaluate(id => window.app.plugins.plugins[id].store.memoryDefaults?.setupOffer(), manifest.id), undefined, 'fresh: already on, no offer');
    const input = { path: await good2('newChat'), provider: 'codex', model: '', question: ABOUT_ME };
    let text;
    await until2('Codex gets the memory', async () => block(text = (await good2('preview', input)).text)?.includes(FACT2));
    // Changed by the durable-fresh-default rule (Privacy, Dec 30): the first launch writes the defaults themselves, no switch.
    if (fresh) assert.deepEqual(JSON.parse(readFileSync(settingsFile, 'utf8')), { version: 2, memoryOn: {}, absent: 'off', starts: 'on' }, 'zero clicks: only the defaults were written');
    const before = (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []).length;
    const sent = await p2.evaluate(([id, input, text]) => { const { store } = window.app.plugins.plugins[id]; return store.send({ ...input, packet: text, seen: true }, store.recipient(input)); }, [manifest.id, input, text]);
    assert.ok(sent.ok, sent.message);
    await until2('the tool starts', () => runs().length > before);
    assert.equal(runs().at(-1).prompt, text, 'what was shown is what was sent');
    assert.ok(runs().at(-1).prompt.includes(FACT2));
    await until2('the answer is in', async () => !(await p2.evaluate(id => window.app.plugins.plugins[id].store.get().runs?.length, manifest.id)));
    assert.ok(block(await preview2('claude'))?.includes(FACT2), 'Claude gets it too');
  });

  await check('A restart before any Settings use: Codex and Claude still get the memory; another program for Codex takes it out', async () => {
    await o2.close?.({ keep: true });
    o2 = await open({ env: env2, vault: vault2 }); p2 = o2.page; p2.setDefaultTimeout(10000);
    await until2('memory is set up again', () => p2.evaluate(id => !!window.app.plugins.plugins[id].store.memory, manifest.id));
    await until2('Codex still gets it after restart', async () => block(await preview2('codex'))?.includes(FACT2));
    assert.ok(block(await preview2('claude'))?.includes(FACT2), 'Claude too');
    // A router model: not the fresh default.
    const routed = await call2('preview', { path: await good2('newChat'), provider: 'codex', model: 'auto-router', question: ABOUT_ME });
    assert.ok(!routed.ok || block(routed.value.text) === undefined, 'router model: no memory');
    const other = path.join(bin2, 'other-codex'); symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), other);
    await call2('setProvider', 'codex', { file: other });
    await until2('another Codex program: no memory', async () => block(await preview2('codex')) === undefined);
    assert.ok(block(await preview2('claude'))?.includes(FACT2), 'Claude unchanged');
    await call2('setProvider', 'codex', { file: '' });
    await until2('back to the plain one', async () => block(await preview2('codex'))?.includes(FACT2));
  });

  await check('Settings shows Shared memory; turning Codex off there takes the memory out of the next preview', async () => {
    const settings = await o2.openSettings();
    const part = settings.locator('[data-cc="memory-settings"]');
    await part.waitFor();
    assert.match(await part.innerText(), /Shared memory/);
    const row = part.locator('[data-memory-ai="codex"]');
    await row.waitFor();
    assert.equal(await row.getAttribute('data-memory-state'), fresh ? 'default-on' : 'on');
    assert.equal(await part.locator('[data-memory-ai="perplexity"]').getAttribute('data-memory-state'), 'locked');
    for (const name of ['Write', 'Review', 'Forget']) assert.equal(await part.locator('button', { hasText: name }).count(), 1, `${name} button`);
    await row.locator('.checkbox-container').click();
    await until2('Codex shows off', async () => (await part.locator('[data-memory-ai="codex"]').getAttribute('data-memory-state')) === 'off');
    await o2.closeSettings();
    const saved = JSON.parse(readFileSync(settingsFile, 'utf8'));
    assert.equal(saved.memoryOn.codex, false); assert.equal(saved.version, 2);
    await until2('the preview has no memory', async () => block(await preview2('codex')) === undefined);
    assert.ok(block(await preview2('claude'))?.includes(FACT2), 'Claude still on');
    assert.equal(await p2.evaluate(id => window.app.plugins.plugins[id].store.memoryDefaults.setupOffer(), manifest.id), undefined, 'an explicit off: no offer');
  });

  assert.deepEqual(o2.errors, [], 'no errors in the second window');
  await o2.close?.();
}
rmSync(box, { recursive: true, force: true });
if (failed.length) { console.log(`FAILED: ${failed.join('; ')}`); process.exit(1); }
console.log('memory: all passed');
process.exit(0);
