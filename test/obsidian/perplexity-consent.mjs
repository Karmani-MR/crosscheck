// Production plugin, disposable vault, synthetic notes, only local fake executables.
// Linux: OBSIDIAN_APP=... node test/obsidian/perplexity-consent.mjs [light]
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, root, wait } from './harness.mjs';

const home = mkdtempSync(path.join(tmpdir(), 'cc-consent-'));
const at = name => path.join(home, name);
const fake = path.join(root, 'test/fixtures/fake-tool.mjs');
for (const name of ['perplexity', 'codex', 'claude', 'muse', 'agy']) symlinkSync(fake, at(name));
symlinkSync(process.execPath, at('node'));
const first = at('first.mjs'), second = at('second.mjs');
for (const file of [first, second]) copyFileSync(fake, file);
const log = at('requests'), script = at('script.json');
const mode = (signInMs = 0) => writeFileSync(script, JSON.stringify({ mode: 'none', signInMs }));
const lines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
const calls = () => lines(log).map(line => JSON.parse(line));
const env = { HOME: home, XDG_STATE_HOME: at('state'), PATH: home + ':/usr/bin:/bin', SHELL: '',
  FAKE_TOOL_LOG: log, FAKE_TOOL_SCRIPT: script };
mode();
// `default`: with review off, as every new install has it. Perplexity still shows the text first.
const review = !process.argv.includes('default');
const o = await open({ env, review, dark: !process.argv.includes('light') });
const { page } = o;
page.setDefaultTimeout(8000);
const until = async (what, test) => {
  for (let i = 0; i < 120; i++) { if (await test()) return; await wait(100); }
  throw new Error('Timed out: ' + what);
};
const cc = key => page.locator(`.workspace-leaf.mod-active [data-cc="${key}"]`);
const send = cc('send'), packet = cc('packet'), question = cc('question');
const rain = 'Shop/Rain.md', mark = 'DEMO-RAIN-EQUALITY', ask = 'What does the kayak tour cost when there is thunder?';
// With review off the note is a chip; with review on it is a row of the list.
const included = cc('context').locator(`${review ? 'li' : '.crosscheck-using-chip'}[data-key="${rain}"][data-state="included"]`);
const allowed = () => page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.permission('perplexity'));
const setFile = file => page.evaluate(file => app.plugins.plugins.crosscheck.store.setProvider('perplexity', { file }), file);
const verified = () => until('Perplexity verified the chosen stand-in only', () => page.evaluate(([file, resolved]) => {
  const store = app.plugins.plugins.crosscheck.store;
  const view = store.get().providers.find(p => p.id === 'perplexity');
  const to = store.recipient({ provider: 'perplexity', model: '' });
  return ['signed-in', 'answered'].includes(view.state) && view.file === file && to.file === file &&
    view.resolvedFile === resolved && to.resolvedFile === resolved;
}, [first, realpathSync.native(first)]));
const choice = () => {
  const files = readdirSync(env.XDG_STATE_HOME, { recursive: true }).filter(name => path.basename(name) === 'notes.json');
  assert.equal(files.length, 1);
  return JSON.parse(readFileSync(path.join(env.XDG_STATE_HOME, files[0]), 'utf8'));
};
const grantState = async on => {
  assert.equal(await allowed(), on ? 'on' : 'off');
  assert.equal(Object.hasOwn(choice().ais, 'perplexity'), on);
};
let sent = 0;
const quiet = async () => { await wait(950); assert.equal(calls().length, sent); };
const grant = async () => {
  await verified();
  const s = await o.openSettings();
  const toggle = s.locator('[data-key="ai:perplexity"] .checkbox-container');
  const title = 'Allow Perplexity to use selected notes in chat?';
  const warning = s.locator('.modal').filter({ hasText: title });
  const allow = warning.getByRole('button', { name: 'Allow selected notes', exact: true });
  const cancel = warning.getByRole('button', { name: 'Cancel', exact: true });
  // The next click can land on the backdrop and dismiss the dialog.
  // Observe the first opening even if that happens before dblclick returns.
  const observed = await s.evaluateHandle(title => {
    const state = { opened: false };
    const observer = new MutationObserver(() => {
      if ([...document.querySelectorAll('.modal-title')].some(el => el.textContent === title)) state.opened = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return { state, observer };
  }, title);
  try {
    await toggle.dblclick();
    await quiet();
    assert.ok(await observed.evaluate(({ state }) => state.opened));
    await grantState(false);
    if (await warning.isVisible()) await cancel.click();
  } finally {
    await observed.evaluate(({ observer }) => observer.disconnect());
    await observed.dispose();
  }
  for (const consent of [false, true]) {
    await grantState(false);
    await toggle.click();
    await warning.waitFor({ timeout: 5000 });
    assert.ok(await allow.isDisabled());
    assert.ok(await cancel.evaluate(el => el.ownerDocument.activeElement === el));
    await quiet();
    await grantState(false);
    if (consent) await allow.click(); else await cancel.click();
    await warning.waitFor({ state: 'detached' });
    await grantState(consent);
    await quiet();
  }
  await o.closeSettings();
  console.log('PASS', o.version, 'double toggle, Cancel, deliberate grant, no send');
};
let chat;
const running = () => page.evaluate(chat => {
  const item = app.plugins.plugins.crosscheck.store.get().pages.find(it => it.path === chat);
  if (!item) throw new Error('Chat disappeared');
  return item.group === 'running';
}, chat);
const start = async (title, text = ask) => {
  chat = await page.evaluate(async title => {
    const result = await app.plugins.plugins.crosscheck.store.createPage({ title, goal: 'Open in April.' });
    if (!result.ok) throw new Error(result.message);
    const leaf = app.workspace.getLeaf(false);
    await leaf.setViewState({ type: 'crosscheck-page', active: true, state: { path: result.value } });
    return result.value;
  }, title);
  await cc('provider').selectOption('perplexity');
  await question.fill(text);
  await wait(750);
  assert.equal(await cc('provider').inputValue(), 'perplexity');
};
const preview = async () => {
  await included.waitFor();
  assert.equal(await packet.isVisible(), false);
  const before = o.read(chat);
  await send.dblclick();
  await packet.waitFor();
  await quiet();
  assert.equal(o.read(chat), before);
  const text = await packet.inputValue();
  assert.ok(text.includes(mark) && text.includes(ask));
  assert.ok(!text.includes('DEMO-EXCLUDED'));
  return text;
};
const exact = async expected => {
  await send.dblclick();
  await until('one fake invocation', () => calls().length > sent);
  const call = calls()[sent++];
  assert.equal(call.flavor, 'perplexity');
  assert.deepEqual(call.args.slice(0, 2), ['computer', 'exec']);
  assert.equal(call.prompt, expected);
  await until('response complete', async () => !await running());
  await quiet();
};
try {
  const diary = 'Shop/Private/Diary.md';
  for (const [name, text] of [[rain, '# Rain\n\nA kayak tour is cancelled without cost when there is thunder. ' + mark],
    [diary, 'Kayak tour thunder DEMO-EXCLUDED']]) {
    mkdirSync(path.dirname(path.join(o.vault, name)), { recursive: true });
    writeFileSync(path.join(o.vault, name), text);
  }
  await until('both demo notes indexed by Obsidian', () => page.evaluate(names =>
    names.every(name => !!app.vault.getAbstractFileByPath(name)), [rain, diary]));
  await setFile(first);
  await verified();
  assert.deepEqual(await page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    return [notes.choose({ scope: 'folders', folders: ['Shop'], excluded: ['Shop/Private'] }).ok, notes.allow('perplexity', true).ok];
  }), [true, false]);
  await grantState(false);
  assert.equal(await page.evaluate(() => !!app.plugins.plugins.crosscheck.store.get().settings.review), review);
  await start('Without consent');
  if (review) {
    await cc('preview').click();
    await packet.waitFor();
    const plain = await packet.inputValue();
    assert.ok(plain.includes(ask) && !plain.includes(mark) && !plain.includes('DEMO-EXCLUDED'));
    assert.equal(await included.count(), 0);
    await exact(plain);
  } else {
    // Notes are chosen but this AI may not get them: said once, then the question goes without them.
    await send.click();
    await until('said once', async () => /may not get your notes/.test(await page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText()));
    await quiet();
    await wait(900);
    await send.click();
    await until('the second press sends a plain question', () => calls().length > sent);
    const { prompt } = calls()[sent++];
    assert.ok(prompt.includes(ask) && !prompt.includes(mark) && !prompt.includes('DEMO-EXCLUDED'));
    await until('response complete', async () => !await running());
    await quiet();
  }
  console.log('PASS', o.version, 'ordinary question without consent, no note');
  await grant();
  await start('Fresh review');
  const text = await preview();
  await cc('preview').click();
  await packet.waitFor({ state: 'hidden' });
  assert.equal(await preview(), text);
  await exact(text);
  console.log('PASS', o.version, 'closed preview must reopen, double Send, exact prompt');
  await start('Removed before send');
  await preview();
  await included.locator('[data-cc="context-remove"]').click();
  await until('Rain removed', async () => choice().removed?.[chat]?.includes(rain) && !(await packet.inputValue()).includes(mark));
  await quiet();
  const clean = await packet.inputValue();
  assert.ok(clean.includes(ask) && !clean.includes('DEMO-EXCLUDED'));
  const beforeRemovalReview = o.read(chat);
  await send.dblclick();
  await quiet();
  assert.match(await cc('notice').innerText(), /notes changed/i);
  assert.equal(o.read(chat), beforeRemovalReview);
  assert.equal(await packet.inputValue(), clean);
  await exact(clean);
  console.log('PASS', o.version, 'removed note absent from saved selection and transmitted prompt');
  await start('Stale packet');
  const stale = await preview();
  await included.locator('[data-cc="context-remove"]').click();
  await until('clean packet', async () => choice().removed?.[chat]?.includes(rain) && !(await packet.inputValue()).includes(mark));
  await send.click();
  await quiet();
  const original = o.read(chat);
  await packet.fill(stale);
  await wait(1000);
  assert.equal(await packet.inputValue(), stale);
  await send.click();
  await until('stale preview explicitly refused', async () =>
    (await page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText()).includes('Rebuild and review the text'));
  await quiet();
  assert.equal(o.read(chat), original);
  console.log('PASS', o.version, 'stale note packet rejected without chat write');
  for (const action of ['remove note', 'revoke', 'change CLI']) {
    await start('Pending ' + action);
    await preview();
    const checks = () => lines(log + '.sign-in').length, before = checks();
    mode(3500);
    await send.click();
    await until('sign-in started after Send', async () => checks() > before && await running());
    mode();
    if (action === 'remove note') {
      await included.locator('[data-cc="context-remove"]').click();
      await until('removal persisted during sign-in', () => choice().removed?.[chat]?.includes(rain));
    } else if (action === 'revoke') {
      assert.ok(await page.evaluate(() => app.plugins.plugins.crosscheck.store.notes.allow('perplexity', false).ok));
    } else await setFile(second);
    await grantState(action === 'remove note');
    assert.equal(await running(), true);
    await until('blocked delivery completed', async () => !await running());
    await quiet();
    if (action === 'revoke') await grant();
    else if (action === 'change CLI') { await setFile(first); await grantState(false); }
    console.log('PASS', o.version, action, 'during sign-in, zero further prompts');
  }
  await grant();
  await start('Cached executable');
  await included.waitFor();
  // A different window has updated the local preference, but the UI still
  // names the old program. Both files are copies of the synthetic executable.
  const mismatch = await page.evaluate(([oldFile, nextFile]) => {
    const key = 'crosscheck-provider-perplexity', store = app.plugins.plugins.crosscheck.store;
    app.saveLocalStorage(key, { ...app.loadLocalStorage(key), file: nextFile });
    return [store.get().providers.find(p => p.id === 'perplexity').file === oldFile,
      store.recipient({ provider: 'perplexity', model: '' }).file === nextFile];
  }, [first, second]);
  assert.deepEqual(mismatch, [true, true]);
  const cachedPermission = await allowed();
  const originalChat = o.read(chat);
  const refusal = page.locator('.workspace-leaf.mod-active .crosscheck-composer .crosscheck-error:visible').first();
  await send.click();
  await until('refusal or updated preview', async () =>
    await refusal.isVisible() || await packet.isVisible() || calls().length > sent);
  await quiet();
  const exposed = await packet.isVisible() && (await packet.inputValue()).includes(mark);
  if (exposed) {
    await send.click();
    await until('stale CLI refusal or delivery', async () => await refusal.isVisible() || calls().length > sent);
  }
  await until('idle after executable mismatch', async () => !await running());
  assert.equal(calls().slice(sent).some(call => call.prompt.includes(mark)), false,
    'Previous consent let the new executable receive a note');
  assert.equal(cachedPermission, 'off');
  assert.equal(exposed, false);
  await quiet();
  assert.equal(o.read(chat), originalChat, 'a different recipient must not silently send even a reduced packet');
  if (await packet.isVisible()) assert.ok(!(await packet.inputValue()).includes(mark));
  console.log('PASS', o.version, 'cached provider cannot authorize changed executable');
  assert.equal(sent, 3);
  assert.deepEqual(o.errors, []);
} finally { await o.close(); }
