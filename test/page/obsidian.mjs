// Run with npx tsx test/page/obsidian.mjs. Optional: DATAVIEW_DIR and
// TEMPLATER_DIR point to unpacked plugin releases, not a personal vault.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';
import { memory } from './memory.ts';
import { noteLine } from '../../src/page/markdown.ts';

const engine = memory();
const cases = JSON.parse(readFileSync(new URL('./storage-cases.json', import.meta.url), 'utf8'));
const note = engine.create({ title: 'Pick a booking system', date: '2026-12-29',
  from: '[[Booking questions]]', goal: 'Plan for April. <%* window.RAN=1 %>' });
const turn = { by: 'Codex', at: '2026-12-29 09:14', question: 'Compare the options. ^d9' };
const run = { device: 'dock', until: '2026-12-29T10:14:00Z' };
const label = 'Pay $12.50 on 2026-12-29: plans.md, C++, a_b_c, 50% at https://example.com/boats';
const sample = '$= window.RAN=1\n```dataviewjs\nwindow.RAN=1\n```\n`$= window.RAN=1`\n' +
  'status:: ![[Booking questions]]\n![x](https://example.com/a.png)\n<%*+ window.RAN=1 %>\nplan ^d7';

function ok(e) {
  assert.ok(e.ok, e.why);
  return e;
}

function answer(text, reply, words) {
  const waiting = ok(engine.begin(text, turn, run));
  const envelope = JSON.stringify({ reply, proposals: [
    { kind: 'decide', target: null, text: words, source: null, restsOn: [] },
  ] });
  const answer = engine.readReply(envelope, ok(engine.parse(waiting.text)).page);
  return ok(engine.finish(waiting.text, waiting.value, turn, { state: 'answered', answer })).text;
}

const o = await open();
const requests = [];
async function plugin(id, source, settings) {
  if (!source) return;
  const dir = path.join(o.vault, '.obsidian/plugins', id);
  mkdirSync(dir, { recursive: true });
  for (const f of ['manifest.json', 'main.js', 'styles.css']) copyFileSync(path.join(source, f), path.join(dir, f));
  writeFileSync(path.join(dir, 'data.json'), JSON.stringify(settings));
  await o.page.evaluate(async id => {
    await app.plugins.loadManifests();
    await app.plugins.enablePlugin(id);
    if (!app.plugins.plugins[id]) throw Error(id + ' unavailable');
  }, id);
  await wait(1000);
}

// The note must contain no code sections, even with hostile record bodies.
async function index(name, text) {
  const doc = ok(engine.parse(text));
  const records = doc.names.map(file => [file, engine.files.get(file)]);
  const result = await o.page.evaluate(async ({ name, text, records }) => {
    const dir = 'Crosscheck answers';
    if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
    for (const [key, body] of records) {
      const path = dir + '/' + key;
      if (!app.vault.getAbstractFileByPath(path)) await app.vault.create(path, body);
    }
    const file = await app.vault.create(name + '.md', text);
    for (let i = 0; i < 100; ++i) {
      const cache = app.metadataCache.getFileCache(file);
      if (cache?.sections) return {
        ranges: cache.sections.filter(s => s.type === 'code').map(s => [s.position.start.line, s.position.end.line]),
        ids: Object.keys(cache.blocks ?? {}).sort(), headings: cache.headings?.map(h => h.heading),
        links: cache.links?.map(l => l.link) ?? [], embeds: cache.embeds ?? [], tags: cache.tags ?? [],
      };
      await new Promise(r => setTimeout(r, 50));
    }
  }, { name, text, records });
  assert.deepEqual(result.ranges, [], name);
  assert.equal(o.read(name + '.md'), text);
  assert.deepEqual(result.embeds, []);
  assert.deepEqual(result.tags, []);
  return result;
}

