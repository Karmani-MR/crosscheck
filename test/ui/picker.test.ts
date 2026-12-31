import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { build } from 'esbuild';
import { testDetails } from '../../src/ui/picker';
// @ts-expect-error The stand-in page is plain JavaScript.
import { installPage } from '../fixtures/fake-page.mjs';

installPage();
const root = path.resolve(import.meta.dirname, '../..');
const bundle = await build({
  stdin: { contents: `export { CrosscheckSettings } from './src/ui/settings';
    export { providers } from './src/providers/index';
    export { FakeStore } from './test/ui/fake-store';`, resolveDir: root },
  bundle: true, format: 'esm', platform: 'node', write: false,
  alias: { obsidian: path.join(root, 'test/ui/picker-stand-in.mjs') },
});
const { CrosscheckSettings, FakeStore, providers } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'));
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
const button = (el: HTMLElement, text: string) => el.findAll('button').find(b => b.textContent === text)!;
const type = (el: HTMLInputElement, value: string, event = 'input') => {
  el.value = value;
  el.dispatchEvent(new Event(event));
};

function open() {
  const app = { workspace: { onLayoutReady() {}, iterateAllLeaves() {}, getActiveViewOfType() {}, getActiveFile() {} } };
  const store = new FakeStore(app);
  for (const p of providers) if (['antigravity', 'muse'].includes(p.id)) {
    store.providers.push({ ...store.providers[0], ...p, model: '', modelUse: p.model, state: 'missing' });
  }
  const tab = new CrosscheckSettings(app, {}, store);
  tab.display();
  const el: HTMLElement = tab.containerEl;
  const field = (key: string) => el.find('[data-own="' + key + '"]') as HTMLInputElement;
  const choose = (name: string) => {
    const option = el.findAll('option').find(o => o.textContent!.startsWith(name));
    assert.ok(option, name);
    type(el.find('select') as HTMLInputElement, option.getAttribute('value')!, 'change');
  };
  return { tab, el, store, field, choose };
}

test('The picker starts neutral, routes both built-ins to a preview and keeps online presets separate without sending', async () => {
  const { tab, el, store, field, choose } = open();
  assert.equal(el.find('.crosscheck-absent')!.findAll('[data-provider]').length, 2);
  assert.equal((el.find('.crosscheck-absent') as HTMLDetailsElement).open, false);
  button(el, 'Add an AI').click();
  const form = el.find('.crosscheck-own-form')!;
  assert.equal(form.findAll('input, textarea, [data-own]').length, 0);
  assert.equal(form.find('option')!.textContent, 'Choose an AI');
  assert.match(form.textContent!, /Muse Code \(Meta\) or Antigravity \(Gemini\)/);
  assert.match(form.textContent!, /separate API keys/);
  for (const name of ['Muse Code', 'Antigravity (Gemini)']) {
    choose(name);
    assert.equal(field('url'), null);
    button(el, 'Show settings').click();
    assert.ok((el.find('.crosscheck-absent') as HTMLDetailsElement).open);
    button(form, 'Review test').click();
    await tick();
    const preview = el.find('.crosscheck-test')!;
    assert.ok(preview.textContent!.includes(name));
    assert.equal(preview.find('pre')!.textContent, 'Reply with the single word: ready');
    button(preview, 'Cancel').click();
  }
  choose('Choose an AI');
  assert.equal(form.findAll('input, textarea, [data-own]').length, 0);
  for (const name of ['Meta', 'Mistral', 'Groq', 'DeepSeek']) {
    choose(name + ' (online');
    assert.equal(field('name').value, name);
    assert.equal(field('url').closest('details')!.open, false);
    assert.equal(field('model').value, '');
    type(field('model'), name + '-model');
  }
  tab.display();
  choose('Mistral');
  assert.equal(field('model').value, 'Mistral-model');
  assert.deepEqual(store.calls, []);
});

