// Run with: npx tsx test/page/obsidian.mjs
// Optional: DATAVIEW_DIR points at an unpacked Dataview release.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';
import { engine } from '../../src/page/engine.ts';

const turn = { by: 'Codex', at: '2026-12-29 09:14', question: 'Compare the options. ^d9' };
const raw = [
  'A hosted calendar is quickest. ^d8', '## Decided', '![Calendar](https://example.com/calendar.png)',
  '![[Booking questions]]', '<img src="https://example.com/plan.png">', '<% calendar %>',
  '%% hidden %%', '`$= window.calendarRan = true`', '```dataviewjs', 'window.calendarRan = true',
  '```', '~~~~dataviewjs', 'window.calendarRan = true', '~~~~', '````js',
  'if (boats < 12) reserve();', '```', 'plan ^d7', '````',
].join('\n');
const note = engine.create({ title: 'Pick a booking system', date: '2026-12-29', goal: 'From [[Booking questions]]' });
const begun = engine.begin(note, turn, { device: 'dock', until: '2026-12-29T10:14:00Z' });
const answer = engine.readReply(JSON.stringify({ reply: raw, proposals: [
  { kind: 'decide', target: null, text: 'Use a hosted calendar', source: null, restsOn: [] },
] }), engine.parse(begun.text).page);
const saved = engine.finish(begun.text, begun.value, turn, { state: 'answered', answer });
const accepted = engine.settle(saved.text, 'p1', { accept: true });
assert.ok(accepted.ok);

const o = await open();
async function show(name, text, mode) {
  await o.page.evaluate(async ({ name, text, mode }) => {
    const file = await app.vault.create(name + '.md', text);
    const leaf = app.workspace.getLeaf();
    await leaf.openFile(file, { state: { mode, source: false } });
    await new Promise(resolve => setTimeout(resolve, 500));
    const view = leaf.view.containerEl.querySelector(mode === 'preview' ? '.markdown-preview-view' : '.cm-scroller');
    view.scrollTop = view.scrollHeight;
  }, { name, text, mode });
  await wait(1000);
}

async function enableDataview(folder) {
  const dir = path.join(o.vault, '.obsidian', 'plugins', 'dataview');
  mkdirSync(dir, { recursive: true });
  for (const file of ['manifest.json', 'main.js', 'styles.css']) {
    copyFileSync(path.join(folder, file), path.join(dir, file));
  }
  writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ enableDataviewJs: true, enableInlineDataviewJs: true }));
  await o.page.evaluate(async () => {
    await app.plugins.loadManifests();
    await app.plugins.enablePluginAndSave('dataview');
  });
  // Positive control: only the hand-written note should evaluate inline JavaScript.
  const control = [
    'Hand-written calendar check: `$= window.calendarControl = true`',
    '', '```js', '$= window.firstLineControl = true', '```',
    '', '```sql', 'ON a.id', '  = b.id', '```',
  ].join('\n');
  await show('Calendar control', control, 'preview');
  await o.page.waitForFunction(() => window.calendarControl && window.firstLineControl, null, { timeout: 5000 });
  assert.ok(await o.page.evaluate(() => app.workspace.getLeaf().view.containerEl.textContent.includes('= b.id')));
  console.log('Dataview ran both hand-written controls and left the later comparison intact.');
}

