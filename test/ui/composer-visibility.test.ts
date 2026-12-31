import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { InSight } from '../../src/ui/in-sight';

// Exercise the real delivery and coverage logic without opening a vault. Only
// the Obsidian classes, timer, layout and store are stand-ins.
const bundle = buildSync({ entryPoints: ['src/ui/composer.ts'], bundle: true, write: false,
  platform: 'node', format: 'cjs', external: ['obsidian'] }).outputFiles[0]!.text;
const { Composer } = new Function('require', 'window', 'module', bundle + '\nreturn module.exports;')(
  () => new Proxy({}, { get: () => class {} }), { clearTimeout() {}, setTimeout(fn: () => void) { fn(); } }, {});

function fixture() {
  const text = 'line\n'.repeat(500) + '\u200b', note = { from: 0, to: text.length, name: 'Example', version: '1' };
  const to = { provider: 'local', model: 'one' }, packet = { text, notes: [note], invisible: [] };
  const sent: string[] = [], warnings: string[] = [];
  const store = { get: () => ({ settings: { review: true } }), recipient: () => to, preview: async () => ({ ok: true, value: packet }),
    send: async ({ packet }: { packet: string }) => { sent.push(packet); return { ok: false, message: 'refused' }; } };
  const view = Object.create(Composer.prototype);
  let visible = { top: 0, bottom: 100 };
  const inSight = Object.assign(Object.create(InSight.prototype), { field: { clientWidth: 400 }, seen: new Map(),
    view: () => visible, lines: ({ from, to }: { from: number; to: number }) => ({ top: from, bottom: to }) });
  Object.defineProperties(view, { onScreen: { value: true }, gone: { value: false } });
  Object.assign(view, { host: { store }, draft: { seen: { ...packet, provider: to.provider }, shownBy: new Set([view]) },
    ask: () => ({ question: 'question', provider: to.provider, model: to.model }), previewOpen: true, mic: { busy: false },
    packetText: { value: text }, el: { doc: { body: { querySelector: () => null } } }, read: new Set(), inSight,
    look: (_packet: unknown, _ask: unknown, why: string) => { warnings.push(why); view.openedFor = view.nowFor; },
    refuse: () => {} });
  view.openedFor = view.nowFor;
  return { view, sent, warnings, text, to, note, press: () => view.deliver(false, view.asShown()),
    look(top: number, bottom: number) { visible = { top, bottom }; view.lookSoon(); },
    edit(value: string) { view.packetText.value = value; view.draft.edit = { from: text, text: value, notes: [note], kept: [] }; } };
}

for (const source of ['note', 'memory']) test(`Perplexity needs the current preview even when the ${source} was read separately`, async () => {
  const f = fixture();
  f.to.provider = 'perplexity';
  f.view.draft.seen.provider = f.to.provider;
  if (source === 'memory') f.note.name = 'memory "Demo"';
  f.view.ask = () => ({ question: 'question', ...f.to, notes: source === 'memory' ? [] : [{ path: 'Demo.md', print: 'v1', text: f.text }] });
  f.view.read.add(f.view.noteKey(f.to, f.note));
  f.view.previewOpen = false;
  await f.press();
  assert.equal(f.sent.length, 0);
  assert.match(f.warnings.at(-1)!, /exact text below/);
  f.view.previewOpen = true;
  f.view.openedFor = 'a different recipient';
  await f.press();
  assert.equal(f.sent.length, 0);
  assert.match(f.warnings.at(-1)!, /exact text below/);
  await f.press();
  assert.deepEqual(f.sent, [f.text]);
});

test('confirming a warning never fills a gap in a 500-line note', async () => {
  const f = fixture();
  f.look(0, 100);
  await f.press();
  await f.press();
  f.look(200, f.text.length);
  await f.press();
  assert.equal(f.sent.length, 0);
  assert.equal(f.view.read.size, 0);
  assert.match(f.warnings[1]!, /Read "Example"/);
  f.look(100, 200);
  await f.press();
  assert.deepEqual(f.sent, [f.text]);
});

test('edited coverage is exact, and a refused send never credits originals', async () => {
  const f = fixture();
  f.edit('A'.repeat(500));
  f.look(0, 250);
  f.edit('B'.repeat(500));
  f.look(250, 500);
  await f.press();
  await f.press();
  assert.equal(f.sent.length, 0);
  f.look(0, 250);
  await f.press();
  assert.deepEqual(f.sent, ['B'.repeat(500)]);
  assert.equal(f.view.read.size, 0);
  f.view.draft.edit = undefined;
  f.view.packetText.value = f.text;
  await f.press();
  await f.press();
  assert.equal(f.sent.length, 1);
});

test('a short replacement counts only for this view, recipient and note version', async () => {
  const f = fixture(), other = fixture();
  for (const x of [f, other]) x.edit('Only this');
  f.look(0, 100);
  await f.press();
  assert.deepEqual(f.sent, ['Only this']);
  await other.press();
  assert.equal(other.sent.length, 0);
  f.to.model = 'two';
  await f.press();
  assert.equal(f.sent.length, 1);
  f.look(0, 100);
  f.note.version = '2';
  await f.press();
  assert.equal(f.sent.length, 1);
});

test('a fully seen original needs no second reading after editing', async () => {
  const f = fixture();
  f.look(0, f.text.length);
  f.edit('edited');
  await f.press();
  assert.deepEqual(f.sent, ['edited']);
});

test('a press goes by what had been read when it began, not by what was read while it was held', async () => {
  const f = fixture();
  f.look(0, 100);
  const began = f.view.asShown();
  f.look(100, f.text.length);
  assert.equal(f.view.read.size, 1);
  await f.view.deliver(false, began);
  assert.equal(f.sent.length, 0);
  assert.match(f.warnings.at(-1)!, /Read "Example"/);
  // Characters that do not show still need their own confirmation, which the refused press has given.
  await f.press();
  assert.deepEqual(f.sent, [f.text]);
});
