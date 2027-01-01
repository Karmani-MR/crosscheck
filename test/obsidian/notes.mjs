// Notes for a question in a real Obsidian, with the real store and a stand-in tool that writes down exactly what it got. All notes are made up.
import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'notes-test-')), script = path.join(box, 'script.json'), log = path.join(box, 'log');
const env = { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, 'state') };
writeFileSync(script, JSON.stringify({ mode: 'none' }));
// As in context-defaults.mjs, only the exact Claude model-list handshake is not a question.
const modelArgs = ['--print', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--tools', '',
  '--strict-mcp-config', '--disallowedTools', 'mcp__*', '--disable-slash-commands', '--no-session-persistence',
  '--input-format', 'stream-json'];
const modelHello = '{"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}\n';
const isModelList = call => call.flavor === 'claude' && call.prompt === modelHello
  && JSON.stringify(call.args) === JSON.stringify(modelArgs);
const got = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(call => !isModelList(call)) : [];
const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } if (o) await o.shot('notes-timeout'); throw new Error(`Timed out: ${what}`); };
const step = name => console.log('-', name);

// Marked words that may never reach the tool or a file of the plugin.
const NOTES = {
  'Shop/Rain.md': '# Rain\n\nA kayak tour is cancelled without cost when there is thunder. ALLOWED-RAIN',
  'Shop/Prices.md': '# Prices\n\nThe cost of a kayak tour for two is 48, also after thunder. ALLOWED-PRICES\n\nThe booking service uses sk-proj-SECRETKEY9876543210abcdefgh for its page.',
  'Shop/Guest.md': '# Guest\n\nThe cost of the kayak tour for Ada and thunder, phone +49 151 23456789. MARK-PERSONAL',
  'Shop/Never.md': '---\ncrosscheck-context: false\n---\nA kayak tour nobody may read about. MARK-NEVER',
  'Private/Diary.md': 'A kayak tour of my own. MARK-PRIVATE',
  'Elsewhere/Kayak.md': 'Another kayak tour. MARK-ELSEWHERE',
};
const MARKS = ['MARK-PERSONAL', 'MARK-NEVER', 'MARK-PRIVATE', 'MARK-ELSEWHERE', 'SECRETKEY'];

