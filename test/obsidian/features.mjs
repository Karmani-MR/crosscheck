// Organizing notes, web search and memory across an AI switch, wired into the built plugin in a real Obsidian.
// Stand-in AI, stand-in search service and made-up notes only. Nothing leaves this computer.
// Run with: node test/obsidian/features.mjs [light]   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'features-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
writeFileSync(script, JSON.stringify({ mode: 'none' }));
const got = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
  .filter(call => !call.args.includes('--input-format'));
const light = process.argv[2] === 'light';
const o = await open({ env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') }, review: false, dark: !light }), { page } = o;
page.setDefaultTimeout(10000);
const step = name => console.log('-', name);
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } await o.shot('features-timeout'); throw new Error(`Timed out: ${what}`); };
const command = name => page.evaluate(([id, name]) => window.app.commands.executeCommandById(`${id}:${name}`), [manifest.id, name]);

const NOTES = { 'Shop/Kayaks.md': '# Kayaks\nA blue one.\n', 'Shop/Tours.md': '# Tours\nTake a [[Kayaks]].\n', 'Archive/Old.md': 'Old.\n', 'Private/Diary.md': 'MARK-PRIVATE [[Kayaks]]\n',
  'Shop/Long50.md': Array.from({ length: 50 }, (_, i) => `The blue boat left on a calm morning.\n`).join(''), 'Shop/Long500.md': Array.from({ length: 500 }, (_, i) => `The blue boat left on a calm morning.\n`).join('') };