test('Key-shaped text never reaches save, path check or test. A failed save keeps the draft.', async () => {
  const { el, store, field, choose } = open();
  const synthetic = 'sk-' + 'X'.repeat(36);
  const row = el.find('[data-provider="codex"]')!;
  type(row.find('input') as HTMLInputElement, synthetic);
  button(row, 'Test').click();
  button(row, 'Check').click();
  button(el, 'Add an AI').click();
  for (const [label, fields] of [['Meta (online', ['name', 'env', 'model', 'url']], ['Another program', ['file', 'args']]] as const) {
    choose(label);
    for (const key of fields) {
      const prior = field(key).value;
      type(field(key), synthetic);
      button(el, 'Save').click();
      assert.equal(field(key).value, '');
      assert.deepEqual(store.calls, []);
      type(field(key), prior);
    }
  }
  type(field('name'), 'Standalone');
  store.refuse = 'Settings unavailable.';
  button(el, 'Save').click();
  await tick();
  assert.equal(field('name').value, 'Standalone');
  assert.match(el.textContent!, /Settings unavailable/);
  assert.deepEqual(store.calls.map(([name]: string[]) => name), ['saveOwn']);
});

test('Test waits for a separate approval, warns about hooks, rejects stale recipients and consumes each approval once', async () => {
  const { el, store } = open();
  const row = el.find('[data-provider="muse"]')!;
  store.provider('muse', { state: 'unknown', model: 'example' });
  await tick();
  button(row, 'Test').click();
  button(row, 'Test').click();
  await tick();
  assert.equal(row.find('pre')!.textContent, 'Reply with the single word: ready');
  const review = row.find('.crosscheck-test')!;
  for (const pattern of [/Muse Code/, /example/, /cost money/, /hooks/i, /MCP/]) assert.match(review.textContent!, pattern);
  const stale = button(row, 'Send test question');
  stale.click();
  assert.deepEqual(store.calls, []);
  await tick(750);
  store.provider('muse', { model: 'different' });
  stale.click();
  assert.deepEqual(store.calls, []);
  button(row, 'Test').click();
  await tick();
  button(row, 'Cancel').click();
  assert.deepEqual(store.calls, []);
  button(row, 'Test').click();
  await tick(750);
  const send = button(row, 'Send test question');
  send.click();
  send.click();
  assert.deepEqual(store.calls, [['testProvider', 'muse']]);
});

test('A saved online preset previews its destination but not its key reference. Editing or closing cancels the test.', async () => {
  const { tab, el, store, field, choose } = open();
  button(el, 'Add an AI').click();
  choose('Groq');
  type(field('env'), 'TEST_IDENTIFIER');
  type(field('model'), 'sample-model');
  button(el, 'Save').click();
  await tick();
  const row = el.find('[data-provider="own-00000001"]')!;
  button(row, 'Test').click();
  await tick();
  const preview = row.find('.crosscheck-test')!;
  assert.match(preview.textContent!, /api.groq.com/);
  assert.match(preview.textContent!, /sample-model/);
  assert.doesNotMatch(preview.textContent!, /TEST_IDENTIFIER/);
  const old = button(preview, 'Send test question');
  button(row, 'Edit').click();
  assert.equal(preview.isConnected, false);
  type(field('url'), 'https://changed.invalid/v1');
  button(row, 'Test').click();
  await tick();
  assert.equal(row.find('.crosscheck-test'), null);
  button(el, 'Cancel').click();
  button(row, 'Test').click();
  await tick();
  const closed = button(row, 'Send test question');
  tab.hide();
  await tick(750);
  old.click();
  closed.click();
  assert.deepEqual(store.calls.map(([name]: string[]) => name), ['saveOwn']);
});

test('A refused path change cannot silently test a different installation', async () => {
  const { el, store } = open();
  const row = el.find('[data-provider="codex"]')!;
  const file = row.find('input') as HTMLInputElement;
  assert.equal(file.closest('details')!.open, false);
  store.setProvider = () => {};
  type(file, '/example/path');
  button(row, 'Test').click();
  await tick();
  assert.equal(row.find('.crosscheck-test'), null);
  assert.deepEqual(store.calls, []);
});