// Existing install with no choices: fresh profiles now start with whole-vault notes.
const demo = path.join(mkdtempSync(path.join(tmpdir(), 'obsidian-test-')), 'Demo');
cpSync(path.join(root, 'test/obsidian/vault'), demo, { recursive: true });
const pluginDir = path.join(demo, '.obsidian/plugins', manifest.id);
mkdirSync(pluginDir, { recursive: true });
writeFileSync(path.join(pluginDir, 'data.json'), '{}');
let o = await open({ vault: demo, env, size: process.env.SIZE ?? '1440x900', dark: process.argv[2] !== 'light' });
const store = (work, arg) => o.page.evaluate(([id, source, arg]) => (0, eval)(`(${source})`)(window.app.plugins.plugins[id].store, arg), [manifest.id, String(work), arg]);
for (const [name, text] of Object.entries(NOTES)) { mkdirSync(path.join(o.vault, path.dirname(name)), { recursive: true }); writeFileSync(path.join(o.vault, name), text); }
await until('Obsidian lists the notes', () => o.page.evaluate(names => names.every(name => window.app.vault.getAbstractFileByPath(name)), Object.keys(NOTES)));
await store((store, file) => { for (const id of ['codex', 'claude', 'perplexity']) store.setProvider(id, { file }); }, path.join(root, 'test/fixtures/fake-tool.mjs'));
const chat = await store(async store => (await store.createPage({ title: 'Kayak shop', goal: 'Open in April.' })).value);
await o.page.evaluate(async chat => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: chat } }); }, chat);
await wait(1500);
const ui = work => o.page.evaluate(([id, source]) => (0, eval)(`(${source})`)(window.app.plugins.plugins[id].store.notes), [manifest.id, String(work)]);
const cc = name => o.page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`), list = cc('context');
const shown = async () => ({ text: await list.innerText(), rows: await list.locator('li').evaluateAll(rows => rows.map(row => ({ key: row.dataset.key, state: row.dataset.state, text: row.innerText.replace(/\n/g, ' ') }))) });
const row = key => list.locator(`li[data-key="${key}"]`);
const reached = () => { const all = JSON.stringify(got()); return MARKS.filter(mark => all.includes(mark)); };

const files = folder => readdirSync(folder, { recursive: true }).map(name => path.join(folder, name)).filter(file => statSync(file).isFile());
/** Send pauses for a moment after its text changes, also a change that comes by itself. */
const calm = async () => {
  let was, since;
  await until('Send is still', async () => {
    const now = `${await cc('send').getAttribute('aria-disabled')} ${await cc('packet').inputValue()}`;
    if (now !== was) [was, since] = [now, Date.now()];
    return now.startsWith('false') && Date.now() - since >= 800;
  });
};
// The line keeps its words when it is hidden, so only a line on screen counts.
const turnedAway = () => o.page.evaluate(() => [...window.app.workspace.activeLeaf.view.containerEl.querySelectorAll('.crosscheck-error')].some(line => line.offsetParent && /had only just changed/.test(line.textContent)));
/** One press that the chat takes up. The pause can begin between looking at the button and pressing it, and such a press does not count. */
const pressSend = async () => {
  for (let i = 0; i < 5; i++) {
    await calm();
    await cc('send').click();
    await wait(100);
    if (!await turnedAway()) return;
  }
  throw new Error('Send turned every press away');
};
/** Sends, also if the first press only shows the text. */
const send = async () => {
  const before = got().length, draft = await question.inputValue();
  await pressSend();
  await wait(1000);
  // A successful send can clear the question before the tool logs it.
  // Only press again for a review of this same draft, never for a slow receipt.
  await until('a receipt or a review', async () => got().length > before ||
    (await cc('packet').isVisible() && await cc('notice').isVisible() &&
      await cc('send').isVisible() && await cc('send').isEnabled() && await question.inputValue() === draft));
  if (got().length === before) await pressSend();
  await until('it is sent', () => got().length > before);
  const calls = got();
  assert.equal(calls.length, before + 1, 'one question was sent');
  return calls[before].prompt;
};
const type = async text => { await question.fill(''); await question.click(); await question.pressSequentially(text, { delay: 5 }); };
const ready = async key => until(`${key} in the list`, async () => (await shown()).rows.some(it => it.key === key && it.state === 'included') && /1 note/.test(await o.page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText()));
const idle = () => until('the answer is there', () => store((store, chat) => !store.get().pages.find(page => page.path === chat)?.running, chat).catch(() => true));
const question = cc('question'), RAIN = 'Shop/Rain.md', ASK = 'What does the kayak tour cost when there is thunder?';

step('nothing is used until he has chosen');
assert.equal(await o.page.evaluate(id => window.app.plugins.plugins[id].store.freshProfile, manifest.id), false);
await cc('provider').selectOption('codex');
await until('the list says so', async () => /None are used until you choose/.test((await shown()).text));
await ui(notes => { if (!notes.choose({ scope: 'folders', folders: ['Shop'], excluded: ['Private'] }).ok) throw new Error('not saved'); });
await cc('provider').selectOption('codex');
await until('the list says that this AI may not get any', async () => /Codex may not get any yet/.test((await shown()).text));
await cc('provider').selectOption('perplexity');
await until('Perplexity has no consent', async () => /Perplexity may not get any yet/.test((await shown()).text));
assert.equal(await ui(notes => notes.permission('perplexity')), 'off');
await ui(notes => { if (notes.allow('perplexity', true).ok) throw new Error('Perplexity was allowed without consent'); });
// A routing model stays locked even though direct models now have a consent flow.
await store(store => store.setProvider('perplexity', { model: 'auto' }));
await until('Perplexity says why', async () => /Perplexity gets no notes in this version/.test((await shown()).text));
await ui(notes => { if (notes.allow('perplexity', true).ok) throw new Error('Perplexity was allowed'); });
await cc('provider').selectOption('codex');
await ui(notes => { if (!notes.allow('codex', true).ok) throw new Error('not saved'); });

step('a question finds notes and says why, Send stays where it is and the cursor in the question');
await question.click();
const place = () => cc('send').evaluate(el => { const { x, y } = el.getBoundingClientRect(); return [Math.round(x), Math.round(y)]; }), before = await place();
await type(ASK);
await ready(RAIN);
const first = await shown();
assert.deepEqual(first.rows.map(it => [it.key, it.state]), [[RAIN, 'included'], ['Shop/Guest.md', 'left-out'], ['Shop/Prices.md', 'left-out']]);
assert.match(first.rows[0].text, /^Rain mentions kayak, tour Remove$/);
assert.match(first.rows[1].text, /^Guest May hold a phone number\. Read it before you add it\. Add$/);
assert.match(first.rows[2].text, /^Prices May hold a password\. 1 likely key is hidden\. Read it before you add it\. Add$/);
assert.match(first.text, /Crosscheck can miss passwords\. Check the text before you send it\./);
assert.deepEqual(await place(), before);
assert.equal(await question.evaluate(el => el === el.ownerDocument.activeElement), true);
await o.shot('notes-list');

step('the first press only shows the text, the second sends exactly that');
await cc('send').click();
await until('the text is open', () => cc('packet').isVisible());
await wait(800);
assert.equal(got().length, 0);
assert.match(await cc('notice').innerText(), /^Nothing was sent yet\. Read "Rain" in the text below, then press Send again\. Crosscheck can miss passwords\. Check the text before you send it\.$/);
assert.ok(!(await shown()).text.includes('can miss passwords'));
assert.equal(await cc('notice').evaluate(el => { const { top, bottom } = el.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; }), true);
const text = await cc('packet').inputValue();
await o.shot('notes-first');
await cc('send').click();
await until('it is sent', () => got().length);
const sent = got()[0].prompt;
assert.equal(sent, text);
assert.ok(sent.includes(NOTES[RAIN]) && sent.trimEnd().endsWith(`Question from the user:\n${ASK}`));
assert.ok(!sent.includes('Shop/') && !/Guest|Prices|Diary|"Never"|Elsewhere/.test(sent));
await wait(1500);
await o.shot('notes-sent');

step('the next question keeps the note, and is shown before it goes');
await until('the note stays', async () => /sent with your last question/.test((await row(RAIN).innerText())));
await type('And without thunder?');
await ready(RAIN);
await wait(800);
// With review on, every question is shown before it goes: the first press opens it, the second sends.
await cc('send').click();
await until('the text is open', () => cc('packet').isVisible());
await wait(900);
assert.equal(got().length, 1, 'nothing was sent by the press that opened the text');
await cc('send').click();
await until('the second press sends it', () => got().length === 2);
assert.ok(got()[1].prompt.includes('ALLOWED-RAIN'));
await wait(1500);

step('a note that is taken out stays out of this chat, and is not in the text');
await row(RAIN).locator('[data-cc="context-remove"]').click();
await type(ASK);
await wait(1500);
assert.equal((await shown()).rows.some(it => it.key === RAIN), false);
assert.ok(!(await send()).includes('Note 1'));
await wait(1500);

step('a note that was left out is only added after he saw it, with its key hidden');
await type(ASK);
await until('Prices is offered', async () => (await shown()).rows.some(it => it.key === 'Shop/Prices.md'));
await row('Shop/Prices.md').locator('[data-cc="context-add"]').click();
const opened = o.page.locator('[data-cc="note-text"]');
await opened.waitFor();
assert.ok((await opened.inputValue()).includes('[hidden]') && !(await opened.inputValue()).includes('SECRETKEY'));
assert.match(await o.page.locator('[data-cc="note-says"]').innerText(), /likely key hidden and not sent.*Crosscheck can miss passwords/);
await o.shot('notes-open');
await o.page.locator('[data-cc="note-add"]').click();
await ready('Shop/Prices.md');
const withKey = await send();
assert.ok(withKey.includes('ALLOWED-PRICES') && withKey.includes('[hidden]'));
await wait(1500);

step('whatever changes after the text was built, the press sends nothing and says so');
await ui(notes => { for (const [chat] of [[notes.plugin?.app.workspace.activeLeaf?.view?.path]]) if (chat) notes.setRemoved(chat, []); });
await row('Shop/Prices.md').locator('[data-cc="context-remove"]').click();
const notSent = async (what, change, back, says) => {
  await type(ASK);
  await wait(600);
  if (!(await shown()).rows.some(it => it.key === RAIN && it.state === 'included')) { await o.page.evaluate(([id, chat]) => { const { notes } = window.app.plugins.plugins[id].store; notes.setRemoved(chat, []); }, [manifest.id, chat]); await type(`${ASK} `); }
  await ready(RAIN);
  await wait(800);
  const count = got().length;
  await change();
  await wait(1800);
  assert.equal(got().length, count, `${what}: something was sent`);
  const says2 = await o.page.locator('.workspace-leaf.mod-active').innerText();
  assert.match(says2, says, what);
  console.log('  ', what);
  await back?.();
  await wait(600);
};
const write = (name, text) => writeFileSync(path.join(o.vault, name), text);
await notSent('the permission is taken away', async () => { await ui(notes => notes.allow('codex', false)); await cc('send').click(); }, () => ui(notes => notes.allow('codex', true)), /may not get any yet|changed/);
await notSent('the note is changed', async () => { write(RAIN, `${NOTES[RAIN]}\n\nSomething new.`); await cc('send').click(); }, () => write(RAIN, NOTES[RAIN]), /changed/);

step('and also while the question is being saved');
/** The next save of a chat waits until it is let go. */
const hold = () => o.page.evaluate(() => { const { vault } = window.app, real = vault.process; window.letGo = undefined; vault.process = async function (...args) { vault.process = real; await new Promise(done => { window.letGo = done; }); return real.apply(this, args); }; });
const saving = async change => {
  await hold();
  await cc('send').click();
  await wait(700);
  if (!await o.page.evaluate(() => !!window.letGo)) await cc('send').click();
  await until('the save waits', () => o.page.evaluate(() => !!window.letGo));
  await change();
  await wait(300);
  await o.page.evaluate(() => window.letGo());
};
await notSent('permission', () => saving(() => ui(notes => notes.allow('codex', false))), () => ui(notes => notes.allow('codex', true)), /not sent|nothing was sent/);
await notSent('note', () => saving(() => write(RAIN, `${NOTES[RAIN]}\n\nNew again.`)), () => write(RAIN, NOTES[RAIN]), /not sent|nothing was sent/);
await notSent('list', () => saving(() => row(RAIN).locator('[data-cc="context-remove"]').click()), undefined, /not sent|nothing was sent/);
await notSent('exclusion', () => saving(() => ui(notes => notes.choose({ excluded: ['Private', 'Shop/Rain.md'] }))), () => ui(notes => notes.choose({ excluded: ['Private'] })), /not sent|nothing was sent/);
await notSent('program', () => saving(() => store((store, file) => store.setProvider('codex', { file }), `${path.join(root, 'test/fixtures/fake-tool.mjs')} `.replace('fake-tool', 'other'))), () => store((store, file) => store.setProvider('codex', { file }), path.join(root, 'test/fixtures/fake-tool.mjs')), /not sent|nothing was sent/);

await notSent('model', () => saving(() => store(store => store.setProvider('codex', { model: 'other-model' }))), () => store(store => store.setProvider('codex', { model: '' })), /not sent|nothing was sent/);

step('the last check comes right before the program starts');
/** Changes something at the moment the run is handed over, when only the runtime's own question can still notice. */
const last = work => o.page.evaluate(([id, source]) => { const { store } = window.app.plugins.plugins[id], real = store.ask, had = Object.hasOwn(store, 'ask'); window.handed = 0; store.ask = function (input) { if (had) store.ask = real; else delete store.ask; window.handed++; (0, eval)(`(${source})`)(store.notes); return real.call(store, input); }; }, [manifest.id, String(work)]);
await notSent('permission, at the last moment', async () => { await last(notes => notes.allow('codex', false)); await cc('send').click(); await wait(900); if (!await o.page.evaluate(() => window.handed)) await cc('send').click(); await until('the run is handed over', () => o.page.evaluate(() => window.handed)); }, () => ui(notes => notes.allow('codex', true)), /not sent|nothing was sent|may not get/i);

step('one press is enough for a text he has opened and seen, and not for one that was only open');
const once = async (text, look) => {
  write(RAIN, `${NOTES[RAIN]}\n\n${text}`);
  await type(`${ASK} `);
  await wait(1500);
  await ready(RAIN);
  if (await cc('packet').isVisible()) await cc('preview').click();
  await cc('preview').click();
  await until('the new text is there', async () => (await cc('packet').inputValue()).includes(text));
  await cc('packet').evaluate((el, look) => { el.scrollTop = look ? el.scrollHeight : 0; }, look);
  await wait(700);
  const had = got().length;
  await cc('send').click();
  await wait(1500);
  return got().length - had;
};
assert.equal(await once('Only open.', false), 0);
assert.match(await cc('notice').innerText(), /^Nothing was sent yet\. Read "Rain"/);
assert.equal(await once('Opened and seen.', true), 1);
assert.ok(got().at(-1).prompt.includes('Opened and seen.'));
write(RAIN, NOTES[RAIN]);
await wait(1500);

step('another AI has to be looked at again, and so does a question that was not typed');
await ui(notes => { if (!notes.allow('claude', true).ok) throw new Error('not saved'); });
await type(ASK);
await ready(RAIN);
await send();
await wait(1500);
const presses = async () => { const had = got().length; await pressSend(); await wait(1500); return got().length - had; };
await type(`${ASK} Once more.`);
await ready(RAIN);
await cc('provider').selectOption('claude');
await wait(1500);
assert.equal(await presses(), 0);
await cc('provider').selectOption('codex');
await wait(1500);
await o.page.evaluate(() => { const view = window.app.workspace.activeLeaf.view, seen = new Set(), find = it => { if (!it || typeof it !== 'object' || seen.has(it) || it instanceof Node) return; seen.add(it); if (typeof it.putBack === 'function') return it; for (const child of it._children ?? []) { const found = find(child); if (found) return found; } }; find(view).putBack('What about rain?'); });
await wait(1500);
assert.equal(await presses(), 0);
assert.match(await cc('notice').innerText(), /Part of your question was spoken or put back/);
assert.equal(await presses(), 1);
await wait(1500);

step('a change of what is allowed or excluded asks again, also one that was taken back');
for (const [what, change] of [
  ['permission', notes => { notes.allow('codex', false); notes.allow('codex', true); }],
  ['exclusion', notes => { notes.choose({ excluded: ['Private', 'Elsewhere'] }); }],
  // It names nothing, so all notes stop, right after he typed.
  ['exclusion of something that is not there', notes => { notes.choose({ excluded: ['Private', 'Other'] }); }],
]) {
  await type(ASK);
  await ready(RAIN);
  await send();
  await wait(1500);
  await type(`${ASK} Typed by him.`);
  await ready(RAIN);
  // With review on, a typed question is shown first, and then goes.
  assert.equal(await presses(), 0, 'it went before its text was on screen');
  assert.equal(await presses(), 1, 'the shown text did not go');
  await wait(1500);
  await type(ASK);
  await ready(RAIN);
  await ui(change);
  await wait(1200);
  assert.equal(await presses(), 0, `${what}: sent without asking`);
  const asked = await cc('notice').innerText(), sent = await presses();
  // A second press that sends nothing has a reason on screen: print both, so a failure here can be traced.
  assert.equal(sent, 1, `${what}: the second press sent ${sent}. First notice: ${asked} Now: ${await cc('notice').innerText()}`);
}

await ui(notes => { notes.choose({ excluded: ['Private'] }); });
await ui(async notes => { for (const it of notes.questions()) await notes.giveUp(it); });
await type(ASK);
await ready(RAIN);

step('a text he edited still counts as holding each note, whatever he wrote');
/** The text as it stands, opened and changed by him. */
const edit = async change => {
  if (!await cc('packet').isVisible()) await cc('preview').click();
  await until('the text is built', async () => { const now = await cc('packet').inputValue(); return now.includes('ALLOWED-RAIN') && now.trimEnd().endsWith(ASK); });
  await cc('packet').fill(change(await cc('packet').inputValue()));
  await until('the list is held', async () => /The list stays as it is while your edited text is kept/.test((await shown()).text));
};
const some = text => text.replace('ALLOWED-RAIN', 'REWORDED'), nothing = () => 'Only my own words.';
const fresh = async () => { if (await cc('start-again').isVisible()) await cc('start-again').click(); await wait(600); };
/** Presses often enough for every warning to have been answered. */
const press = async times => { for (let i = 0; i < times; i++) { await cc('send').click(); await wait(900); } };
for (const [how, change] of [['a little', some], ['until nothing of the note is left', nothing]]) {
  await notSent(`edited ${how}, then the folder is excluded`, async () => { await edit(change); await ui(notes => { if (!notes.choose({ scope: 'folders', folders: ['Shop'], excluded: ['Private', 'Shop'] }).ok) throw new Error('not saved'); }); await wait(600); await press(3); }, async () => { await ui(notes => notes.choose({ scope: 'folders', folders: ['Shop'], excluded: ['Private'] })); await fresh(); }, /"Rain" can no longer be used/);
  await notSent(`edited ${how}, then the note changes`, async () => { await edit(change); write(RAIN, `${NOTES[RAIN]} Changed.`); await wait(1200); await press(3); assert.deepEqual((await shown()).rows.map(it => it.key), [RAIN]); }, async () => { write(RAIN, NOTES[RAIN]); await wait(1200); await fresh(); }, /"Rain" changed since the list was shown/);
  await type(ASK);
  await ready(RAIN);
  await edit(change);
  const mine = await cc('packet').inputValue();
  const prior = got().length;
  const field = cc('packet');
  const overflow = await field.evaluate(el => el.scrollHeight > el.clientHeight);
  const review = /^Nothing was sent yet\. Read all of your edited text below, then press Send again\./;
  // Keep the identities in the page. No log entry alone does not prove refusal.
  const original = await field.evaluateHandle(el => {
    const c = window.app.workspace.activeLeaf.view.composer;
    if (c.packetText !== el || !c.draft.edit) throw new Error('Missing edit');
    if (c.why !== '' || c.draft.sending || c.view?.run) throw new Error('An earlier refusal or send is still active');
    return { edit: c.draft.edit, packet: c.packet };
  });
  const refused = () => field.evaluate((el, first) => {
    const c = window.app.workspace.activeLeaf.view.composer;
    return c.packetText === el && c.draft.edit === first.edit && el.value === first.edit.text &&
      c.packet !== first.packet && !c.draft.sending && !c.view?.run && !c.waiting &&
      c.notice.isShown() && c.why.startsWith('Nothing was sent yet.') && c.notice.innerText.includes(c.why);
  }, original);
  await cc('send').click();
  await until('first send or a fresh review notice', () => got().length > prior || refused());
  // After permissions changed, only a review under the current permissions counts.
  // Even a short replacement can need a fresh look, but not a second press if sent.
  if (overflow || (got().length === prior && review.test(await cc('notice').innerText()))) {
    assert.equal(got().length, prior);
    assert.match(await cc('notice').innerText(), review);
    await field.scrollIntoViewIfNeeded();
    if (overflow) await field.evaluate(el => { el.scrollTop = 0; });
    // Wait for the actual review of each overlapping view, not a guessed delay.
    // Read only the continuous prefix and the completion flag; never export the key.
    let reached = 0, complete = false;
    while (!complete) {
      await until('the displayed edit was reviewed', async () => {
        const progress = await field.evaluate(el => {
          const c = window.app.workspace.activeLeaf.view.composer;
          if (c.packetText !== el) throw new Error('Wrong preview');
          const key = c.editKey(c.recipient(), c.draft.edit);
          if (c.openedFor !== c.nowFor || c.editedLook?.key !== key) return;
          let end = 0;
          for (const span of c.inSight.seen.get(key) ?? []) if (span.top <= end + 1) end = Math.max(end, span.bottom);
          return { end, done: c.editedLook.complete };
        });
        if (!progress || (!progress.done && (!overflow || progress.end <= reached))) return false;
        reached = progress.end;
        complete = progress.done;
        return true;
      });
      if (!complete) assert.ok(await field.evaluate(el => {
        const top = el.scrollTop;
        el.scrollTop += Math.floor(el.clientHeight * 0.6);
        return el.scrollTop > top;
      }), 'the end of the field was reached before review finished');
    }
    assert.equal(got().length, prior);
  }
  if (got().length === prior) {
    assert.equal(await refused(), true);
    assert.equal(got().length, prior);
    await cc('send').click();
  }
  await original.dispose();
  await until('it is sent', () => got().length > prior);
  assert.equal(got().length, prior + 1);
  assert.equal(got().at(-1).prompt, mine);
  await wait(1500);
  assert.equal(got().length, prior + 1);
  assert.equal(got().at(-1).prompt, mine);
}
await type(ASK);
await ready(RAIN);
await edit(some);
await row(RAIN).locator('[data-cc="context-remove"]').click();
await o.page.locator('[data-cc="lose-edits"]').waitFor();
await o.shot('notes-lose-edits');
await o.page.locator('[data-cc="lose-no"]').click();
assert.ok((await cc('packet').inputValue()).includes('REWORDED') && (await shown()).rows.some(it => it.key === RAIN));
await row(RAIN).locator('[data-cc="context-remove"]').click();
await o.page.locator('[data-cc="lose-yes"]').click();
await until('the text is built without it', async () => !/REWORDED|ALLOWED-RAIN/.test(await cc('packet').inputValue()));
const without = await send();
assert.ok(!/REWORDED|ALLOWED-RAIN/.test(without) || without.split('Question from the user:').length > 2);
await wait(1500);

step('a note that is always included stands in the list, can be taken out, and is checked last like every other');
await o.page.evaluate(([id, chat]) => window.app.plugins.plugins[id].store.notes.setRemoved(chat, []), [manifest.id, chat]);
await o.page.evaluate(async ([id, path]) => { const { notes } = window.app.plugins.plugins[id].store, note = await notes.openForUser(path); if (!notes.mark(path, note.print).ok) throw new Error('not saved'); }, [manifest.id, RAIN]);
const plain = 'Which colour suits the sign?';
await type(plain);
await ready(RAIN);
assert.ok((await send()).includes('ALLOWED-RAIN'));
await wait(1500);
await type(`${plain} `);
await ready(RAIN);
const had = got().length;
await saving(async () => { write(RAIN, `${NOTES[RAIN]} Changed.`); await wait(900); });
await wait(1500);
assert.equal(got().length, had);
write(RAIN, NOTES[RAIN]);
await wait(1200);
await type(plain);
await ready(RAIN);
await row(RAIN).locator('[data-cc="context-remove"]').click();
assert.ok(!(await send()).includes('ALLOWED-RAIN\n</notes-'));
await wait(1500);
await ui(notes => { notes.unmark('Shop/Rain.md'); });

step('ten notes scroll by themselves, and Send stays in sight, also in a narrow pane');
for (let n = 1; n <= 10; n++) write(`Shop/Tour ${n}.md`, `# Tour ${n}\n\nThe kayak tour number ${n} has a cost, and stops when there is thunder.`);
await until('Obsidian lists them', () => o.page.evaluate(() => !!window.app.vault.getAbstractFileByPath('Shop/Tour 10.md')));
await o.page.evaluate(([id, chat]) => window.app.plugins.plugins[id].store.notes.setRemoved(chat, []), [manifest.id, chat]);
await type(ASK);
await until('notes are suggested', async () => (await shown()).rows.filter(it => it.state === 'included').length >= 5);
const count = async () => (await shown()).rows.filter(it => it.state === 'included').length;
for (let n = 1; n <= 10 && await count() < 10; n++) {
  if ((await shown()).rows.some(it => it.key === `Shop/Tour ${n}.md` && it.state === 'included')) continue;
  const had = await count();
  await list.locator('[data-cc="context-action-0"]').click();
  await o.page.locator('.prompt-input').fill(`Shop/Tour ${n}`);
  await wait(200);
  await o.page.keyboard.press('Enter');
  await o.page.locator('[data-cc="note-add"]').click();
  await until('it is added', async () => await count() > had);
}
assert.equal(await count(), 10);
const fits = async (what, scrolls = true) => {
  const box = await list.evaluate(el => ({ scrolls: el.scrollHeight > el.clientHeight, wide: el.scrollWidth > el.clientWidth })), at = await cc('send').evaluate(el => { const { top, bottom, left, right } = el.getBoundingClientRect(), leaf = el.closest('.workspace-leaf').getBoundingClientRect(); return top >= leaf.top && bottom <= leaf.bottom && left >= leaf.left && right <= leaf.right && el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)); });
  assert.deepEqual([box, at], [{ scrolls, wide: false }, true], what);
};
await fits('wide');
const theme = process.argv[2] === 'light' ? 'light' : 'dark';
await o.shot(`notes-ten-${theme}`);
/** The chat in a side pane of this width. */
const side = width => o.page.evaluate(async ([chat, width]) => { const { workspace } = window.app, leaf = workspace.getRightLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: chat } }); workspace.rightSplit.expand(); workspace.rightSplit.setSize(width); workspace.setActiveLeaf(leaf, { focus: true }); }, [chat, width]);
await side(300);
await wait(2500);
await question.fill(ASK);
await until('the narrow pane has the list', async () => (await shown()).rows.length >= 5);
assert.ok(Math.abs(await o.page.locator('.workspace-leaf.mod-active').evaluate(el => el.clientWidth) - 300) < 20);
await fits('narrow');
await o.shot(`notes-narrow-${theme}`);
await cc('send').click();
await wait(1000);
// The warning stands in the notice now, so the five notes just fit.
await fits('narrow, with the text open', false);
await o.shot(`notes-narrow-text-${theme}`);
await o.page.evaluate(() => { const { workspace } = window.app; workspace.activeLeaf.detach(); workspace.rightSplit.collapse(); });
await o.page.evaluate(async chat => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: chat } }); }, chat);
await wait(1500);

