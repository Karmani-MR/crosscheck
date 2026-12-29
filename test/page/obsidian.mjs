// Run with: npx tsx test/page/obsidian.mjs
import assert from 'node:assert/strict';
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
try {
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
  // The allocator skips all numbers seen in the note, even in escaped examples.
  assert.deepEqual(result.blocks, ['d10', 'p1', 't1']);
  assert.deepEqual(result.headings.slice(0, 6), ['Pick a booking system', 'Goal', 'Decided', 'Open', 'Next', 'Thread']);
  assert.equal(result.headings.length, 7);
  assert.match(result.headings[6], /^2026-12-29 09:14 Codex/);
  assert.deepEqual(result.links, ['Booking questions', '#^t1', 'Booking questions', '#^d10']);
  assert.deepEqual(result.embeds, []);
  assert.equal(result.active, 0);
  assert.equal(result.ran, false);
  assert.deepEqual(requests, []);
  assert.ok(result.code.some(([, t]) => t.includes('if (boats < 12) reserve();')));
  assert.ok(result.code.every(([, t]) => !/^\s*\$?=/.test(t)));
} finally {
  await o.close();
}