async function show(name, mode, shot) {
  await o.page.evaluate(async ({ name, mode }) => {
    const leaf = app.workspace.getLeaf();
    await leaf.openFile(app.vault.getAbstractFileByPath(name + '.md'), { state: { mode, source: false } });
    await new Promise(r => setTimeout(r, 500));
    const root = leaf.view.containerEl.querySelector(mode === 'preview' ? '.markdown-preview-view' : '.cm-scroller');
    root.scrollTop = root.scrollHeight;
  }, { name, mode });
  await wait(600);
  await o.shot('page-' + shot + '-' + mode);
  const seen = await o.page.evaluate(async mode => {
    const view = app.workspace.getLeaf().view;
    const root = view.containerEl.querySelector(mode === 'preview' ? '.markdown-preview-view' : '.cm-scroller');
    const text = root.innerText;
    const active = () => root.querySelectorAll('img:not(.cm-widgetBuffer),iframe,.internal-embed,.dataview,[style*="example.com"]').length;
    let hits = active();
    if (mode === 'source') {
      const editor = view.editor;
      editor.focus();
      for (let line = 0; line < editor.lineCount(); line++) {
        editor.setCursor({ line, ch: 0 });
        await new Promise(r => setTimeout(r, 70));
        hits += active();
      }
    }
    const indexed = app.plugins.plugins.dataview?.api?.page(view.file.path);
    return { text, hits, ran: !!window.RAN, status: !!indexed?.status };
  }, mode);
  console.log(name, mode, { hits: seen.hits, ran: seen.ran, status: seen.status, requests });
  assert.equal(seen.hits, 0);
  assert.equal(seen.status, false);
  assert.equal(seen.ran, false);
  assert.deepEqual(requests, []);
  return seen.text;
}

try {
  let control = false;
  await o.page.route(/^https?:/, route => {
    const url = route.request().url();
    if (url === 'https://example.com/positive-control.png') control = true;
    else requests.push(url);
    return route.abort();
  });
  await plugin('dataview', process.env.DATAVIEW_DIR, {
    enableDataviewJs: true, enableInlineDataviewJs: true, enableInlineDataview: true, inlineQueriesInCodeblocks: true,
  });
  await plugin('templater-obsidian', process.env.TEMPLATER_DIR, {
    trigger_on_file_creation: true, templates_folder: 'Templates',
  });
  await o.page.evaluate(async () => {
    await app.vault.create('Template control.md', '<%* window.templateControl=1 %>');
    const file = await app.vault.create('Calendar control.md', '# Calendar\n\n![x](https://example.com/positive-control.png)\n\n`$= window.dvControl=1`');
    await app.workspace.getLeaf().openFile(file, { state: { mode: 'preview' } });
  });
  await wait(1500);
  assert.ok(control, 'Control image was not requested');
  if (process.env.DATAVIEW_DIR) assert.ok(await o.page.evaluate(() => window.dvControl));
  if (process.env.TEMPLATER_DIR) assert.ok(await o.page.evaluate(() => window.templateControl));
  console.log('Positive controls passed', !!process.env.DATAVIEW_DIR, !!process.env.TEMPLATER_DIR);

  const saved = ok(engine.settle(answer(note, sample, label), 'p1', { accept: true })).text;
  const cache = await index('Calendar', saved);
  assert.deepEqual(cache.ids, ['d1', 'p1', 't1']);
  assert.deepEqual(cache.headings.slice(0, 6), ['Pick a booking system', 'Goal', 'Decided', 'Open', 'Next', 'Thread']);
  assert.equal(cache.headings.length, 6);
  assert.deepEqual(cache.links, ['Booking questions', '#^t1', '#^d1']);
  const rendered = await show('Calendar', 'preview', 'reading');
  assert.ok(rendered.includes(noteLine(label)), rendered);
  await show('Calendar', 'source', 'reading');

  const challenge = answer(note, sample, '[status:: ![[Booking questions]]] <%*+ window.RAN=1 %> `$= window.RAN=1`');
  const hostile = ok(engine.settle(challenge, 'p1', { accept: true })).text;
  await index('April', hostile);
  await show('April', 'preview', 'hostile');
  await show('April', 'source', 'hostile');

  const texts = Object.values({ ...cases.blocks, ...cases.adjacent });
  for (let i = 0; i < texts.length; i += 20) {
    let text = note;
    for (const chat of texts.slice(i, i + 20)) {
      text = ok(engine.paste(text, { at: turn.at, from: 'Shop', chat })).text;
    }
    const cache = await index('Plans ' + i, i % 40 ? text.replace(/\n/g, '\r\n') : text);
    assert.deepEqual(cache.links, ['Booking questions']);
    assert.equal(cache.ids.length, Math.min(20, texts.length - i));
    assert.equal(cache.headings.length, 6);
  }
  await wait(700);
  assert.deepEqual(requests, []);
  assert.ok(!await o.page.evaluate(() => window.RAN));
  console.log('Verified', texts.length, 'stored examples against the section index.');
} finally {
  await o.close();
}