step('two states that are no answer from the search say what to do, each with its own button');
// The vault cannot be made to change without end here, so the search only says that it did.
for (const [state, says] of [['checking', /Your vault just changed\. Please try again\./], ['plugin-folder', /Crosscheck can't read its own plugin folder, so no notes are used\. Check that the folder is there and can be opened, then try again\./]]) {
  await o.page.evaluate(([id, refusal]) => { const { notes } = window.app.plugins.plugins[id].store, real = notes.find; window.back = () => { notes.find = real; }; notes.find = async () => ({ notes: [], refused: [], refusal, state: refusal === 'checking' ? 'checking' : 'off' }); }, [manifest.id, state]);
  await type(`${ASK} ${state}`);
  await until(state, async () => says.test((await shown()).text));
  assert.equal((await shown()).rows.length, 0);
  assert.doesNotMatch((await shown()).text, /None was found/);
  await o.shot(`notes-${state}-${theme}`);
  await o.page.evaluate(() => window.back());
  await list.getByText('Try again', { exact: true }).click();
  await until('it tries again', async () => (await shown()).rows.length > 0);
}

step('a choice that could not be saved opens nothing, and one that takes something away counts at once');
const kept = path.dirname(files(path.join(box, 'state')).find(file => path.basename(file) === 'notes.json'));
const unsaved = async work => { chmodSync(kept, 0o500); try { assert.equal(await ui(work), false, 'the save did not fail'); } finally { chmodSync(kept, 0o700); } };
await ui(notes => notes.allow('claude', false));
await unsaved(notes => notes.allow('claude', true).ok);
await cc('provider').selectOption('claude');
await type(ASK);
await wait(1500);
assert.equal((await shown()).rows.length, 0);
assert.ok(!/Note 1|ALLOWED/.test((await send()).split('<notes-').slice(1).join('')));
await wait(1500);
await cc('provider').selectOption('codex');
await ui(notes => { for (const ai of ['claude', 'codex']) if (!notes.allow(ai, ai === 'codex').ok) throw new Error('not saved'); });
// Ordinary changes can persist pending choices but must not reopen access.
const permissions = () => ui(notes => [notes.permission('claude'), notes.permission('codex')]);
const saveAgain = async () => {
  const count = got().length;
  const settings = await o.openSettings();
  const retry = settings.getByRole('button', { name: 'Save again', exact: true });
  await retry.waitFor({ state: 'visible' });
  assert.deepEqual(await permissions(), ['off', 'off']);
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  await o.closeSettings();
  assert.equal(got().length, count);
};
await saveAgain();
assert.deepEqual(await permissions(), ['off', 'on']);
await type(ASK);
await ready(RAIN).catch(() => {});
await until('notes are there again', async () => (await shown()).rows.some(it => it.state === 'included'));
await unsaved(notes => notes.allow('codex', false).ok);
await wait(1200);
assert.equal((await shown()).rows.length, 0);
assert.deepEqual(await permissions(), ['off', 'off']);
await ui(notes => { if (!notes.allow('codex', true).ok) throw new Error('not saved'); });
await saveAgain();
assert.deepEqual(await permissions(), ['off', 'on']);

step('all notes are taken out after the text was built: the old text never goes');
await type(ASK);
await until('notes are there', async () => (await shown()).rows.some(it => it.state === 'included'));
await wait(800);
if (!await cc('packet').isVisible()) await cc('preview').click();
await until('they are in the text', async () => (await cc('packet').inputValue()).includes('<notes-'));
// A press made the moment the text without them appears: it is turned away and says so, and the next one still asks him to look.
await o.page.evaluate(() => {
  const el = window.app.workspace.activeLeaf.view.containerEl, send = el.querySelector('[data-cc="send"]'), box = el.querySelector('[data-cc="packet"]');
  window.early = false;
  const seen = new MutationObserver(() => { if (send.getAttribute('aria-disabled') !== 'true' || box.value.includes('<notes-')) return; seen.disconnect(); window.early = true; send.click(); });
  seen.observe(send, { attributes: true });
});
const untouched = got().length;
await o.page.evaluate(([id, chat]) => { const { notes } = window.app.plugins.plugins[id].store; notes.setRemoved(chat, notes.tree().notes); }, [manifest.id, chat]);
await until('pressed during the pause', () => o.page.evaluate(() => window.early));
await until('it says to press again', turnedAway);
while ((await shown()).rows.some(it => it.state === 'included')) await list.locator('[data-cc="context-remove"]').first().click();
await pressSend();
await wait(1500);
assert.equal(got().length, untouched, 'the first press the chat takes up still shows the change');
assert.match(await cc('notice').innerText(), /^Nothing was sent yet\. The notes changed, so the text did too\./);
assert.ok(!(await send()).includes('<notes-'));
await wait(1500);
await o.page.evaluate(([id, chat]) => window.app.plugins.plugins[id].store.notes.setRemoved(chat, []), [manifest.id, chat]);

step('an exclusion that another program renames stops everything until he answers');
await o.page.evaluate(() => window.app.vault.rename(window.app.vault.getAbstractFileByPath('Private'), 'Older'));
await until('the list says so', async () => /None are used until you answer a question/.test((await shown()).text));
await o.shot('notes-question');

step('after the plugin was loaded again the question is still open, and nothing from before is sent');
await o.page.evaluate(async id => { await window.app.plugins.disablePlugin(id); await window.app.plugins.enablePlugin(id); }, manifest.id);
await wait(2000);
await o.page.evaluate(async chat => { const leaf = window.app.workspace.getLeaf(false); await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: chat } }); }, chat);
await cc('provider').selectOption('codex');
await type(ASK);
await until('the list still says so', async () => /None are used until you answer a question/.test((await shown()).text));
assert.ok(!(await send()).includes('<notes-'));
await wait(1500);

