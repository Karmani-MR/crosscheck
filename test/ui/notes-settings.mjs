// The settings for notes, in a real Obsidian with real choices in a real file and made-up questions in place of the finder's.
// Run with: node test/ui/notes-settings.mjs [light]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const look = process.argv.includes('light') ? 'light' : 'dark', entry = 'test/ui/notes-plugin.ts';
let o = await open({ entry, dark: look === 'dark' }), s;
const { vault } = o, folder = path.join(vault, '../private'), file = path.join(folder, 'notes.json');
const plugin = (fn, arg) => o.page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck, arg), [String(fn), arg]);
const saved = () => JSON.parse(readFileSync(file, 'utf8'));
const calls = name => plugin((p, name) => p.notes.calls.filter(c => c[0] === name).map(c => c.slice(1)), name);
const bounds = () => plugin(p => p.notes.rules.bounds());
const show = async () => { s = await o.openSettings(); s.setDefaultTimeout(8000); await s.locator('[data-cc="notes-settings"]').scrollIntoViewIfNeeded(); };
const until = async (what, check) => { for (let i = 0; i < 60; i++) { if (await check()) return; await wait(50); } assert.fail(`Never: ${what}`); };
const key = name => s.locator(`[data-key="${name}"]`);
const question = name => key(`question:${name}`);
const press = (row, name) => row.getByRole('button', { name, exact: false }).first().click();
const field = () => key('exclude').locator('input');
const typed = () => s.locator('[data-cc="notes-typed"]').innerText();
const reset = change => plugin((p, change) => { p.notes.asked = []; p.notes.calls = []; p.notes.rules.choose({ scope: '', folders: [], excluded: [], chats: false, leftOut: false, ...change }); for (const ai of ['codex', 'claude']) p.notes.rules.allow(ai, false); }, change);
const ask = asked => plugin((p, asked) => p.notes.ask(asked), asked);
const READ = 800;

const failed = [];
async function test(name, run) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  if (s.isClosed()) await show();
  try { await run(); console.log('ok', name); } catch (error) { failed.push(name); console.log('FAILED', name, error.message); await o.shot(`notes-failed-${failed.length}`, s).catch(() => {}); }
}
/** The section itself about this wide, whole. */
async function shots(name) {
  for (const [width, window] of [[900, 1201], [300, 576]]) {
    const own = s !== o.page;
    if (own) await s.setViewportSize({ width: window, height: width === 300 ? 5200 : 3000 });
    await wait(300);
    const el = s.locator('[data-cc="notes-settings"]'), over = await el.evaluate(el => [...el.querySelectorAll('*')].filter(it => it.checkVisibility() && it.scrollWidth > it.clientWidth + 1 && getComputedStyle(it).overflowX === 'visible' && getComputedStyle(it).display !== 'inline').map(it => it.className));
    assert.deepEqual(over, [], `${name}: wider than its place at ${width}`);
    if (own) await el.screenshot({ path: `artifacts/notes-${name}-${look}-${width}.png` }); else { await el.scrollIntoViewIfNeeded(); await o.shot(`notes-${name}-${look}-${o.version}`, s); break; }
  }
  if (s !== o.page) await s.setViewportSize({ width: 1100, height: 800 });
}
mkdirSync('artifacts', { recursive: true });