test('A legacy program does not put its path, arguments or environment names in a test', async () => {
  const { el, store } = open();
  const own = { kind: 'program', name: 'Mine', file: '/opt/example', args: ['--environment', 'LEGACY_IDENTIFIER'] };
  await store.saveOwn(own, 'sample');
  await tick();
  const row = el.find('[data-provider="own-00000001"]')!;
  button(row, 'Test').click();
  await tick();
  assert.ok(row.find('.crosscheck-test'));
  assert.doesNotMatch(row.textContent!, /opt\/example|--environment|LEGACY_IDENTIFIER/);
  const key = 'sk-' + 'Y'.repeat(36);
  const unsafe = { ...store.providers.at(-1), own: { ...own, file: '/tmp/' + key, args: [key] } };
  assert.ok(!testDetails(unsafe).join(' ').includes(key));
  store.provider(unsafe.id, unsafe);
  button(row, 'Test').click();
  await tick();
  assert.equal(row.find('.crosscheck-test'), null);
  assert.deepEqual(store.calls.map(([name]: string[]) => name), ['saveOwn']);
});

test('Remove rejects rapid clicks, held Enter, stale, detached and reused approvals; a deliberate second click works', async () => {
  const { tab, el, store } = open();
  const id = 'own-00000001';
  await store.saveOwn({ kind: 'server', name: 'Mine', url: 'http://localhost:1234/v1' }, 'sample');
  await tick();
  const row = () => el.find('[data-provider="' + id + '"]')!;
  const removals = () => store.calls.filter(([name]: string[]) => name === 'removeOwn');
  const begin = () => { button(row(), 'Remove').click(); return button(row(), 'Remove it?'); };
  const first = begin(), second = begin();
  first.click();
  second.click();
  assert.deepEqual(removals(), []);
  await tick(750);
  const held = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter', repeat: true });
  second.dispatchEvent(held);
  assert.ok(held.defaultPrevented);
  second.dispatchEvent(Object.assign(new Event('click'), { detail: 2 }));
  assert.deepEqual(removals(), []);
  store.provider(id, { model: 'changed' });
  second.click();
  assert.deepEqual(removals(), []);
  const detached = begin();
  await tick(750);
  tab.display();
  detached.click();
  assert.deepEqual(removals(), []);
  const deliberate = begin();
  await tick(750);
  deliberate.click();
  deliberate.click();
  assert.deepEqual(removals(), [['removeOwn', id]]);
});

test('A slow removal locks its row across redraws and never clears or refocuses another edit', async () => {
  const { tab, el, store, field } = open();
  const one = 'own-00000001', two = 'own-00000002';
  for (const id of [one, two]) await store.saveOwn({ kind: 'server', name: id, url: 'http://localhost:1234/v1' }, 'sample', id);
  const row = (id: string) => el.find('[data-provider="' + id + '"]')!;
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const remove = store.removeOwn.bind(store);
  store.removeOwn = async (id: string) => { await pending; return remove(id); };
  button(row(one), 'Remove').click();
  await tick(750);
  button(row(one), 'Remove it?').click();
  tab.display();
  for (const action of ['Edit', 'Remove']) {
    const control = button(row(one), action) as HTMLButtonElement;
    assert.ok(control.disabled);
    control.click();
    assert.equal(field('name'), null);
  }
  button(row(two), 'Edit').click();
  const name = field('name');
  name.focus();
  type(name, 'Still editing');
  finish();
  await tick();
  assert.equal(row(one), null);
  assert.ok(field('name') === name && document.activeElement === name);
  assert.equal(name.value, 'Still editing');
  button(row(two), 'Remove').click();
  assert.equal(row(two).find('.crosscheck-remove'), null);
  assert.equal(name.value, 'Still editing');
});