step('giving up an exclusion takes out every spelling of it, and a spelling with a question of its own still has to be answered');
const gaveUp = await ui(async notes => {
  const asked = () => notes.questions().map(it => it.entry).sort(), give = entry => notes.giveUp(notes.questions().find(it => it.entry === entry));
  if (!notes.choose({ excluded: ['Private', './Private', 'Elsewhere'] }).ok) throw new Error('not saved');
  const before = asked(), first = await give('Private'), { excluded } = notes.get().choice, left = asked();
  return { before, first, excluded, left, second: await give('./Private'), after: asked() };
});
const yes = { ok: true, value: true };
assert.deepEqual(gaveUp, { before: ['./Private', 'Private'], first: yes, excluded: ['Elsewhere'], left: ['./Private'], second: yes, after: [] });

step('no marked word reached the tool, or a file that the plugin wrote');
assert.deepEqual(reached(), []);
const plugin = [...files(path.join(o.vault, 'Crosscheck')), ...files(path.join(o.vault, 'Crosscheck answers')), ...files(path.join(o.vault, '.obsidian')).filter(file => !file.endsWith('main.js')), ...files(box)];
for (const file of plugin) for (const mark of MARKS) assert.ok(!readFileSync(file).includes(mark), `${mark} in ${path.basename(file)}`);
assert.deepEqual(o.errors, []);
await o.close();
rmSync(box, { recursive: true, force: true });
console.log('ok');