await show();
await test('everything is off until he chooses, and locked AIs say why', async () => {
  await s.locator('[data-cc="notes-settings"]').getByText('Each computer has its own permissions. Changing them here won’t change them on another computer.').waitFor();
  assert.equal(existsSync(file), false, 'nothing is written before he chooses');
  await plugin(p => {
    const own = (id, more) => ({ ...p.fake.providers[1], id, model: 'm1', memory: undefined, ...more });
    p.fake.providers.push(own('own-a', { name: 'Harbor AI (added)', own: { kind: 'online', name: 'Harbor AI', url: 'https://ai.example.com/v1', key: { env: 'K' } } }),
      own('own-b', { name: 'Script (added)', own: { kind: 'program', name: 'Script', file: '/bin/tool', args: [] } }),
      own('own-c', { name: 'Many (added)', model: 'openrouter/auto', own: { kind: 'online', name: 'Many', url: 'https://openrouter.ai/api/v1', key: { env: 'K' } } }));
    p.fake.emit();
  });
  assert.equal(await key('scope').locator('select:not([aria-hidden])').inputValue(), 'off');
  assert.match(await s.locator('[data-part="scope"] .setting-item-heading').innerText(), /^Which notes may be used\s*$/);
  assert.match(await key('scope').innerText(), /^Use notes from/);
  assert.equal(await s.getByRole('button', { name: 'Start again' }).count(), 0, 'only for choices that cannot be read');
  assert.deepEqual(await s.locator('[data-permission]').evaluateAll(all => all.map(el => [el.dataset.key, el.dataset.permission, el.querySelector('.checkbox-container').classList.contains('is-enabled')])),
    [['ai:perplexity', 'off', false], ['ai:codex', 'off', false], ['ai:claude', 'off', false], ['ai:own-a', 'off', false], ['ai:own-b', 'never', false], ['ai:own-c', 'never', false]]);
  assert.match(await key('ai:own-a').innerText(), /This service can pass your text on to other companies\. Crosscheck can't see that\./);
  // Perplexity can be allowed, only behind its own warning. This stand-in has none, so the switch stays shut.
  await key('ai:perplexity').locator('.checkbox-container').click({ force: true });
  assert.equal(await s.locator('.modal-container').count(), s === o.page ? 1 : 0, 'no warning opens without the app behind it');
  for (const id of ['own-b', 'own-c']) {
    assert.match(await key(`ai:${id}`).innerText(), /no notes in this version/);
    await key(`ai:${id}`).locator('.checkbox-container').click({ force: true });
  }
  assert.deepEqual(await calls('allow'), []);
  // Exclusions are folded away. Folding and unfolding them saves nothing.
  const fold = s.locator('[data-cc="notes-optional"]');
  assert.match(await fold.locator('summary').innerText(), /optional.*none added/);
  await fold.locator('summary').click();
  assert.equal(await fold.evaluate(el => el.open), false);
  await fold.locator('summary').click();
  assert.equal(await fold.evaluate(el => el.open), true);
  assert.deepEqual(await calls('choose'), []);
  assert.equal(existsSync(file), false, 'folding writes nothing');
  assert.ok((await s.locator('[data-cc="notes-exclusions"]').innerText()).includes('Exclude a folder rather than a single note for anything that must never be used. If another program renames or copies files, or files change while Obsidian is closed, check this list.'));
  await shots('start');
});

await test('a scope alone gives nothing, an allowed AI opens it, and off counts at once', async () => {
  await reset();
  await key('scope').locator('select:not([aria-hidden])').selectOption('whole');
  assert.equal((await bounds()).whole, false);
  assert.match(await key('scope').innerText(), /No AI gets notes until you allow one below/);
  await key('ai:codex').locator('.checkbox-container').click();
  await until('open', async () => (await bounds()).whole);
  assert.deepEqual([saved().scope, Object.keys(saved().ais)], ['whole', ['codex']]);
  assert.match(await key('ai:codex').getAttribute('data-permission'), /on/);
  await key('ai:codex').locator('.checkbox-container').click();
  await until('closed', async () => !(await bounds()).whole);
});

await test('folders are picked in the window of the settings', async () => {
  await reset();
  await key('scope').locator('select:not([aria-hidden])').selectOption('folders');
  await key('add-folder').locator('button').click();
  await s.locator('.prompt input').fill('Harbor');
  await s.keyboard.press('Enter');
  await key('folder:Harbor').waitFor();
  assert.deepEqual(saved().folders, ['Harbor']);
  await key('folder:Harbor').locator('.clickable-icon').click();
  await key('folder:Harbor').waitFor({ state: 'detached' });
  assert.deepEqual(saved().folders, []);
});

await test('an exclusion counts once it is finished, never while he types', async () => {
  await reset({ scope: 'whole' });
  await plugin(p => { p.notes.rules.allow('codex', true); p.notes.calls = []; });
  await field().click();
  await s.keyboard.type('Priv', { delay: 20 });
  // Whatever changes around it, the cursor stays.
  await s.keyboard.press('ArrowLeft');
  await plugin(p => { p.notes.rules.choose({ excluded: ['Old'] }); p.fake.emit(); });
  await key('excluded:Old').waitFor();
  assert.deepEqual(await field().evaluate(el => [el === el.ownerDocument.activeElement, el.selectionStart, el.value]), [true, 3, 'Priv']);
  await s.keyboard.press('End');
  await s.keyboard.type('ate');
  assert.match(await typed(), /"Private" is not excluded yet\. Press Enter to exclude it\./);
  assert.deepEqual(await calls('choose'), []);
  await s.keyboard.press('Enter');
  await key('excluded:Private').waitFor();
  assert.deepEqual([saved().excluded, await field().inputValue(), await typed()], [['Old', 'Private'], '', '']);
  assert.deepEqual(await calls('choose'), [[{ excluded: ['Old', 'Private'] }]]);
});

await test('an unfinished exclusion cannot grant access; Enter and the next choice are separate', async () => {
  await reset();
  await field().fill('Private');
  const scope = key('scope').locator('select:not([aria-hidden])');
  await scope.focus();
  await scope.selectOption('whole');
  assert.deepEqual([saved().scope, saved().excluded, await field().inputValue(), await calls('choose')], ['', [], 'Private', []]);
  await field().press('Enter');
  assert.deepEqual([saved().scope, saved().excluded], ['', ['Private']]);
  await scope.selectOption('whole');
  await until('both', () => saved().scope === 'whole');
  await plugin(p => { p.notes.calls = []; });
  await field().click();
  await s.keyboard.type('Trips');
  const grant = key('ai:codex').locator('.checkbox-container');
  for (const activate of [() => grant.click(), () => grant.dblclick()]) {
    await activate();
    await wait(300);
    assert.deepEqual(await plugin(p => p.notes.calls), []);
    assert.deepEqual([saved().excluded, saved().ais, await field().inputValue()], [['Private'], {}, 'Trips']);
    assert.equal(await plugin(p => p.notes.rules.allowed('codex')), false);
    assert.match(await key('exclude').innerText(), /Press Enter in the exclusion field first/);
  }
  await field().press('Enter');
  await key('excluded:Trips').waitFor();
  const added = ['choose', { excluded: ['Private', 'Trips'] }];
  assert.deepEqual(await plugin(p => p.notes.calls), [added]);
  assert.equal(await plugin(p => p.notes.rules.allowed('codex')), false);
  assert.deepEqual(saved().ais, {});
  await grant.click();
  assert.deepEqual(await plugin(p => p.notes.calls), [added, ['allow', 'codex', true]]);
  assert.equal(await plugin(p => p.notes.rules.allowed('codex')), true);
  assert.deepEqual(Object.keys(saved().ais), ['codex']);
  assert.deepEqual(saved().excluded, ['Private', 'Trips']);
  await field().click();
  await s.keyboard.type('Harbor');
  await s.keyboard.press('Tab');
  await key('excluded:Harbor').waitFor();
});

await test('an unclear exclusion blocks broader permissions but allows narrowing', async () => {
  await reset({ scope: 'folders', folders: ['Trips'], chats: true });
  const scope = key('scope').locator('select:not([aria-hidden])');
  await field().fill('../Private');
  await scope.selectOption('whole');
  assert.deepEqual([saved().scope, await scope.inputValue()], ['folders', 'folders']);
  await key('ai:codex').locator('.checkbox-container').click();
  assert.equal(await plugin(p => p.notes.rules.allowed('codex')), false);
  await key('chats').locator('.checkbox-container').click();
  assert.equal(saved().chats, false);
  await key('chats').locator('.checkbox-container').click();
  assert.equal(saved().chats, false);
  await scope.selectOption('off');
  assert.equal(saved().scope, 'off');
  assert.equal(await field().inputValue(), '../Private');
  await field().fill('');
});

await test('an empty or unclear entry changes nothing', async () => {
  await reset({ excluded: ['Private'] });
  for (const text of ['  ', '../Private', 'Private?']) {
    await field().fill(text);
    await s.keyboard.press('Enter');
    assert.deepEqual(saved().excluded, ['Private'], text);
  }
  assert.match(await key('exclude').innerText(), /doesn't clearly name a folder or note/);
  await field().fill('');
  // The name of a note, as Obsidian shows it.
  await field().fill('Notes/Weather policy');
  await s.keyboard.press('Enter');
  assert.deepEqual(saved().excluded, ['Private', 'Notes/Weather policy.md']);
});

for (const [how, close] of [
  ['with Obsidian\'s own call', () => o.closeSettings()],
  ...o.version < '1.16' ? [['with Escape', async () => { await s.keyboard.press('Escape'); await wait(1000); }]] : [],
  ['with the close button', async () => { await s.locator(s === o.page ? '.modal-container .modal-close-button' : '.titlebar-button.mod-close').click({ noWaitAfter: true }).catch(() => {}); await wait(1000); }],
]) await test(`closing the settings ${how} while he types keeps the old exclusions and the text`, async () => {
  await reset({ scope: 'whole', excluded: ['Private'] });
  await field().click();
  await s.keyboard.type('Priv');
  await close();
  await until('closed', () => o.page.context().pages().length === 1);
  await wait(300);
  assert.deepEqual(saved().excluded, ['Private']);
  await show();
  assert.equal(await field().inputValue(), 'Priv');
  assert.match(await typed(), /not excluded yet/);
  await field().fill('');
});

await test('what he chose just before the settings close is saved', async () => {
  await reset();
  await s.evaluate(() => {
    const el = document.querySelector('[data-key="scope"] select');
    el.value = 'whole';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await o.closeSettings();
  assert.equal(saved().scope, 'whole');
  await show();
  assert.equal(await key('scope').locator('select:not([aria-hidden])').inputValue(), 'whole');
});

await test('taking an exclusion out warns first', async () => {
  await reset({ excluded: ['Private', 'Old'] });
  await key('excluded:Private').locator('.clickable-icon').click();
  assert.match(await s.locator('[data-cc="notes-warning"]').innerText(), /^Crosscheck will no longer protect "Private"\. If it was renamed, add the new name to this list first\.$/);
  await press(key('excluded:Private'), 'Remove');
  assert.deepEqual(saved().excluded, ['Private', 'Old'], 'the second half of a double click');
  await press(key('excluded:Private'), 'Keep');
  assert.equal(await s.locator('[data-cc="notes-warning"]').count(), 0);
  await key('excluded:Private').locator('.clickable-icon').click();
  await wait(READ);
  await press(key('excluded:Private'), 'Remove');
  await key('excluded:Private').waitFor({ state: 'detached' });
  assert.deepEqual(saved().excluded, ['Old']);
});

const long = Array.from({ length: 502 }, (_, i) => `Trips/Note ${i}.md`);
const all = [
  { entry: 'Diary', why: 'other', unknown: true, print: 'd1', now: ['Diary', 'Notes/Weather policy.md'] },
  { entry: 'Private', why: 'moved', print: 'p1', now: ['Older', ...long] },
  { entry: 'Old', why: 'gone', unknown: true, print: 'o1', now: ['Old'] },
  { entry: 'Plan', why: 'note', print: 'n1', now: ['Plan.md'] },
  { entry: 'Private!', why: 'unreadable', print: 'u1', now: [] },
];
await test('questions are asked while notes are off, with the approved words', async () => {
  await reset({ excluded: all.map(it => it.entry) });
  await ask(all);
  const words = async name => (await question(name).innerText()).replace(/\s+/g, ' ');
  assert.match(await words('Diary'), /Something was deleted or moved out of "Diary", and Crosscheck can't tell where it is now\. Found so far: Notes\/Weather policy Correct also excludes this place, but you still have to answer\. Confirm only if the AIs you allowed may use what is gone\./);
  assert.match(await s.locator('[data-part="questions"]').innerText(), /^Needs your answer\s+No notes are used until you answer these\./);
  assert.match(await words('Old'), /Crosscheck can't find this folder or note any more\. If it was renamed outside Obsidian, its notes are not protected under the new name\. Add the new name to this list before you confirm\./);
  assert.deepEqual(await question('Plan').locator('li').allInnerTexts(), ['Plan (note)']);
  assert.match(await words('Private'), /The whole folder "Older"/);
  assert.match(await words('Private'), /and 498 more/);
  assert.equal(await question('Private').locator('li').count(), 6);
  const offered = async name => question(name).locator('[data-answer]').evaluateAll(all => all.map(el => el.dataset.answer));
  assert.deepEqual([await offered('Diary'), await offered('Private'), await offered('Old'), await offered('Plan'), await offered('Private!')],
    [['correct', 'confirm', 'remove'], ['correct', 'confirm', 'remove'], ['confirm', 'remove'], ['correct', 'remove'], ['remove']]);
  assert.equal(await key('excluded:Private').locator('.clickable-icon').count(), 0, 'it cannot be taken out past the question');
  await ask([{ entry: 'Private', why: 'moved', print: 'p2', now: ['Older'] }]);
  assert.match(await words('Private'), /If you confirm, the AIs you allowed can use notes in "Older"\./);
  await ask(all);
  await shots('questions');
});

await test('an answer hands over the question as it was on the screen', async () => {
  await reset({ excluded: ['Private', 'Diary'] });
  await ask([all[1]]);
  await wait(READ);
  await press(question('Private'), 'Correct');
  await question('Private').waitFor({ state: 'detached' });
  assert.deepEqual(await calls('correct'), [[all[1]]]);
  assert.equal(saved().excluded.length, 504);
  await ask([all[0]]);
  await wait(READ);
  await press(question('Diary'), 'Correct');
  await s.getByText('The places were added. Now confirm or remove it.').waitFor();
  assert.equal(await question('Diary').count(), 1, 'it is still there');
  await wait(READ);
  await press(question('Diary'), 'Confirm');
  await question('Diary').waitFor({ state: 'detached' });
  assert.deepEqual(await calls('confirm'), [[all[0]]]);
  assert.equal(await s.locator('[data-cc="notes-error"]').innerText(), '');
});

await test('removing the exclusion of a question warns first and gives it up', async () => {
  await reset({ excluded: ['Private'] });
  await ask([all[1]]);
  await wait(READ);
  await press(question('Private'), 'Remove');
  assert.match(await question('Private').innerText(), /Crosscheck will no longer protect "Private"\. If it was renamed, add the new name to this list first\./);
  assert.deepEqual(await calls('giveUp'), []);
  await shots('warning');
  await wait(READ);
  await press(question('Private'), 'Remove');
  await question('Private').waitFor({ state: 'detached' });
  assert.deepEqual([await calls('giveUp'), saved().excluded], [[[all[1]]], []]);
});

await test('an answer that does not apply or is not saved leaves the question', async () => {
  await reset({ excluded: ['Old'] });
  await ask([all[2]]);
  await wait(READ);
  await plugin(p => { p.notes.next = false; });
  await press(question('Old'), 'Confirm');
  await s.getByText('Something changed. Look at the question again.').waitFor();
  assert.deepEqual([(await calls('confirm')).length, await question('Old').count()], [1, 1], 'it never answers by itself');
  await wait(READ);
  await plugin(p => { p.notes.next = new Error('Your answer could not be saved.'); });
  await press(question('Old'), 'Confirm');
  await s.getByText('Your answer could not be saved.').waitFor();
  assert.equal(await question('Old').count(), 1);
});

await test('Confirm is there only while the exclusion is still in the list', async () => {
  const gone = { entry: 'Old', why: 'gone', print: 'g1', now: [] };
  const lost = { entry: 'Diary', why: 'moved', print: 'd1', now: ['Notes/Weather policy.md'], unknown: true };
  const answers = name => question(name).getByRole('button').allTextContents();
  // Another spelling is still the same exclusion.
  await reset({ excluded: ['old', 'Diary'] });
  await ask([gone, lost]);
  assert.deepEqual([await answers('Old'), await answers('Diary')], [['Confirm', 'Remove'], ['Correct', 'Confirm', 'Remove']]);
  // The finder can refuse although the button was there.
  await wait(READ);
  await plugin(p => { p.notes.next = false; });
  await press(question('Old'), 'Confirm');
  await s.getByText('Something changed. Look at the question again.').waitFor();
  assert.equal(await question('Old').count(), 1, 'refused, so it is still open');
  // Taken out, and replaced with something that is not the same.
  await plugin(p => p.notes.rules.choose({ excluded: ['Diary/'] }));
  await question('Old').getByText('It is no longer in the list below').waitFor();
  assert.deepEqual([await answers('Old'), await answers('Diary')], [['Remove'], ['Correct', 'Remove']]);
  assert.equal(await s.getByText('Confirm only if').count(), 0);
  await wait(READ);
  await press(question('Old'), 'Remove');
  const warning = question('Old').locator('[data-cc="notes-warning"]');
  assert.equal(await warning.innerText(), 'Crosscheck will stop asking about "Old". What is still on your list stays protected. Anything else that was in it is no longer protected.');
  await shots('replaced');
  // With nothing left on the list, nothing stays protected.
  await plugin(p => p.notes.rules.choose({ excluded: [] }));
  await question('Old').getByText('Crosscheck will no longer protect "Old"').waitFor();
  await plugin(p => p.notes.rules.choose({ excluded: ['Diary/'] }));
  await question('Old').getByText('Crosscheck will stop asking').waitFor();
  await wait(READ);
  await press(question('Old'), 'Remove');
  await question('Old').waitFor({ state: 'detached' });
  assert.deepEqual([(await calls('giveUp')).length, saved().excluded], [1, ['Diary/']]);
});

await test('Remove takes out the exclusion in every spelling', async () => {
  await reset({ excluded: ['private', './Private', 'Private/', 'Diary'] });
  await ask([{ entry: 'Private', why: 'gone', print: 'p', now: [] }]);
  assert.deepEqual(await question('Private').getByRole('button').allTextContents(), ['Confirm', 'Remove']);
  assert.equal(await s.locator('[data-part="excluded"]').getByText('It has an open question above.').count(), 2);
  await wait(READ);
  await press(question('Private'), 'Remove');
  await question('Private').getByText('Crosscheck will no longer protect "Private"').waitFor();
  assert.match(await question('Private').innerText(), /"Private\/" still protects the folder, but AIs may now use notes moved out of it/);
  await wait(READ);
  await press(question('Private'), 'Remove');
  await question('Private').waitFor({ state: 'detached' });
  assert.deepEqual(saved().excluded, ['Private/', 'Diary']);
});

await test('a question that changes under his finger is not answered', async () => {
  await reset({ excluded: ['Private'] });
  await ask([all[1]]);
  await wait(READ);
  const button = question('Private').getByRole('button', { name: 'Confirm' });
  const { x, y, width, height } = await button.boundingBox();
  await ask([{ ...all[1], print: 'p3', now: ['Older'] }]);
  await s.mouse.click(x + width / 2, y + height / 2);
  await question('Private').getByRole('button', { name: 'Confirm' }).click();
  assert.deepEqual(await calls('confirm'), []);
  await wait(READ);
  await question('Private').getByRole('button', { name: 'Confirm' }).click();
  await until('answered', async () => (await calls('confirm')).length === 1);
  assert.equal((await calls('confirm'))[0][0].print, 'p3');
});

await test('a folder with templates is named as such and cannot be removed here', async () => {
  await reset();
  await plugin(p => { p.notes.guarded = ['Forms']; });
  await ask([{ entry: 'Forms', why: 'moved', print: 'f', now: ['Sheets'] }]);
  assert.match(await question('Forms').innerText(), /It comes from your templates folder in Obsidian's settings/);
  assert.equal(await question('Forms').getByRole('button', { name: 'Remove' }).count(), 0);
  // It is not in his own list, so Correct adds the place instead of replacing the entry.
  await question('Forms').getByText('Correct also excludes this place.', { exact: true }).waitFor();
  await ask([{ entry: 'Forms', why: 'moved', print: 'g', now: ['Sheets'], unknown: true }]);
  await question('Forms').getByText('Correct also excludes this place, but you still have to answer.').waitFor();
  await wait(READ);
  await press(question('Forms'), 'Correct');
  await s.getByText('The places were added. Now confirm it.').waitFor();
  assert.deepEqual([await question('Forms').count(), saved().excluded], [1, ['Sheets']]);
  await ask([{ entry: 'Forms', why: 'moved', print: 'h', now: ['Papers'] }]);
  await wait(READ);
  await press(question('Forms'), 'Correct');
  await question('Forms').waitFor({ state: 'detached' });
  assert.deepEqual(saved().excluded, ['Sheets', 'Papers']);
  await plugin(p => { p.notes.guarded = []; });
});

await test('a long list of exclusions shows the first few', async () => {
  await reset({ excluded: long });
  const rows = s.locator('[data-part="excluded"] .setting-item');
  assert.equal(await rows.count(), 6);
  await s.getByRole('button', { name: 'and 497 more' }).click();
  assert.equal(await rows.count(), 502);
  await reset();
});

await test('while it reads, and if it could not start', async () => {
  await plugin(p => { p.notes.ready = false; p.notes.emit(); });
  assert.equal(await s.locator('[data-part="top"]').innerText(), 'Still reading your notes.');
  await plugin(p => { p.notes.ready = true; p.notes.questions = () => { throw new Error('x'); }; p.notes.emit(); });
  assert.match(await s.locator('[data-part="top"]').innerText(), /can't check your exclusions right now, so it gives out no notes/);
  await plugin(p => { delete p.notes.questions; p.notes.emit(); });
});

await test('choices that cannot be read can be started again, in two steps, and the old file stays', async () => {
  await reset({ scope: 'whole', excluded: ['Private'] });
  const damaged = readFileSync(file, 'utf8').slice(0, -9), others = () => readdirSync(folder).filter(it => it.startsWith('notes-damaged'));
  writeFileSync(file, damaged);
  await plugin(p => { p.notes.rules.load(); });
  await ask([all[2]]);
  const problem = s.locator('[data-cc="notes-problem"]'), warning = s.locator('[data-cc="notes-warning"]'), again = () => key('state').getByRole('button', { name: 'Start again' });
  assert.equal(await problem.innerText(), "Crosscheck can't read your choices for notes, so no notes are used.");
  assert.equal(await s.locator('[data-part="questions"] button').count(), 0);
  await s.getByText('Start again first. Then you can answer these.').waitFor();
  // What he types cannot be kept in a list that cannot be read, so it stays in the field.
  await field().fill('Trips');
  await s.keyboard.press('Enter');
  assert.deepEqual([await field().inputValue(), readFileSync(file, 'utf8')], ['Trips', damaged]);
  assert.match(await typed(), /"Trips" is not excluded yet/);
  assert.equal(await s.getByText("Crosscheck can't read your choices").count(), 1, 'said once');
  await shots('damaged');
  await again().click();
  assert.equal(await warning.innerText(), 'This clears your choices, also the folders you never want used. Add those again before you choose any notes.');
  await shots('start-again');
  await wait(READ);
  await key('state').getByRole('button', { name: 'Cancel' }).click();
  await warning.waitFor({ state: 'detached' });
  await again().dblclick();
  await warning.waitFor();
  await wait(200);
  assert.deepEqual([await calls('startAgain'), await warning.count(), readFileSync(file, 'utf8')], [[], 1, damaged], 'the second half of a double click');
  // The old file cannot be kept: nothing changes, and it says so.
  await plugin(p => { const fs = require('fs'); p.rename = fs.renameSync; fs.renameSync = () => { throw new Error('/secret'); }; });
  await wait(READ);
  await again().click();
  await s.getByText("The old file couldn't be kept under another name, so nothing was changed.").waitFor();
  await plugin(p => { require('fs').renameSync = p.rename; });
  assert.deepEqual([readFileSync(file, 'utf8'), others(), await problem.count()], [damaged, [], 1]);
  await again().click();
  await wait(READ);
  await again().click();
  await problem.waitFor({ state: 'detached' });
  const [name] = others();
  assert.deepEqual([others().length, readFileSync(path.join(folder, name), 'utf8'), saved().scope, saved().excluded, saved().ais], [1, damaged, 'off', [], {}]);
  assert.ok((await key('cleared').innerText()).includes(`"${name}"`), 'the page names the old file');
  assert.equal((await key('list-cleared').innerText()).trim(), 'Your list was cleared. Add your folders again.');
  assert.equal(await question('Old').count(), 1, 'an open question stays');
  assert.equal(await field().inputValue(), 'Trips');
  assert.equal(await key('scope').locator('select:not([aria-hidden])').inputValue(), 'off');
  await shots('cleared');
  await o.closeSettings();
  await show();
  await key('list-cleared').waitFor();
  await field().click();
  await s.keyboard.press('Enter');
  await key('excluded:Trips').waitFor();
  await key('list-cleared').waitFor({ state: 'detached' });
  await key('scope').locator('select:not([aria-hidden])').selectOption('whole');
  await key('list-cleared').waitFor({ state: 'detached' });
  await key('cleared').waitFor({ state: 'detached' });
  assert.deepEqual([saved().excluded, others()], [['Trips'], [name]]);
});

await test('a missing choices file needs an explicit answer; an inaccessible folder offers retry', async () => {
  await reset({ scope: 'whole', excluded: ['Private'] });
  renameSync(file, file + '.aside');
  // The previous damaged backup belongs to another scenario.
  for (const name of readdirSync(folder).filter(n => n.startsWith('notes-damaged-'))) renameSync(path.join(folder, name), path.join(folder, name + '.aside'));
  await plugin(p => p.notes.rules.load());
  await key('cleared').getByText(/can’t find your earlier choices/).waitFor();
  await press(key('cleared'), 'I have no exclusions');
  await key('cleared').waitFor({ state: 'detached' });
  assert.equal(saved().scope, 'off');
  await plugin(p => { p.notes.oldFolder = p.notes.folder; p.notes.folder = p.notes.folder + '/notes.json'; p.notes.rules.load(); });
  assert.doesNotMatch(await key('state').innerText(), /notes.json|ENOTDIR/);
  await plugin(p => { p.notes.folder = p.notes.oldFolder; });
  await press(key('state'), 'Try again');
  await key('state').waitFor({ state: 'detached' });
});

await test('if it cannot be saved nothing is open, and he can save again, also after a restart', async () => {
  await reset({ scope: 'whole' });
  await plugin(p => p.notes.rules.allow('codex', true));
  // The choices can be read and nothing can be written.
  chmodSync(folder, 0o500);
  await field().fill('Private');
  await s.keyboard.press('Enter');
  await s.locator('[data-cc="notes-problem"]').waitFor();
  assert.equal(await s.locator('[data-cc="notes-problem"]').innerText(), 'This could not be saved, so no AI gets notes. What you chose is still here: save it again.');
  await key('excluded:Private').waitFor();
  assert.deepEqual([(await bounds()).whole, await plugin(p => p.notes.rules.allowed('codex')), await key('ai:codex').getAttribute('data-active-permission')], [false, false, 'off']);
  assert.equal(await key('ai:codex').getAttribute('data-permission'), 'on');
  assert.match(await key('ai:codex').innerText(), /Off now/);
  assert.deepEqual(await key('state').getByRole('button').allTextContents(), ['Save again'], 'nothing is cleared that can be read');
  await shots('not-saved');
  await key('state').locator('button').click();
  await wait(200);
  assert.equal((await bounds()).whole, false);
  chmodSync(folder, 0o700);
  await o.closeSettings();
  await o.close({ keep: true });
  o = await open({ entry, vault, dark: look === 'dark' });
  await show();
  assert.match(await s.locator('[data-cc="notes-problem"]').innerText(), /could not be saved before Obsidian closed, so no AI gets notes/);
  assert.equal((await bounds()).whole, false);
  await key('state').locator('button').click();
  await s.locator('[data-cc="notes-problem"]').waitFor({ state: 'detached' });
  assert.deepEqual([(await bounds()).whole, await plugin(p => p.notes.rules.allowed('codex'))], [true, true]);
});

await test('a choice that cannot be checked against the disk is refused and stays closed after a restart', async () => {
  await reset({ scope: 'whole' });
  await plugin(p => p.notes.rules.allow('codex', true));
  // A file where the folder was: the choices cannot be read at all.
  renameSync(folder, `${folder}-kept`);
  writeFileSync(folder, '');
  try {
    await field().fill('Private');
    await s.keyboard.press('Enter');
    await s.locator('[data-cc="notes-problem"]').waitFor();
    assert.match(await s.locator('[data-cc="notes-problem"]').innerText(), /recovery lock changed\. No AI gets notes here\. Restart Obsidian/);
    assert.equal((await bounds()).whole, false);
  } finally {
    rmSync(folder);
    renameSync(`${folder}-kept`, folder);
  }
  await o.closeSettings();
  await o.close({ keep: true });
  o = await open({ entry, vault, dark: look === 'dark' });
  await show();
  assert.match(await s.locator('[data-cc="notes-problem"]').innerText(), /could not be saved before Obsidian closed, so no AI gets notes/);
  assert.deepEqual([(await bounds()).whole, await plugin(p => p.notes.rules.allowed('codex'))], [false, false]);
  await key('state').locator('button').click();
  await s.locator('[data-cc="notes-problem"]').waitFor({ state: 'detached' });
});

await test('a pending switch cannot follow an added AI to another address or a blocked model', async () => {
  await reset({ scope: 'whole', excluded: ['Private'] });
  await plugin(p => {
    const own = { kind: 'online', name: 'Demo', url: 'https://example.invalid/v1', key: { env: 'UNUSED' } };
    p.fake.providers.push({ ...p.fake.providers[1], id: 'own-demo', name: 'Demo', own, model: 'one' });
    p.fake.emit();
  });
  const row = key('ai:own-demo'), summary = s.locator('[data-cc="pending-permissions"]');
  chmodSync(folder, 0o500);
  try { await row.locator('.checkbox-container').click(); } finally { chmodSync(folder, 0o700); }
  assert.equal(await row.getAttribute('data-permission'), 'on');
  assert.match(await summary.innerText(), /Demo/);
  await plugin(p => { p.fake.providers.find(it => it.id === 'own-demo').model = 'openrouter/auto'; p.fake.emit(); });
  assert.equal(await row.getAttribute('data-permission'), 'never');
  assert.doesNotMatch(await summary.innerText(), /Demo/);
  await plugin(p => {
    const demo = p.fake.providers.find(it => it.id === 'own-demo');
    demo.model = 'one';
    demo.own.url = 'https://other.invalid/v1';
    p.fake.emit();
  });
  assert.equal(await row.getAttribute('data-permission'), 'off');
  assert.doesNotMatch(await summary.innerText(), /Demo/);
  await press(key('state'), 'Save again');
  await summary.waitFor({ state: 'detached' });
  assert.equal(await plugin(p => p.notes.rules.allowed('own-demo')), false);
  assert.deepEqual(saved().excluded, ['Private']);
});

console.log(`Obsidian ${o.version}, ${look}. Settings in ${s === o.page ? 'the main window' : 'a window of their own'}.`);
const { errors } = o;
await o.close();
assert.deepEqual(errors, []);
assert.deepEqual(failed, []);
