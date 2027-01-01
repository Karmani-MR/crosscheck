// With no note access, one press on Send sends the typed message and no note. It is never silent: whatever
// stops a send is on screen. Review is off, as installed. Stand-in AI and made-up notes only.
// Run with: node test/obsidian/no-notes.mjs   (Linux and xvfb, see harness.mjs)
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifest, open, root, wait } from './harness.mjs';

const box = mkdtempSync(path.join(tmpdir(), 'no-notes-')), script = path.join(box, 'script.json');
writeFileSync(script, JSON.stringify({ mode: 'none' }));

async function run(state) {
  const log = path.join(box, `${state}.log`), vault = path.join(box, state, 'Demo'), config = path.join(vault, '.obsidian/plugins', manifest.id);
  cpSync(path.join(root, 'test/obsidian/vault'), vault, { recursive: true });
  writeFileSync(path.join(vault, 'Notes/Zebra.md'), '# Zebra\n\nThe zebra crossing by the harbor. MARK-NOTE\n');
  // Settings from before: then no note choice is made for him at the start.
  if (state === 'never chosen') { mkdirSync(config, { recursive: true }); writeFileSync(path.join(config, 'data.json'), '{}'); }
  const got = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [])
    .filter(call => !call.args.includes('--input-format'));
  const o = await open({ vault, env: { FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log, XDG_STATE_HOME: path.join(box, state, 'state') }, review: false }), { page } = o;
  page.setDefaultTimeout(10000);
  const cc = name => page.locator(`.workspace-leaf.mod-active [data-cc="${name}"]`);
  const composer = () => page.locator('.workspace-leaf.mod-active .crosscheck-composer').innerText();
  const until = async (what, test) => { for (let i = 0; i < 100; i++) { if (await test()) return; await wait(100); } await o.shot('no-notes-timeout'); throw new Error(`${state}: timed out: ${what}`); };
  await page.evaluate(([id, file]) => {
    const { store } = window.app.plugins.plugins[id];
    for (const ai of ['codex', 'claude']) store.setProvider(ai, { file });
    store.setProvider('perplexity', { file: '/nothing/here/pplx' });
  }, [manifest.id, path.join(root, 'test/fixtures/fake-tool.mjs')]);
  await wait(1700);
  await page.evaluate(([id, state]) => {
    const { notes } = window.app.plugins.plugins[id].store;
    const set = result => { if (!result.ok) throw new Error(result.message); };
    if (state === 'off') set(notes.choose({ scope: 'off' }));
    if (state === 'not allowed') { set(notes.choose({ scope: 'whole' })); set(notes.allow('codex', false)); }
    if (state === 'withdrawn') { set(notes.choose({ scope: 'whole' })); set(notes.allow('codex', true)); }
  }, [manifest.id, state]);
  await wait(1700);
  const chat = async () => {
    await page.evaluate(async ([id]) => {
      const { store } = window.app.plugins.plugins[id], made = await store.createPage({ title: 'New chat', goal: '' });
      await window.app.workspace.getLeaf(false).setViewState({ type: 'crosscheck-page', active: true, state: { path: made.value } });
    }, [manifest.id]);
    await wait(1200);
    await cc('provider').selectOption('codex');
    await wait(800);
  };
  const type = async words => { await cc('question').click(); await page.keyboard.press('Control+a'); await page.keyboard.type(words); await wait(1500); };
  const enter = () => page.keyboard.press('Enter'), click = () => cc('send').click();
  const sends = async (what, press) => {
    const before = got().length;
    await press();
    await until(what, () => got().length > before);
    await wait(1200);
    assert.equal(got().length, before + 1, `${state}: ${what}: one question`);
    return got()[before].prompt;
  };
  const stops = async (what, press, says) => {
    const before = got().length;
    await press();
    await until(`${what}: it says why`, async () => says.test(await composer()));
    assert.ok(await cc('send').isVisible());
    await wait(1200);
    assert.equal(got().length, before, `${state}: ${what}: nothing was sent`);
  };

  await chat();
  if (state === 'withdrawn') {
    // The line named a note. It may not go now, so this press says that instead of sending something else.
    await type('where is the zebra crossing');
    await until('the note is named', async () => /Zebra/.test(await composer()));
    await page.evaluate(id => window.app.plugins.plugins[id].store.notes.allow('codex', false), manifest.id);
    await stops('after the note was withdrawn', enter, /Press Send again|No notes/);
    const prompt = await sends('the next press', enter);
    assert.doesNotMatch(prompt, /MARK-NOTE/);
  } else {
    for (const [words, press] of [['where is the zebra crossing', enter], ['and when does it open', click]]) {
      await type(words);
      assert.match(await composer(), /No notes/);
      const prompt = await sends(`one press sends "${words}"`, press);
      assert.match(prompt, new RegExp(words));
      assert.doesNotMatch(prompt, /MARK-NOTE/);
    }
    await chat();
    await type('a first message in another chat');
    await sends('one press sends in a second chat', click);
    // The stops that stay are on screen, and the press after them sends.
    await type('my password is hunter2xyz99');
    await stops('a password', enter, /password or key\. Press Send again/);
    await sends('the press after it', enter);
  }
  assert.deepEqual(o.errors, []);
  console.log('passed', state);
}

try { for (const state of ['off', 'never chosen', 'not allowed', 'withdrawn']) await run(state); console.log('passed'); process.exit(0); }
catch (error) { console.error(error); process.exit(1); }