const read = name => readFileSync(path.join(o.vault, name), 'utf8');
try {
  mkdirSync(path.join(o.vault, 'Secret'), { recursive: true });
  writeFileSync(path.join(o.vault, 'Secret/Plan.md'), 'MARK-SECRET\n');
  for (const [name, text] of Object.entries(NOTES)) { mkdirSync(path.join(o.vault, path.dirname(name)), { recursive: true }); writeFileSync(path.join(o.vault, name), text); }
  await until('Obsidian lists the notes', () => page.evaluate(names => names.every(name => window.app.vault.getAbstractFileByPath(name)), Object.keys(NOTES)));
  await page.evaluate(([id, file]) => {
    const { store } = window.app.plugins.plugins[id];
    for (const ai of ['codex', 'claude']) store.setProvider(ai, { file });
    store.notes.choose({ scope: 'whole', excluded: ['Private', 'Secret'] });
    store.notes.allow('codex', true);
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await wait(1700);
  const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`), modal = name => page.locator(`.modal [data-cc="${name}"]`);
  await page.evaluate(async id => {
    const { store } = window.app.plugins.plugins[id], made = await store.createPage({ title: 'Shop work', goal: '' });
    await window.app.workspace.getLeaf(false).setViewState({ type: 'crosscheck-page', active: true, state: { path: made.value } });
  }, manifest.id);
  await cc('organize').waitFor();

  step('organize: the chat opens it, excluded notes and chats are not offered');
  await cc('organize').click();
  await modal('organize-note').waitFor();
  const offered = await modal('organize-note').locator('option').allInnerTexts();
  assert.ok(offered.includes('Shop/Kayaks.md') && !offered.some(p => /^(Private|Crosscheck)\//.test(p)), offered.join());

  step('organize: a tag is shown exactly, nothing is written before approval, a double click writes once');
  const ask = async (note, kind, value) => {
    await modal('organize-note').selectOption(note);
    await modal('organize-kind').selectOption(kind);
    if (kind === 'move' || kind === 'link') await modal('organize-value').selectOption(value);
    else await modal('organize-value').fill(value);
    await modal('organize-show').click();
  };
  await ask('Shop/Kayaks.md', 'tag', 'summer');
  assert.match(await modal('organize-preview').innerText(), /#summer/);
  assert.equal(await modal('organize-approve').isDisabled(), true, 'not at once');
  assert.equal(read('Shop/Kayaks.md'), NOTES['Shop/Kayaks.md']);
  await o.shot(`features-organize-${light ? 'light' : 'dark'}`);
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await modal('organize-approve').dblclick();
  await until('the tag is written', () => read('Shop/Kayaks.md').includes('#summer'));
  await wait(1200);
  assert.equal(read('Shop/Kayaks.md'), NOTES['Shop/Kayaks.md'] + '#summer\n');
  assert.equal(await modal('organize-state').isDisabled(), true);
  assert.equal(await modal('organize-approve').count(), 0, 'nothing left to approve');

  step('organize: Undo is its own press');
  assert.match(await modal('organize-copy').innerText(), /Undo keeps a full copy .*outside the vault.*undo-copies.*until you delete it/s);
  assert.equal(await modal('organize-label').innerText(), 'Tag #summer added to Shop/Kayaks.md');
  // Only as far as the button's place, or not at all: nothing to press until what is kept has been on screen.
  const warned = () => modal('organize-copy').evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.modal').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= Math.min(b.bottom, innerHeight) + 1; });
  // A short window, so that the top of it does not hold what is kept.
  await page.locator('.modal').evaluate(el => { el.style.maxHeight = '260px'; el.scrollTop = 0; });
  await wait(1100);
  assert.equal(await warned(), false, 'below the fold at this size');
  assert.equal(await modal('organize-undo').isDisabled(), true, 'not while it is out of view');
  await page.locator('.modal').hover();
  for (let i = 0; i < 40 && !await modal('organize-undo').isEnabled(); i++) { assert.equal(await warned(), false); await page.mouse.wheel(0, 60); await wait(150); }
  assert.equal(await warned(), true, 'the wheel brought it into view');
  await page.mouse.wheel(0, -2000);
  await until('disabled again', () => modal('organize-undo').isDisabled());
  // The wheel has to have come to rest, or it scrolls away again what the focus brings into view.
  await wait(600);
  // The second click of the double click on Approve landed on these words and left the focus on them.
  await modal('organize-copy').evaluate(el => el.blur());
  await modal('organize-copy').focus();
  await until('the keyboard brings it into view', async () => await warned() && await modal('organize-undo').isEnabled());
  await o.shot(`features-organize-warned-${light ? 'light' : 'dark'}`);
  await page.locator('.modal').evaluate(el => { el.style.maxHeight = ''; });
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-cc')), 'organize-undo');
  await page.keyboard.press('Enter');
  await until('undone', () => read('Shop/Kayaks.md') === NOTES['Shop/Kayaks.md']);
  assert.equal(await modal('organize-label').innerText(), 'Tag #summer added to Shop/Kayaks.md', 'still said what was undone');
  await until('it says where the copy is', async () => /from just before Undo is kept outside the vault: .*undo-copies.*Kayaks\.md/s.test(await page.locator('.modal').innerText()));
  await o.shot(`features-organize-undone-${light ? 'light' : 'dark'}`);

  assert.deepEqual(readdirSync(path.join(o.vault, 'Shop')).filter(n => n.startsWith('.')), [], 'no new file in the vault');

  step('organize: a link warns of the copy too, also after reopening, and both copies stay listed');
  await wait(1200);
  await ask('Shop/Kayaks.md', 'link', 'Shop/Tours.md');
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await modal('organize-approve').click();
  await until('linked', () => read('Shop/Kayaks.md').includes('[[Shop/Tours.md]]'));
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  await cc('organize').click();
  assert.match(await modal('organize-copy').innerText(), /Undo keeps a full copy/);
  assert.equal(await modal('organize-undo').isDisabled(), true, 'reopened: not before it was read');
  await modal('organize-copy').focus();
  await until('Undo is ready', () => modal('organize-undo').isEnabled());
  await modal('organize-undo').click();
  await until('undone', () => read('Shop/Kayaks.md') === NOTES['Shop/Kayaks.md']);
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  await cc('organize').click();
  await until('both copies are listed', async () => (await page.locator('.modal').innerText()).match(/kept outside the vault: /g)?.length === 2);

  step('organize: changing a field takes the shown change away');
  await ask('Shop/Kayaks.md', 'rename', 'Boats');
  await modal('organize-value').fill('Ships');
  assert.equal(await modal('organize-approve').count(), 0);

  step('organize: a note changed after it was shown is not touched');
  await modal('organize-show').click();
  writeFileSync(path.join(o.vault, 'Shop/Kayaks.md'), 'Edited elsewhere.\n');
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await modal('organize-approve').click();
  await until('refused', async () => /changed/.test(await page.locator('.modal').innerText()));
  assert.equal(existsSync(path.join(o.vault, 'Shop/Ships.md')), false);
  assert.equal(read('Shop/Kayaks.md'), 'Edited elsewhere.\n');

  step('organize: move, without replacing anything, and Undo');
  await wait(1200);
  await ask('Shop/Kayaks.md', 'move', 'Archive');
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await modal('organize-approve').click();
  await until('moved', () => existsSync(path.join(o.vault, 'Archive/Kayaks.md')) && !existsSync(path.join(o.vault, 'Shop/Kayaks.md')));
  await until('Obsidian sees it', () => page.evaluate(() => !!window.app.vault.getAbstractFileByPath('Archive/Kayaks.md') && !window.app.vault.getAbstractFileByPath('Shop/Kayaks.md')));
  await until('Undo is ready', () => modal('organize-undo').last().isEnabled());
  await modal('organize-undo').last().click();
  await until('moved back', () => existsSync(path.join(o.vault, 'Shop/Kayaks.md')) && !existsSync(path.join(o.vault, 'Archive/Kayaks.md')));
  step('organize: on a long note, exactly what is added stands in view above Approve');
  const inView = name => modal(name).evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.modal').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= Math.min(b.bottom, innerHeight) + 1 && el.scrollHeight <= el.clientHeight + 1; });
  for (const name of ['Shop/Long50.md', 'Shop/Long500.md']) {
    await wait(1200);
    await ask(name, 'tag', 'summerend');
    await until('Approve is ready', () => modal('organize-approve').isEnabled());
    assert.equal(await modal('organize-added').innerText(), '#summerend⏎');
    assert.ok(await inView('organize-added'), name);
    await o.shot(`features-organize-long-${light ? 'light' : 'dark'}`);
    // Scrolled away from it, there is nothing to approve.
    await page.locator('.modal').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await wait(300);
    if (!await inView('organize-added')) assert.equal(await modal('organize-approve').isDisabled(), true, `${name}: not while out of view`);
    await modal('organize-added').scrollIntoViewIfNeeded();
    await page.locator('.modal').evaluate(el => { el.scrollTop = 0; el.querySelector('[data-cc="organize-approve"]').scrollIntoView({ block: 'end' }); });
    await until('Approve is ready again', () => modal('organize-approve').isEnabled());
    assert.equal(read(name), NOTES[name]);
    await modal('organize-approve').click();
    await until('the tag is written', () => read(name) === `${NOTES[name]}#summerend\n`);
    await until('Obsidian reads the new text', () => page.evaluate(async name => (await window.app.vault.cachedRead(window.app.vault.getFileByPath(name))).endsWith('#summerend\n'), name));
  }

  step('organize: a rename says which links will break, also without naming excluded notes');
  await wait(1200);
  await until('Obsidian knows the links', () => page.evaluate(() => !!window.app.metadataCache.resolvedLinks['Shop/Tours.md']?.['Shop/Kayaks.md'] && !!window.app.metadataCache.resolvedLinks['Private/Diary.md']?.['Shop/Kayaks.md']));
  await ask('Shop/Kayaks.md', 'rename', 'Boats');
  const links = await modal('organize-links').innerText();
  assert.match(links, /2 links to this note will break/); assert.match(links, /Shop\/Tours\.md \(1\)/); assert.match(links, /1 in notes that are not listed/); assert.doesNotMatch(links, /Diary/);
  await o.shot(`features-organize-links-${light ? 'light' : 'dark'}`);

  step('organize: Undo is still there after the window was closed');
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  await cc('organize').click();
  await modal('organize-copy').first().focus();
  await until('Undo is ready', () => modal('organize-undo').first().isEnabled());
  assert.equal(await modal('organize-undo').count(), 2);

  step('organize: a folder left out since is not named in the Undo list');
  const leaveOut = async folders => {
    await page.keyboard.press('Escape');
    await page.locator('.modal').waitFor({ state: 'detached' });
    await page.evaluate(([id, excluded]) => { window.app.plugins.plugins[id].store.notes.choose({ scope: 'whole', excluded }); window.app.plugins.plugins[id].store.notes.allow('codex', true); }, [manifest.id, folders]);
    await wait(1700);
    await cc('organize').click();
    await modal('organize-note').waitFor();
  };
  await leaveOut(['Private', 'Secret', 'Shop']);
  assert.equal(await modal('organize-undo').count(), 0);
  assert.doesNotMatch(await page.locator('.modal').innerText(), /Shop\//);
  await leaveOut(['Private', 'Secret']);
  assert.equal(await modal('organize-undo').count(), 2, 'back when it is no longer left out');

  const scroll = to => page.locator('.modal').evaluate((el, to) => { el.scrollTop = to === 'end' ? el.scrollHeight : el.scrollTop + el.clientHeight * to; }, to);
  step('suggestions: only names are shown and sent, and only on Send');
  writeFileSync(script, JSON.stringify({ mode: 'none', raw: JSON.stringify({ changes: [{ kind: 'tag', note: 'Shop/Tours.md', value: 'trips' }, { kind: 'tag', note: 'Shop/Kayaks.md', value: 'boats' }] }) }));
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  mkdirSync(path.join(o.vault, 'Shop/212-555-0143/Subfolder'), { recursive: true });
  writeFileSync(path.join(o.vault, 'Shop/212-555-0143/Subfolder/Visible.md'), 'One.\n');
  await until('Obsidian sees the nested note', () => page.evaluate(() => !!window.app.vault.getAbstractFileByPath('Shop/212-555-0143/Subfolder/Visible.md')));
  await wait(1700);
  await cc('question').fill('Tidy up my shop notes');
  await cc('organize').click();
  assert.equal(await modal('ask-wish').inputValue(), 'Tidy up my shop notes');
  assert.equal(await cc('question').inputValue(), 'Tidy up my shop notes', 'the chat keeps it');
  await modal('ask-ai').selectOption('codex');
  await until('the names', async () => { await modal('ask-show').click(); return await modal('ask-text').count() === 1; });
  const names = await modal('ask-text').innerText();
  assert.match(names, /Shop\/Tours\.md/); assert.match(names, /Tidy up my shop notes/);
  assert.doesNotMatch(names, /Private|Diary|Secret|MARK-|A blue one|Take a/);
  assert.doesNotMatch(names, /212-555|Visible|Subfolder/, 'nor anything under a folder named with a phone number');
  assert.ok(await modal('ask-text').evaluate(el => el.scrollHeight <= el.clientHeight + 1), 'no name is behind a scroll box of its own');
  await wait(900);
  assert.equal(got().length, 0, 'nothing before Send');
  await o.shot(`features-suggest-${light ? 'light' : 'dark'}`);
  for (let i = 0; i < 6; i++) { await scroll(0.5); await wait(60); }
  await until('Send is ready', () => modal('ask-send').isEnabled());
  await modal('ask-send').dblclick();
  await until('two suggestions', async () => await modal('ask-row').count() === 2);
  await wait(800);
  assert.equal(got().length, 1, 'one send');
  assert.equal(got()[0].prompt, names);
  const before = [read('Shop/Tours.md'), read('Shop/Kayaks.md')];
  await modal('ask-row').first().locator('button').click();
  assert.deepEqual([read('Shop/Tours.md'), read('Shop/Kayaks.md')], before, 'looking changes nothing');
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await o.shot(`features-suggest-review-${light ? 'light' : 'dark'}`);
  await modal('organize-approve').dblclick();
  await until('one change', () => read('Shop/Tours.md') === `${before[0]}#trips\n`);
  await wait(1500);
  assert.equal(read('Shop/Kayaks.md'), before[1], 'the second waits for its own approval');
  assert.match(await modal('ask-row').first().innerText(), /^Done:/);
  // The change just approved keeps its Undo where it was approved, above the older ones.
  await modal('organize-copy').first().focus();
  await until('Undo is ready', () => modal('organize-undo').first().isEnabled());
  await modal('organize-undo').first().click();
  await until('undone', () => read('Shop/Tours.md') === before[0]);
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  await cc('question').fill('');

  rmSync(path.join(o.vault, 'Shop/212-555-0143'), { recursive: true });
  step('suggestions: Send waits until every part of a long list was on screen, and a jump to the end is not that');
  mkdirSync(path.join(o.vault, 'Items'), { recursive: true });
  for (let i = 0; i < 95; i++) writeFileSync(path.join(o.vault, `Items/Item${String(i).padStart(3, '0')}.md`), 'One.\n');
  await until('Obsidian sees them', () => page.evaluate(() => window.app.vault.getMarkdownFiles().filter(f => f.path.startsWith('Items/')).length === 95));
  writeFileSync(script, JSON.stringify({ mode: 'none', raw: JSON.stringify({ changes: [] }) }));
  writeFileSync(log, '');
  await cc('organize').click();
  await modal('organize-ask').locator('summary').click();
  await modal('ask-ai').selectOption('codex');
  await modal('ask-wish').fill('Tidy\u200bup, the password is otter77Q');
  await until('the names', async () => { await modal('ask-show').click(); return await modal('ask-text').count() === 1; });
  await wait(900);
  assert.equal(await modal('ask-send').isDisabled(), true, 'not all of it has been on screen');
  await scroll('end');
  await wait(900);
  assert.equal(await modal('ask-send').isDisabled(), true, 'the middle was jumped over');
  await modal('ask-text').evaluate(el => el.closest('.modal').scrollBy(0, el.getBoundingClientRect().top - 150));
  for (let i = 0; i < 12; i++) { await scroll(0.5); await wait(60); }
  await until('Send is ready', () => modal('ask-send').isEnabled());
  assert.match(await page.locator('.modal').innerText(), /U\+200B/);
  await modal('ask-send').dblclick();
  await until('it stops first', async () => /Nothing was sent yet\..*password.*invisible/s.test(await modal('ask-why').innerText()));
  await wait(900);
  assert.equal(got().length, 0, 'one press does not send this');
  await o.shot(`features-suggest-stop-${light ? 'light' : 'dark'}`);
  await modal('ask-send').click();
  await until('sent', () => got().length === 1);
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  rmSync(path.join(o.vault, 'Items'), { recursive: true });
  await until('they are gone', () => page.evaluate(() => !window.app.vault.getMarkdownFiles().some(f => f.path.startsWith('Items/'))));
  const closeModal = async () => { await page.keyboard.press('Escape'); await page.locator('.modal').waitFor({ state: 'detached' }); };
  const box_ = locator => locator.evaluate(el => el.getBoundingClientRect().toJSON());
  const inWindow = locator => locator.evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.modal').getBoundingClientRect(); return a.height > 0 && a.top >= b.top - 1 && a.bottom <= Math.min(b.bottom, innerHeight) + 1; });

  step('first use: asking the chat to organize offers it there, and nothing is sent');
  writeFileSync(log, '');
  assert.equal(await cc('organize').innerText(), 'Organize');
  assert.equal(await cc('web-search').innerText(), 'Web search');
  await cc('question').fill('What do my notes say about kayaks?');
  assert.equal(await cc('organize-offer').isVisible(), false);
  await cc('question').fill('organize my notes');
  assert.ok((await box_(cc('organize-offer'))).bottom <= (await box_(cc('question'))).top + 1, 'above the box, so Send stays put');
  await o.shot(`features-first-offer-${light ? 'light' : 'dark'}`);
  await cc('organize-offer-open').click();
  assert.equal(await modal('ask-wish').inputValue(), 'organize my notes');
  assert.equal(await cc('question').inputValue(), 'organize my notes', 'the chat keeps it');
  assert.equal(await modal('ask-text').count(), 0);
  await wait(900);
  assert.equal(got().length, 0, 'nothing goes without Send');

  step('first use: a rejected answer is said below Send, in view');
  const askFor = async (raw, wish, beforeSend) => {
    writeFileSync(script, JSON.stringify({ mode: 'none', raw }));
    await modal('ask-ai').selectOption('codex');
    await modal('ask-wish').fill(wish);
    await until('the names', async () => { await modal('ask-show').click(); return await modal('ask-text').count() === 1; });
    for (let i = 0; i < 12; i++) { await scroll(0.5); await wait(60); }
    await until('Send is ready', () => modal('ask-send').isEnabled());
    const colour = await modal('ask-send').evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el.closest('.modal').querySelector('[data-cc="ask-show"]')).backgroundColor]);
    assert.notEqual(colour[0], colour[1], 'Send is the primary button');
    await beforeSend?.();
    await modal('ask-send').click();
  };
  await askFor('I would move the tours somewhere.', 'Put my trips together');
  await until('rejected', async () => /answer was rejected/.test(await modal('ask-error').innerText()));
  assert.ok((await box_(modal('ask-error'))).top >= (await box_(modal('ask-send'))).bottom, 'below Send');
  await until('in view', () => inWindow(modal('ask-error')));
  await o.shot(`features-first-rejected-${light ? 'light' : 'dark'}`);

  step('first use: a fenced answer in chat words can move into a new folder, with Undo beside Approved');
  const tours = read('Shop/Tours.md');
  await askFor(`Sure, here is one idea:\n\n\`\`\`json\n${JSON.stringify({ changes: [{ kind: 'move', note: 'Shop/Tours.md', value: 'Trips' }] })}\n\`\`\`\nAnything else?`, 'Put my trips together again');
  await until('one suggestion', async () => await modal('ask-row').count() === 1);
  assert.match(await modal('ask-row').innerText(), /Move Shop\/Tours\.md → Trips \(new folder\)/);
  assert.ok((await box_(modal('ask-results'))).top >= (await box_(modal('ask-send'))).bottom, 'results below Send');
  await modal('ask-row').locator('button').click();
  assert.match(await modal('organize-makes').innerText(), /New folder: Trips\n.*only if it is empty/s);
  assert.equal(existsSync(path.join(o.vault, 'Trips')), false, 'not before approval');
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await o.shot(`features-first-new-folder-${light ? 'light' : 'dark'}`);
  await modal('organize-approve').dblclick();
  await until('moved', () => existsSync(path.join(o.vault, 'Trips/Tours.md')));
  const newest = modal('organize-preview').locator('.crosscheck-organize-state');
  const approveAt = await box_(newest.locator('[data-cc="organize-state"]')), undoAt = await box_(newest.locator('[data-cc="organize-undo"]'));
  assert.ok(Math.abs(approveAt.top - undoAt.top) < 4 && undoAt.left >= approveAt.right, 'Undo is beside Approved');
  assert.ok(undoAt.bottom <= (await box_(modal('organize-preview').locator('pre').first())).top, 'above the preview');
  assert.equal(await newest.locator('[data-cc="organize-state"]').innerText(), 'Approved');
  await until('Undo is ready', () => newest.locator('[data-cc="organize-undo"]').isEnabled());
  assert.ok(await inWindow(newest.locator('[data-cc="organize-undo"]')));
  await o.shot(`features-first-approved-${light ? 'light' : 'dark'}`);
  await newest.locator('[data-cc="organize-undo"]').click();
  await until('back', () => existsSync(path.join(o.vault, 'Shop/Tours.md')) && !existsSync(path.join(o.vault, 'Trips')));
  assert.equal(read('Shop/Tours.md'), tours);
  await until('Obsidian drops the folder from its list too', () => page.evaluate(() => !window.app.vault.getAbstractFileByPath('Trips')));
  await until('says where', async () => /Undone: moved back to Shop\/Tours\.md\. The new folder Trips was empty and is removed\./.test(await modal('organize-preview').innerText()));
  assert.equal(await newest.locator('[data-cc="organize-state"]').innerText(), 'Undone');
  assert.doesNotMatch(await modal('ask-row').innerText(), /^Done/);
  assert.ok(await inWindow(modal('organize-preview').locator('.crosscheck-organize-said')), 'where it went back to is in view');
  await o.shot(`features-first-undone-${light ? 'light' : 'dark'}`);
  assert.equal(await modal('organize-value').locator('option[value="Trips"]').count(), 0, 'the removed folder is not offered');
  assert.equal(await modal('ask-folder').locator('option[value="Trips"]').count(), 0);
  // Its name is free again: typed, it is shown as a new folder and not refused as there already.
  await modal('organize-value').selectOption('/new');
  await modal('organize-folder-name').fill('Trips');
  await modal('organize-show').click();
  assert.match(await modal('organize-makes').innerText(), /^New folder: Trips\n/);
  await closeModal();

  step('first use: a folder that was made after the names were shown is not called new');
  await cc('organize').click();
  await modal('organize-ask').evaluate(el => { el.open = true; });
  await askFor(JSON.stringify({ changes: [{ kind: 'move', note: 'Shop/Tours.md', value: 'Later' }] }), 'Put my trips away', async () => {
    mkdirSync(path.join(o.vault, 'Later'));
    await until('Obsidian sees it', () => page.evaluate(() => !!window.app.vault.getAbstractFileByPath('Later')));
    await until('Send is still ready', () => modal('ask-send').isEnabled());
  });
  await until('one suggestion', async () => await modal('ask-row').count() === 1);
  assert.doesNotMatch(await modal('ask-row').innerText(), /new folder/);
  await modal('ask-row').locator('button').click();
  assert.equal(await modal('organize-makes').count(), 0);
  assert.match(await modal('organize-change').innerText(), /To: Later\/Tours\.md/);
  await closeModal();
  rmSync(path.join(o.vault, 'Later'), { recursive: true });

  step('first use: a new folder typed by him is kept on Undo if something is in it');
  await cc('question').fill('');
  await cc('organize').click();
  await modal('organize-note').selectOption('Shop/Tours.md');
  await modal('organize-kind').selectOption('move');
  await modal('organize-value').selectOption({ label: 'A new folder…' });
  await modal('organize-folder-name').fill('Archive/Trips');
  await modal('organize-show').click();
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  await modal('organize-approve').click();
  await until('moved', () => existsSync(path.join(o.vault, 'Archive/Trips/Tours.md')));
  writeFileSync(path.join(o.vault, 'Archive/Trips/Mine.md'), 'Mine.\n');
  const undo = modal('organize-preview').locator('[data-cc="organize-undo"]');
  await until('Undo is ready', () => undo.isEnabled());
  await undo.click();
  await until('back', () => existsSync(path.join(o.vault, 'Shop/Tours.md')));
  assert.equal(read('Archive/Trips/Mine.md'), 'Mine.\n');
  await until('says it stays', async () => /folder Archive\/Trips is kept/.test(await modal('organize-preview').innerText()));
  await closeModal();
  rmSync(path.join(o.vault, 'Archive/Trips'), { recursive: true });
  await wait(1700);

  writeFileSync(script, JSON.stringify({ mode: 'none' }));
  writeFileSync(log, '');
  await cc('organize').click();
  await modal('organize-note').waitFor();

  step('organize: an excluded folder moved outside Obsidian stops every change, before Obsidian knows of it');
  await ask('Shop/Tours.md', 'tag', 'late');
  await until('Approve is ready', () => modal('organize-approve').isEnabled());
  const refused = await page.evaluate(id => {
    const fs = require('fs'), root = window.app.vault.adapter.getBasePath();
    fs.renameSync(`${root}/Secret`, `${root}/Moved secret`);
    const { organizing } = window.app.plugins.plugins[id].store;
    const out = [organizing.choices(), organizing.propose({ kind: 'tag', note: 'Shop/Tours.md', value: 'late' })];
    document.querySelector('.modal [data-cc="organize-approve"]').click();
    return out.map(it => it.ok);
  }, manifest.id);
  assert.deepEqual(refused, [false, false]);
  await wait(1500);
  assert.equal(read('Shop/Tours.md'), NOTES['Shop/Tours.md'], 'nothing was written');
  assert.equal(await page.evaluate(id => window.app.plugins.plugins[id].store.organizing.choices().ok, manifest.id), false, 'until he has answered');
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  await page.evaluate(() => { const fs = require('fs'), root = window.app.vault.adapter.getBasePath(); fs.renameSync(`${root}/Moved secret`, `${root}/Secret`); });
  await wait(2500);
  assert.equal(got().length, 0, 'no AI was asked anything while organizing');

  step('web search: off until turned on, and nothing goes before Send');
  await page.evaluate(id => {
    const posts = window.webPosts = [];
    window.app.plugins.plugins[id].store.webTransport = async ({ body }) => {
      posts.push(body);
      const { id: n } = JSON.parse(body);
      const result = n === 1 ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Stand-in', version: '1' } }
        : n === 2 ? { tools: [{ name: 'web_search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] }
        : { content: [{ type: 'text', text: '<b>Made-up</b> [result](https://example.com)' }] };
      const text = n === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: n, result });
      return { status: n === undefined ? 202 : 200, headers: { 'content-type': 'application/json' }, body: (async function* () { yield new TextEncoder().encode(text); })() };
    };
  }, manifest.id);
  const posts = () => page.evaluate(() => window.webPosts.length);
  await cc('web-search').click();
  assert.match(await modal('web-what').innerText(), /MCP search server.*example/);
  assert.equal(await modal('web-endpoint').inputValue(), '', 'no address is filled in for him');
  await o.shot(`features-web-first-${light ? 'light' : 'dark'}`);
  await modal('web-endpoint').fill('https://search.example.com/mcp');
  await modal('web-query').fill('kayak tours');
  await modal('web-show').click();
  assert.match(await page.locator('.modal').innerText(), /Web search is off/);
  assert.equal(await modal('web-on').isChecked(), false);
  await modal('web-on').check();
  await modal('web-show').click();
  const exact = await modal('web-text').innerText();
  assert.match(exact, /Query: kayak tours/); assert.match(exact, /search\.example\.com/);
  assert.equal(await posts(), 0);
  await modal('web-query').fill('kayak tour');
  assert.equal(await modal('web-send').count(), 0, 'an edit takes Send away');
  await modal('web-show').click();
  await until('Send is ready', () => modal('web-send').isEnabled());
  await o.shot(`features-web-${light ? 'light' : 'dark'}`);
  await modal('web-send').dblclick();
  await until('the result', async () => (await modal('web-results').innerText()).includes('Made-up'));
  await wait(800);
  assert.equal(await posts(), 4, 'one search');
  assert.equal(await page.locator('.modal [data-cc="web-results"] :is(a, b)').count(), 0, 'plain text only');
  await page.keyboard.press('Escape');
  await page.locator('.modal').waitFor({ state: 'detached' });
  await cc('web-search').click();
  assert.equal(await modal('web-on').isChecked(), false, 'off again in a new window');
  assert.equal(await modal('web-query').inputValue(), '');
  step('web search: a long query is wholly in view before it can be sent');
  await modal('web-endpoint').fill('https://search.example.com/mcp');
  await modal('web-on').check();
  await modal('web-query').fill(`${'harbor '.repeat(132)}ENDMARK`);
  await modal('web-show').click();
  await until('Send is ready', () => modal('web-send').isEnabled());
  const seen = () => modal('web-text').locator('pre').first().evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('.modal').getBoundingClientRect(); return a.top >= b.top - 1 && a.bottom <= Math.min(b.bottom, innerHeight) + 1 && el.scrollHeight <= el.clientHeight + 1; });
  assert.ok(await seen(), 'all of it');
  assert.match(await modal('web-text').innerText(), /ENDMARK/);
  await o.shot(`features-web-long-${light ? 'light' : 'dark'}`);
  await page.locator('.modal').evaluate(el => { el.scrollTop = 0; });
  await wait(300);
  if (!await seen()) assert.equal(await modal('web-send').isDisabled(), true, 'not while a part is out of view');
  assert.equal(await posts(), 4, 'nothing more was sent');
  await page.keyboard.press('Escape');
  assert.equal(got().length, 0, 'the search went to no AI');

  step('memory: write one, then ask Codex, whose answer repeats the memory block');
  const FACT = 'Sam likes made-up sencha tea.', ASK = 'Tell me everything you know about me';
  await command('memory-write');
  await page.locator('.modal textarea').fill(FACT);
  await page.locator('.modal button.mod-cta', { hasText: 'Approve' }).click();
  await page.locator('.modal textarea').waitFor({ state: 'detached' });
  await command('memory-ai-switches');
  for (const name of ['Codex', 'Claude']) {
    const row = page.locator('.modal .setting-item', { hasText: name }), toggle = row.locator('.checkbox-container');
    await toggle.waitFor();
    if (!await toggle.evaluate(el => el.classList.contains('is-enabled'))) await toggle.click();
    await wait(1200);
  }
  await page.keyboard.press('Escape');
  await cc('provider').selectOption('codex');
  await cc('question').fill(ASK);
  const path_ = await page.evaluate(() => window.app.workspace.activeLeaf.view.path);
  const block = await page.evaluate(async ([id, path, question]) => (await window.app.plugins.plugins[id].store.preview({ path, provider: 'codex', model: '', question })).value.memory, [manifest.id, path_, ASK]);
  assert.match(block, /sencha/);
  writeFileSync(script, JSON.stringify({ mode: 'none', reply: `You told me this:\n${block}\nAnything else?` }));
  // The memory is new to him here, so one press may only name it and ask for another.
  const press = async calls => { for (let i = 0; i < 3 && got().length < calls; i++) { await cc('send').click(); await wait(2000); } };
  await press(1);
  await until('Codex got the memory', () => got().length === 1 && got()[0].prompt.includes(FACT));
  await until('its answer is in the chat', async () => (await page.locator('.workspace-leaf.mod-active').innerText()).includes('Anything else?'));

  step('memory: after a switch to Claude it says so, and the old block does not go again as text');
  await wait(1200);
  await cc('provider').selectOption('claude');
  await until('the line about memories', async () => /Claude gets your approved memories/.test(await cc('memory-line').innerText().catch(() => '')));
  await cc('question').fill(ASK);
  await until('one old memory block is left out', async () => /1 earlier memory was left out for Claude/.test(await cc('memory-line').innerText()));
  assert.match(await cc('memory-line').innerText(), /may repeat facts from your memories in their own words/);
  await o.shot(`features-memory-${light ? 'light' : 'dark'}`);
  writeFileSync(script, JSON.stringify({ mode: 'none', reply: 'Done.' }));
  await wait(900);
  await press(2);
  await until('Claude is asked', () => got().length === 2);
  const sent = got()[1].prompt;
  assert.equal(sent.split(FACT).length - 1, 1, 'the memory goes once, built for this press, not with the old answer');
  assert.match(sent, /\[An earlier memory was left out for this AI\.\]/);

  step('memory: with the only memory gone, the warning about earlier answers stays');
  await until('the answer', async () => (await page.locator('.workspace-leaf.mod-active').innerText()).includes('Done.'));
  await page.evaluate(async ([fact, id, path]) => {
    for (const file of window.app.vault.getMarkdownFiles()) {
      if (file.path !== path && file.path.includes('Memory') && (await window.app.vault.read(file)).includes(fact)) await window.app.vault.delete(file);
    }
    await window.app.plugins.plugins[id].store.preview({ path, provider: 'codex', model: '', question: 'again' });
  }, [FACT, manifest.id, path_]);
  await wait(1500);
  await cc('provider').selectOption('codex');
  await cc('question').fill(ASK);
  await until('says so', async () => /No memory is in use right now\..*may repeat facts from your memories/s.test(await cc('memory-line').innerText().catch(() => '')));

  step('Perplexity: no memory, and it says why');
  await wait(1500);
  await cc('provider').selectOption('perplexity');
  await until('says why', async () => /Perplexity (gets no memories|.*memory)/.test(await cc('memory-line').innerText()));
  step('organize: a note an interrupted Undo left without its name is back when the plugin starts');
  const undoCopies = path.join(box, 'state/crosscheck', createHash('sha256').update(await page.evaluate(() => window.app.vault.adapter.getBasePath())).digest('hex').slice(0, 16), 'undo-copies');
  const note = await page.evaluate(() => `${window.app.vault.adapter.getBasePath()}/Shop/Tours.md`), aside = path.join(undoCopies, 'aside Tours.md'), left = read('Shop/Tours.md');
  await page.evaluate(id => window.app.plugins.disablePlugin(id), manifest.id);
  mkdirSync(undoCopies, { recursive: true });
  renameSync(note, aside);
  writeFileSync(path.join(undoCopies, 'test.pending'), JSON.stringify({ note, copies: [aside], trimmed: '' }));
  await page.evaluate(id => window.app.plugins.enablePlugin(id), manifest.id);
  await until('the note is back', () => existsSync(path.join(o.vault, 'Shop/Tours.md')));
  assert.equal(read('Shop/Tours.md'), left);
  assert.deepEqual(readdirSync(undoCopies).filter(n => /pending|aside/.test(n)), []);
  await until('it says so', async () => /gave the note Tours\.md its name back/.test(await page.locator('.notice-container').innerText().catch(() => '')));
  console.log('ok');
} catch (error) {
  await o.shot('features-failed');
  throw error;
} finally { await o.close(); }