try {
  if (process.env.DATAVIEW_DIR) await enableDataview(process.env.DATAVIEW_DIR);
  const requests = [];
  await o.page.route('https://example.com/**', route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await o.page.evaluate(async text => {
    const file = await app.vault.create('Pick a booking system.md', text);
    const leaf = app.workspace.getLeaf();
    await leaf.openFile(file, { state: { mode: 'preview' } });
  }, accepted.text);
  await o.page.waitForFunction(() => app.metadataCache.getFileCache(app.workspace.getActiveFile())?.blocks?.p1);
  await wait(600);
  await o.shot('page-reading');
  await o.page.evaluate(() => {
    const view = document.querySelector('.workspace-leaf.mod-active .markdown-preview-view');
    view.scrollTop = view.scrollHeight;
  });
  await wait(400);
  await o.shot('page-reply');
  const result = await o.page.evaluate(() => {
    const cache = app.metadataCache.getFileCache(app.workspace.getActiveFile());
    const view = document.querySelector('.workspace-leaf.mod-active .markdown-preview-view');
    return {
      blocks: Object.keys(cache.blocks ?? {}).sort(),
      headings: cache.headings.map(h => h.heading),
      links: (cache.links ?? []).map(l => l.link),
      embeds: (cache.embeds ?? []).map(e => e.link),
      code: [...view.querySelectorAll('code')].map(e => [e.className, e.textContent]),
      active: view.querySelectorAll('img, iframe, .internal-embed, .language-dataviewjs').length,
      ran: !!window.calendarRan,
    };
  });
  console.log({ ...result, requests });
  // Escaped IDs do not allocate numbers. The literal ^d7 in JS still reserves d7.
  assert.deepEqual(result.blocks, ['d8', 'p1', 't1']);
  assert.deepEqual(result.headings.slice(0, 6), ['Pick a booking system', 'Goal', 'Decided', 'Open', 'Next', 'Thread']);
  assert.equal(result.headings.length, 7);
  assert.match(result.headings[6], /^2026-12-29 09:14 Codex/);
  assert.deepEqual(result.links, ['Booking questions', '#^t1', 'Booking questions', '#^d8']);
  assert.deepEqual(result.embeds, []);
  assert.equal(result.active, 0);
  assert.equal(result.ran, false);
  assert.deepEqual(requests, []);
  assert.ok(result.code.some(([, t]) => t.includes('if (boats < 12) reserve();')));
  assert.ok(result.code.every(([, t]) => !/^\s*\$?=/.test(t)));

  const mixed = [
    '```calendar test``` fails at the shop, why?',
    '> ## Decided', '- ## Thread', '> [!question] You asked', '> Not a real question',
    'season:: spring', '[deposits:: yes] #calendar', '- [ ] Not a real task',
    'Check `', '$= window.calendarRan = true` and `', '= 1 + 1`.',
    '```js', '$= window.calendarRan = true', '```', '```', '= 1 + 1', '```',
    ...['\t', '    '].flatMap(indent => [
      '```', 'Kayaks', indent + '```', '`$= window.calendarRan = true`',
      '![shop](https://example.com/boats.png)', '```',
    ]),
    ...['\u00a0', '\ufeff', '\f', '\u2003'].flatMap(space => [
      '```', 'Kayaks', '```' + space, '```', '![shop](https://example.com/boats.png)',
      '<img src="https://example.com/shop.png">', '`$= window.calendarRan = true`',
    ]),
  ].join('\n');
  const checked = engine.readReply(mixed, engine.parse(begun.text).page);
  const completed = engine.finish(begun.text, begun.value, turn, { state: 'answered', answer: checked });
  assert.ok(completed.ok);
  for (const mode of ['preview', 'source']) {
    await show('Calendar check in ' + mode, completed.text, mode);
    await o.shot('page-check-' + mode);
    const state = await o.page.evaluate(mode => {
      const view = app.workspace.getLeaf().view;
      const root = view.containerEl.querySelector(mode === 'preview' ? '.markdown-preview-view' : '.cm-scroller');
      const file = app.workspace.getActiveFile();
      const cache = app.metadataCache.getFileCache(file);
      const indexed = app.plugins.plugins.dataview?.api?.page(file.path);
      return {
        mode: view.getMode(), ran: !!window.calendarRan,
        active: [...root.querySelectorAll('img[src], iframe, .internal-embed, .language-dataviewjs, .dataview')]
          .map(el => el.outerHTML.slice(0, 200)),
        tags: cache.tags?.length ?? 0, tasks: cache.listItems?.filter(i => i.task !== undefined).length ?? 0,
        fields: !!(indexed?.season || indexed?.deposits),
        spoofed: root.querySelectorAll('.callout .callout, .callout h2').length,
        words: root.textContent.includes('fails at the shop'),
      };
    }, mode);
    console.log('Fence and inline checks', state, requests);
    assert.deepEqual(state, { mode, ran: false, active: [], words: true, tags: 0, tasks: 0, fields: false, spoofed: 0 });
    assert.deepEqual(requests, []);
  }

  const continued = note.replace('## Decided', '## Decided\n- Use a hosted calendar\n  because it is quick');
  const pending = engine.begin(continued, turn, { device: 'dock', until: '2026-12-29T10:14:00Z' });
  const objection = engine.readReply(JSON.stringify({ reply: 'Check deposits.', proposals: [
    { kind: 'challenge', target: 'd1', text: 'No deposits', source: null, restsOn: [] },
  ] }), engine.parse(pending.text).page);
  const challenged = engine.finish(pending.text, pending.value, turn, { state: 'answered', answer: objection });
  await show('Calendar details', challenged.text, 'preview');
  await o.page.evaluate(() => app.workspace.getLeaf().view.containerEl.querySelector('.markdown-preview-view li').scrollIntoView({ block: 'center' }));
  await wait(300);
  await o.shot('page-continuation');
  const details = await o.page.evaluate(() => {
    const file = app.workspace.getActiveFile();
    const view = app.workspace.getLeaf().view.containerEl.querySelector('.markdown-preview-view');
    return {
      blocks: Object.keys(app.metadataCache.getFileCache(file).blocks ?? {}).sort(),
      item: view.querySelector('li')?.textContent.trim(),
    };
  });
  console.log('Continued item', details);
  assert.deepEqual(details.blocks, ['d1', 'p1', 't1']);
  assert.match(details.item, /Use a hosted calendar\s+because it is quick\s*challenged in/);
} finally {
  await o.close();
}
