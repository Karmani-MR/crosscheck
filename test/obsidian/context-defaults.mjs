// New chat in the production plugin. No Settings, provider paths or AI accounts.
// Linux + Xvfb: OBSIDIAN_APP=... node test/obsidian/context-defaults.mjs [light]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, root, wait } from './harness.mjs';

const dark = !process.argv.includes('light');
const question = 'What does the kayak tour cost when there is thunder?';
const rain = 'Trips/Weather/Rain.md', body = 'A kayak tour is cancelled without cost when there is thunder.';
const until = async (name, test) => {
  for (let i = 0; i < 120; i++) { if (await test()) return; await wait(100); }
  throw new Error('Timed out: ' + name);
};
// Claude's model list is read by starting it with one fixed 84-byte line, before any question. Only exactly that
// run is not counted as a request: the same flags and the same bytes, with nothing of the user's in either.
const modelArgs = ['--print', '--output-format', 'stream-json', '--verbose', '--safe-mode', '--tools', '',
  '--strict-mcp-config', '--disallowedTools', 'mcp__*', '--disable-slash-commands', '--no-session-persistence',
  '--input-format', 'stream-json'];
const modelHello = '{"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}\n';
const isModelList = call => call.flavor === 'claude' && call.prompt === modelHello
  && JSON.stringify(call.args) === JSON.stringify(modelArgs);
function fixture(profile) {
  const box = mkdtempSync(path.join(tmpdir(), 'cc-first-chat-'));
  const at = file => path.join(box, file), vault = at('Vault');
  const home = at('home'), state = at('state'), bin = at('bin');
  mkdirSync(home); mkdirSync(bin);
  for (const name of ['codex', 'claude', 'perplexity', 'muse', 'agy'])
    symlinkSync(path.join(root, 'test/fixtures/fake-tool.mjs'), path.join(bin, name));
  symlinkSync(process.execPath, path.join(bin, 'node'));
  const script = at('response.json'), log = at('requests');
  writeFileSync(script, JSON.stringify({ mode: 'none' }));
  const env = { HOME: home, XDG_STATE_HOME: state, PATH: bin + ':/usr/bin:/bin', SHELL: '',
    FAKE_TOOL_SCRIPT: script, FAKE_TOOL_LOG: log };
  const put = (file, value) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const notes = {
    [rain]: '# Rain\n\n' + body + ' DEMO-RAIN',
    'Private/Journal.md': '---\ncrosscheck-context: false\n---\n' + body + ' DEMO-PRIVATE',
  };
  const data = path.join(vault, '.obsidian/plugins/crosscheck/data.json');
  const choices = path.join(state, 'crosscheck', createHash('sha256').update(vault).digest('hex').slice(0, 16), 'notes.json');
  if (profile !== 'fresh') {
    put(data, { folder: 'Crosscheck' });
    put(path.join(vault, '.obsidian/templates.json'), { folder: 'Templates' });
    notes['Templates/Rain copy.md'] = body + ' DEMO-TEMPLATE';
  }
  if (profile === 'off' || profile === 'configured') {
    notes['Secret/Weather.md'] = body + ' DEMO-EXCLUDED';
    const ais = Object.fromEntries(['codex', 'claude'].map(id => [id, createHash('sha256').update(id).digest('hex')]));
    put(choices, { scope: profile === 'off' ? 'off' : 'whole', folders: [], excluded: ['Secret'], chats: false,
      leftOut: false, ais: profile === 'off' ? {} : ais, always: [], removed: {} });
  }
  for (const [name, text] of Object.entries(notes)) put(path.join(vault, name), text);
  assert.ok(!existsSync(at('config')) && !existsSync(path.join(vault, 'Crosscheck')));
  assert.deepEqual(readdirSync(home), []);
  if (profile === 'fresh') {
    assert.ok(!existsSync(data) && !existsSync(state) && !existsSync(path.join(vault, '.obsidian')));
    assert.deepEqual(readdirSync(vault, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
      .map(f => path.relative(vault, path.join(f.parentPath, f.name))).sort(), Object.keys(notes).sort());
  }
  // The observer lives outside the vault. It never calls a setup or permission API.
  const probe = at('entry.ts');
  put(probe, `
    import Production from ${JSON.stringify(path.join(root, 'src/main.ts'))};
    import { existsSync, readdirSync } from 'node:fs';
    export default class Observed extends Production {
      async onload() {
        const key = 'crosscheck-device';
        if (${profile !== 'fresh'}) this.app.saveLocalStorage(key, 'demo-device');
        this.initial = {
          deviceAbsent: this.app.loadLocalStorage(key) == null,
          files: readdirSync(${JSON.stringify(path.dirname(data))}).sort(),
          privateState: existsSync(${JSON.stringify(state)} + '/crosscheck'),
          chatFolder: existsSync(${JSON.stringify(vault)} + '/Crosscheck'),
        };
        await super.onload();
      }
    }`);
  return { vault, env, notes, choices, entry: path.relative(root, probe), calls: () => existsSync(log)
    ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(call => !isModelList(call)) : [] };
}

async function test(profile) {
  const { vault, env, notes, choices, entry, calls } = fixture(profile);
  const saved = () => readFileSync(choices, 'utf8'), off = profile === 'off' ? saved() : undefined;
  const o = await open({ vault, env, dark, entry }), { page } = o;
  page.setDefaultTimeout(7500);
  const cc = key => page.locator(`.workspace-leaf.mod-active [data-cc="${key}"]`);
  const setup = cc('turn-on-context'), field = cc('question'), send = cc('send'), packet = cc('packet');
  const active = () => page.evaluate(() => app.workspace.activeLeaf.view.file?.path);
  const state = () => page.evaluate(() => {
    const { notes } = app.plugins.plugins.crosscheck.store;
    return [notes.get().choice.scope, ...['codex', 'claude', 'perplexity'].map(ai => notes.permission(ai) === 'on')];
  });
  const both = async () => {
    assert.deepEqual(await state(), ['whole', true, true, false]);
    const disk = JSON.parse(saved());
    assert.equal(disk.scope, 'whole');
    assert.deepEqual(Object.keys(disk.ais).sort(), ['claude', 'codex']);
  };
  const newChat = async () => {
    const old = await active();
    assert.ok(await page.evaluate(() => app.commands.executeCommandById('crosscheck:new-page')));
    await until('new chat opened', async () => {
      const now = await active();
      return now !== old && now?.startsWith('Crosscheck/') && await field.isVisible();
    });
    assert.equal(await field.inputValue(), '');
    return active();
  };
  let count = 0;
  const quiet = async () => { await wait(1000); assert.equal(calls().length, count); };
  try {
    console.log(o.version, profile);
    const info = await page.evaluate(() => {
      const { initial, store } = app.plugins.plugins.crosscheck;
      return { ...initial, fresh: store.freshProfile };
    });
    if (profile === 'fresh') assert.deepEqual(info, {
      deviceAbsent: true, files: ['main.js', 'manifest.json', 'styles.css'], privateState: false, chatFolder: false, fresh: true,
    });
    else { assert.equal(info.deviceAbsent, false); assert.equal(info.fresh, false); }
    await page.evaluate(older => {
      const store = app.plugins.plugins.crosscheck.store;
      const calls = window.memorySetupCalls = [];
      const offer = 'opaque-older-profile';
      store.memoryDefaults = {
        setupOffer: () => older && !calls.length ? offer : '',
        enableDefaults: async shown => {
          calls.push(shown);
          if (!older || shown !== offer || calls.length !== 1) throw new Error('Unexpected setup offer');
          return { ok: true };
        },
      };
      store.defaultsChanged();
    }, profile !== 'fresh');
    assert.ok(await page.evaluate(files => files.every(f => !!app.vault.getAbstractFileByPath(f)), Object.keys(notes)));
    if (profile !== 'fresh') assert.equal(await page.evaluate(() =>
      app.internalPlugins.plugins.templates.instance?.options?.folder), 'Templates');
    await until('both synthetic tools found via PATH', () => page.evaluate(() =>
      ['codex', 'claude'].every(id => app.plugins.plugins.crosscheck.store.get().providers.some(p => p.id === id && p.state === 'signed-in'))));
    const first = await newChat();
    if (profile === 'off') {
      await field.fill(question);
      await quiet();
      assert.equal(await setup.isVisible(), false);
      assert.deepEqual(await state(), ['off', false, false, false]);
      assert.equal(saved(), off);
      assert.equal(await cc('context').locator('[data-state="included"]').count(), 0);
      await cc('preview').click();
      await packet.waitFor();
      assert.ok((await packet.inputValue()).includes(question));
      assert.doesNotMatch(await packet.inputValue(), /DEMO-/);
      await quiet();
      assert.equal(saved(), off);
      assert.deepEqual(await page.evaluate(() => window.memorySetupCalls), []);
      console.log('PASS', o.version, 'explicit off and exclusions byte-identical, no offer, no notes');
      return;
    }
    if (profile === 'older') {
      const before = o.read(first);
      await cc('provider').selectOption('codex');
      await field.fill(question);
      await setup.waitFor();
      assert.equal(await setup.count(), 1);
      assert.deepEqual(await state(), ['', false, false, false]);
      await quiet();
      assert.equal(await cc('context').locator('[data-state="included"]').count(), 0);
      await setup.dblclick();
      await setup.waitFor({ state: 'hidden' });
      await quiet();
      assert.equal(await field.inputValue(), question);
      assert.equal(o.read(first), before);
      assert.equal(await packet.isVisible(), false);
    } else assert.equal(await setup.isVisible(), false);
    await both();
    if (profile === 'configured') assert.deepEqual(JSON.parse(saved()).excluded, ['Secret']);
    const expectedCalls = profile === 'older' ? ['opaque-older-profile'] : [];
    assert.deepEqual(await page.evaluate(() => window.memorySetupCalls), expectedCalls);
    for (const id of ['codex', 'claude']) {
      const chat = id === 'codex' ? first : await newChat();
      const before = o.read(chat);
      assert.equal(await setup.isVisible(), false);
      if (profile !== 'older' || id !== 'codex') {
        await cc('provider').selectOption(id);
        await field.fill(question);
      }
      assert.equal(await cc('provider').inputValue(), id);
      const list = cc('context');
      await list.locator(`li[data-key="${rain}"][data-state="included"]`).waitFor();
      await quiet();
      assert.deepEqual(await list.locator('li[data-state="included"]').evaluateAll(rows => rows.map(r => r.dataset.key)), [rain]);
      assert.equal(o.read(chat), before);
      await send.dblclick();
      await packet.waitFor();
      await quiet();
      assert.equal(o.read(chat), before);
      const text = await packet.inputValue();
      assert.ok(text.includes(notes[rain]) && text.includes(question));
      assert.doesNotMatch(text, /DEMO-(?:PRIVATE|EXCLUDED|TEMPLATE)/);
      await send.click();
      await until('single deliberate request', () => calls().length > count);
      const received = calls()[count++];
      assert.equal(received.flavor, id);
      assert.equal(received.prompt, text);
      await until('finished answer', () => page.evaluate(() => {
        const chat = app.workspace.activeLeaf.view.file?.path;
        const item = app.plugins.plugins.crosscheck.store.get().pages.find(p => p.path === chat);
        return !!item && item.group !== 'running';
      }));
      await quiet();
      await both();
      assert.deepEqual(await page.evaluate(() => window.memorySetupCalls), expectedCalls);
      if (profile === 'configured') assert.deepEqual(JSON.parse(saved()).excluded, ['Secret']);
      console.log('PASS', o.version, profile, id, 'visible Rain, exact single request');
    }
  } finally {
    try {
      for (const [file, text] of Object.entries(notes)) assert.equal(o.read(file), text);
      assert.deepEqual(o.errors, []);
    } finally { await o.close(); }
  }
}
for (const profile of ['fresh', 'older', 'off', 'configured']) await test(profile);
