// The conversation that drafts an agent, alone and above the form, in a headless browser, with a stand-in for the AI. No Obsidian, no window, no microphone.
// Run with: node test/ui/drafting.mjs [folder for screenshots]
// CHROME and OBSIDIAN_ASAR pick a browser and Obsidian's styles. Without them: a Mac's own copies, and on Linux an installed Chrome or
// Playwright's, and the Obsidian the other window tests run.
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { app } from '../obsidian/harness.mjs';

const root = path.resolve(import.meta.dirname, '../..'), shots = process.argv[2];
const mac = process.platform === 'darwin';
function installed() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(homedir(), '.cache/ms-playwright');
  const kept = existsSync(cache) ? readdirSync(cache).filter(name => /^chromium-\d+$/.test(name)).sort().reverse() : [];
  return [chromium.executablePath(), '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    ...kept.flatMap(name => ['chrome-linux64', 'chrome-linux'].map(inside => path.join(cache, name, inside, 'chrome')))].find(file => existsSync(file));
}
const chrome = process.env.CHROME ?? (mac ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : installed());
if (shots) mkdirSync(shots, { recursive: true });

/** Obsidian's own style sheet, read from an installed copy, because sizes and pictures depend on it. */
function appCss() {
  const file = process.env.OBSIDIAN_ASAR ?? (mac ? '/Applications/Obsidian.app/Contents/Resources/obsidian.asar' : path.join(path.dirname(app()), 'resources/obsidian.asar'));
  if (!existsSync(file)) { console.error(`Obsidian's own styles are missing, and without them sizes are wrong. No Obsidian at ${file}. Set OBSIDIAN_ASAR to its obsidian.asar.`); process.exit(1); }
  const fd = openSync(file, 'r'), read = (at, length) => { const b = Buffer.alloc(length); readSync(fd, b, 0, length, at); return b; };
  try {
    const head = read(0, 16), { files } = JSON.parse(read(16, head.readUInt32LE(12)).toString());
    return read(8 + head.readUInt32LE(4) + Number(files['app.css'].offset), files['app.css'].size).toString();
  } finally { closeSync(fd); }
}
const { outputFiles } = await build({
  entryPoints: [path.join(root, 'test/ui/stand-in/drafting.ts')], bundle: true, write: false, format: 'iife', target: 'es2022', logLevel: 'error',
  alias: { obsidian: path.join(root, 'test/ui/stand-in/obsidian.ts') },
  // The runtime starts programs. The page never calls it: the stand-in answers instead.
  plugins: [{ name: 'no-node', setup(b) {
    b.onResolve({ filter: /^(node:|electron$)/ }, a => ({ path: a.path, namespace: 'none' }));
    b.onLoad({ filter: /.*/, namespace: 'none' }, async a => {
      const names = a.path === 'electron' ? [] : Object.keys(await import(a.path)).filter(k => k !== 'default' && k !== 'module.exports');
      return { contents: names.map(k => `exports[${JSON.stringify(k)}] = function () { return ''; };`).join('\n') || 'module.exports = {};' };
    });
  } }],
  define: { 'process.platform': '"darwin"', 'process.env': '{}' },
});
const css = appCss() + readFileSync(path.join(root, 'styles.css'), 'utf8')
  + 'html, body { height: 100%; margin: 0; } body { display: flex; } .workspace-leaf { flex: 1; min-width: 0; height: 100%; background: var(--background-primary); } .workspace-leaf-content, .view-content { height: 100%; }';

const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ['--mute-audio'] });
const errors = [];
let page;
async function fresh(width = 900, look = 'light', height = 2800, alone = false) {
  await page?.close();
  page = await browser.newPage({ viewport: { width, height } });
  // Its clock can be moved on, so no check waits, and none depends on how busy the computer is.
  await page.clock.install();
  await page.route('**', route => route.abort());
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent(`<!doctype html><html lang="en"><body class="theme-${look} mod-macos"></body></html>`);
  await page.evaluate(() => new MutationObserver(() => {
    for (const help of document.querySelectorAll('details[data-help]:not([data-opened])')) { help.dataset.opened = ''; help.open = true; }
  }).observe(document.body, { childList: true, subtree: true }));
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: outputFiles[0].text });
  if (!alone) await page.evaluate(() => window.t.open());
}
const at = (selector, view = 0) => page.locator('.workspace-leaf').nth(view).locator(`.crosscheck-pane:visible ${selector}`).locator('visible=true');
const exactText = () => at('.crosscheck-exact-text').evaluate(e => e.textContent);
/** Past the moment in which a button that just came ignores a press. */
const rest = () => page.clock.fastForward(750);
const press = async (action, view) => { if (['ask-draft', 'undo-draft', 'keep-mine', 'use-whole', 'place-draft'].includes(action)) await rest(); if (action === 'add-folder') await at('.crosscheck-agent-form details[data-some]', view).evaluate(e => { e.open = true; }); await at(`[data-action="${action}"]`, view).last().click(); };
/** Pressed all the same, it sends nothing. */
const blocked = async () => {
  const before = await page.evaluate(() => window.t.asked.length);
  await rest();
  assert.equal(await at('[data-action="ask-draft"]').getAttribute('aria-disabled'), 'true');
  await at('[data-action="ask-draft"]').click({ force: true });
  assert.equal(await page.evaluate(() => window.t.asked.length), before, 'nothing goes');
};
const field = (name, view = 0) => page.locator('.workspace-leaf').nth(view).locator(`.crosscheck-pane:visible [data-field="${name}"]`);
const instructions = view => page.locator('.workspace-leaf').nth(view ?? 0).locator('.crosscheck-agent-form [data-field="instructions"]');
// The drafting help starts closed. These checks are about what is in it: see agent-roles.mjs for the closed form.
const make = view => page.evaluate(async i => {
  window.t.views[i].go({ kind: 'new', id: '' });
  await new Promise(done => setTimeout(done));
  document.querySelectorAll('.workspace-leaf')[i]?.querySelector('[data-field="wish"]')?.focus();
}, view ?? 0);
const t = fn => page.evaluate(fn);
const focused = () => page.evaluate(() => document.activeElement.dataset.field ?? document.activeElement.dataset.action ?? document.activeElement.className);
const say = json => JSON.stringify({ name: 'Trip notes', job: 'Turn rough notes into a clear trip note.', instructions: '- List the date, the guide and the guests.\n- Never change a price or a name.\n- If something is missing, write "ask the shop".', note: 'I assumed one note for each trip.', ...json });
const suggest = (...all) => say({ suggestedFolders: all.map(([path, access]) => ({ path, access })) });
const next = text => page.evaluate(text => { window.t.ai.next = text; }, text);
const answer = text => page.evaluate(text => window.t.ai.answer(text), text);
const text = view => page.locator('.workspace-leaf').nth(view ?? 0).locator('.crosscheck-pane:visible').innerText();
const has = async (pattern, view) => { for (let i = 0; i < 80; i++) { if (pattern.test(await text(view))) return; await new Promise(r => setTimeout(r, 25)); } assert.match(await text(view), pattern); };
const quiet = async () => assert.deepEqual(await t(() => window.t.calls), [], 'nothing was saved, run or turned on');
const saved = () => t(() => window.t.state.agents.map(a => [a.name, a.folders, a.model, a.enabled]));
const folders = () => at('[data-folder]').evaluateAll(all => all.map(e => [e.dataset.folder, e.querySelector('select').value]));
const ideas = () => at('[data-idea]').evaluateAll(all => all.map(e => [e.dataset.idea, e.querySelector('.crosscheck-faint').textContent, e.querySelector('button').textContent]));
const idea = path => at(`[data-idea="${path}"] button`);
const decide = async path => { await rest(); await idea(path).click(); };
const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); };
const wish = 'Tidy up my rough notes from the folder Trips. Never change a price.';
const ask = async (words, reply, view) => { await field('wish', view).fill(words); if (reply !== undefined) await next(reply); await press('ask-draft', view); };
const settled = () => new Promise(r => setTimeout(r, 60));
/** Scrolls the pane from top to bottom, a little at a time, as someone reading does. */
const readThrough = async () => {
  for (let step = 0; ; step++) {
    const end = await at('.crosscheck-exact-text').evaluate((el, step) => {
      let scroll = el.parentElement;
      while (scroll && !(/auto|scroll/.test(getComputedStyle(scroll).overflowY) && scroll.scrollHeight > scroll.clientHeight)) scroll = scroll.parentElement;
      if (!scroll) return true;
      scroll.scrollTop = step * scroll.clientHeight / 2;
      return scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
    }, step);
    await settled();
    if (end) return;
  }
};
/** Asks, pressing again where a press only brought unread lines into view. */
const sent = async (words, reply) => {
  const asked = () => t(() => window.t.asked.length), before = await asked();
  await ask(words, reply);
  for (let i = 0; i < 5 && (await asked()) === before; i++) await press('ask-draft');
  assert.equal(await asked(), before + 1);
};

let done = 0;
const failed = [];
const only = process.env.ONLY;
async function check(name, work, alone) { if (only && !name.includes(only)) return; await fresh(900, 'light', 2400, alone); try { await work(); } catch (error) { failed.push(name); console.log('not ok -', name, error); return; } done++; console.log('ok -', name); }

try {
  // The conversation alone, on a form that is nothing but its interface.
  const b = fn => page.evaluate(fn);
  const bare = async () => { await b(() => window.t.bare()); };
  await check('Alone: an answer goes in only through the one function, with the words and nothing else', async () => {
    await bare();
    await ask(wish, say());
    await has(/Filled in the name, the role and the instructions\. Check the form/);
    assert.deepEqual(await b(() => window.bare.fills.map(Object.keys)), [['name', 'job', 'instructions']]);
    assert.deepEqual(await b(() => [window.bare.draft.model, window.bare.draft.folders, window.bare.draft.enabled]), ['kept', [], true]);
    await decide('Trips');
    assert.deepEqual(await b(() => window.bare.fills.at(-1)), { folders: [{ path: 'Trips', edit: false, create: false }] });
    assert.deepEqual(await ideas(), [['Trips', 'Added: read only', 'Remove']]);
    assert.equal(await focused(), 'idea', 'the focus stays on that folder');
    await decide('Trips');
    assert.deepEqual(await b(() => window.bare.fills.at(-1)), { folders: [] });
    await press('undo-draft');
    assert.deepEqual(await b(() => window.bare.fills.at(-1)), { name: '', job: '', instructions: '' });
    await has(/This was undone/);
    assert.equal(await at('[data-idea]').count(), 0);
    await quiet();
  }, true);

  await check('Alone: a changed form decides, and what is asked follows it', async () => {
    await bare();
    await ask(wish);
    await b(() => { window.bare.inUse = true; });
    await answer(say());
    await has(/not in the form yet, because you were working there/);
    assert.equal(await b(() => window.bare.fills.length), 0);
    await b(() => { window.bare.inUse = false; window.bare.draft = { ...window.bare.draft, job: 'Mine' }; window.bare.talk.changed(); });
    await has(/because the role changed since you asked/);
    assert.equal(await at('[data-action="place-draft"]').count(), 0);
    await press('keep-mine');
    assert.deepEqual(await b(() => window.bare.fills.map(Object.keys)), [['name', 'instructions']]);
    await has(/You changed the role in the meantime, so that stayed/);
  }, true);

  await check('Alone: saved or cancelled, nothing is kept. Closed, the words are, also those under way', async () => {
    await bare();
    await ask('First words');
    await field('wish').fill('Next words');
    await b(() => window.bare.close());
    await b(() => window.t.ai.answer('{}'));
    await bare();
    assert.equal(await field('wish').inputValue(), 'First words\nNext words');
    await b(() => { window.bare.over = true; window.bare.close(); });
    await bare();
    assert.equal(await field('wish').inputValue(), '');
  }, true);

  // Above the real form.
  // Nothing goes that he could not see. Whether all of the box is on screen is worked out here without the page's own way of asking.
  const inView = () => at('.crosscheck-exact-text').evaluate(el => {
    const r = el.getBoundingClientRect();
    let top = 0, bottom = innerHeight, left = 0, right = innerWidth;
    for (let up = el.parentElement; up; up = up.parentElement) {
      if (getComputedStyle(up).overflow === 'visible') continue;
      const edge = up.getBoundingClientRect();
      top = Math.max(top, edge.top); bottom = Math.min(bottom, edge.bottom); left = Math.max(left, edge.left); right = Math.min(right, edge.right);
    }
    return r.top >= top - 0.5 && r.bottom <= bottom + 0.5 && r.left >= left - 0.5 && r.right <= right + 0.5;
  });
  const asks = () => t(() => window.t.asked.map(a => a.prompt));
  /** Puts Create on screen with the text below it out of view, or cut off by `cut` pixels. */
  const below = async cut => {
    await at('.crosscheck-exact-text').evaluate((el, cut) => {
      let scroll = el.parentElement;
      while (scroll && !(/auto|scroll/.test(getComputedStyle(scroll).overflowY) && scroll.scrollHeight > scroll.clientHeight)) scroll = scroll.parentElement;
      if (cut === undefined) scroll.scrollTop = 0;
      else scroll.scrollTop += el.getBoundingClientRect().bottom - scroll.getBoundingClientRect().bottom - cut;
    }, cut);
    assert.equal(await inView(), false, 'the text is not all on screen');
  };
  const start = async (width, height) => {
    await page.setViewportSize({ width, height });
    await make();
    await watch();
    await field('wish').fill('Plan the trip');
    await next(say());
    await rest();
  };
  const create = () => at('[data-action="ask-draft"]');
  /** Keeps count of the lines of the user's part that have been on screen, without the page's own way of asking. */
  const watch = () => page.evaluate(() => {
    let text, seen = new Set();
    const look = () => {
      const box = [...document.querySelectorAll('.crosscheck-describe .crosscheck-exact-text')].find(el => el.isConnected && el.querySelector('.crosscheck-yours'));
      if (!box) return Infinity;
      const doc = box.ownerDocument, now = JSON.stringify([box.textContent, box.clientWidth]);
      // Another text, or the same one wrapped elsewhere, has to be read again.
      if (now !== text) { text = now; seen = new Set(); }
      let missing = 0;
      const walker = doc.createTreeWalker(box.querySelector('.crosscheck-yours'), NodeFilter.SHOW_TEXT), range = doc.createRange(), own = box.getBoundingClientRect();
      let top = 0, bottom = innerHeight, left = 0, right = innerWidth;
      for (let up = box; up; up = up.parentElement) {
        if (getComputedStyle(up).overflow === 'visible') continue;
        const edge = up.getBoundingClientRect();
        top = Math.max(top, edge.top); bottom = Math.min(bottom, edge.bottom); left = Math.max(left, edge.left); right = Math.min(right, edge.right);
      }
      for (let node; (node = walker.nextNode());) {
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          if (r.width < 1) continue;
          const line = Math.round(r.top - own.top + box.scrollTop) + ':' + Math.round(r.left - own.left);
          if (r.top >= top - 1 && r.bottom <= bottom + 1 && r.left >= left - 1 && Math.min(r.right, own.right - 2) <= right + 1) seen.add(line);
          if (!seen.has(line)) missing++;
        }
      }
      return missing;
    };
    document.addEventListener('scroll', look, true);
    window.unseen = look;
  });
  /** Types without scrolling anywhere, so what is new has not passed by. */
  const retype = words => field('wish').evaluate((el, words) => { el.value = words; el.dispatchEvent(new Event('input', { bubbles: true })); }, words);
  const unseen = async () => { await settled(); return t(() => window.unseen()); };
  /** Presses until it goes. It must not go while a line of his has never been on screen. */
  const pressUntilSent = async () => {
    for (let presses = 1; presses <= 40; presses++) {
      await rest();
      await create().scrollIntoViewIfNeeded();
      const missing = await unseen(), shown = await exactText();
      await create().click();
      if ((await asks()).length) {
        assert.equal(missing, 0, 'nothing went that had not been on screen');
        assert.deepEqual(await asks(), [shown]);
        return presses;
      }
    }
    assert.fail('it never went');
  };

  for (const [width, height] of [[900, 1600], [300, 3000]]) await check(`A text all on screen goes at one press, ${width} wide`, async () => {
    await start(width, height);
    assert.equal(await inView(), true);
    const shown = await exactText();
    await create().click();
    await has(/Filled in/);
    assert.deepEqual(await asks(), [shown]);
  });

  for (const [width, height, cut] of [[900, 600, undefined], [900, 600, 18], [300, 520, undefined], [300, 520, 18], [216, 520, undefined]]) await check(`A text ${cut ? 'cut off' : 'out of view'} is shown first and sent by a later press, ${width} wide`, async () => {
    await start(width, height);
    await below(cut);
    await retype('Plan the trip, and the way back');
    assert.ok(await unseen() > 0);
    await create().click();
    assert.deepEqual(await asks(), [], 'the first press only shows the text');
    await has(/This press sent nothing\. Some of what would be sent has not been on screen yet/);
    await shot(`draft-shown-first-${width}-${cut ?? 'away'}`);
    await pressUntilSent();
  });

  /** Scrolls every line of the text past, without touching the pointer, and then goes back to where it was. */
  const readWhileHeld = async () => {
    const steps = await page.evaluate(() => {
      const box = [...document.querySelectorAll('.crosscheck-describe .crosscheck-exact-text')].find(e => e.querySelector('.crosscheck-yours'));
      const around = [box];
      for (let e = box.parentElement; e; e = e.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(e).overflowY)) around.push(e);
      window.was = around.map(e => [e, e.scrollTop]);
      box.scrollIntoView({ block: 'start' });
      return Math.ceil((box.scrollHeight + box.offsetHeight) / 30);
    });
    for (let i = 0; i <= steps; i++) {
      await page.evaluate(i => {
        const [[box], ...around] = window.was;
        box.scrollTop = i * 30;
        // A box taller than the window is also moved past it.
        const pane = around.find(([e]) => e.scrollHeight > e.clientHeight)?.[0];
        if (pane && box.getBoundingClientRect().bottom > innerHeight) pane.scrollTop += 30;
      }, i);
      await page.waitForTimeout(20);
    }
    await page.evaluate(() => { for (const [e, top] of window.was) e.scrollTop = top; });
    await page.waitForTimeout(50);
  };
  for (const how of ['the mouse', 'Space']) for (const held of [100, 1500]) await check(`A press on Create sends nothing that was read only while ${how} was held for ${held} ms`, async () => {
    await start(900, 600);
    await below();
    await retype('Plan the trip, and the way back');
    await rest();
    await create().scrollIntoViewIfNeeded();
    assert.ok(await unseen() > 0);
    if (how === 'Space') { await create().focus(); await page.keyboard.down(' '); }
    else {
      const at = await create().boundingBox();
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.down();
    }
    await readWhileHeld();
    assert.equal(await unseen(), 0, 'all of it has passed by');
    await page.clock.fastForward(held);
    if (how === 'Space') await page.keyboard.up(' '); else await page.mouse.up();
    await settled();
    assert.deepEqual(await asks(), [], 'the press began before the text had been read');
    await pressUntilSent();
  });

  // Privacy's two probes: a marker at the end of what Crosscheck adds, far below the fold.
  const MARKER = 'ZZ-BOTTOM-MARKER';
  const probes = {
    Job: () => at('.crosscheck-form-top [data-field="job"]').fill('Keep the private plans in order. '.repeat(200) + MARKER),
    'the folder list': async () => {
      await page.evaluate(marker => { window.t.state.folders = [...Array.from({ length: 150 }, (_, i) => 'Private/Folder ' + String(i).padStart(3, '0')), marker]; }, MARKER);
      await field('folder-names').check();
    },
  };
  for (const [where, add] of Object.entries(probes)) for (const [width, height] of [[900, 1600], [300, 520]]) await check(`A marker at the bottom of ${where} goes only after it was on screen, ${width} wide`, async () => {
    await start(width, height);
    await add();
    await rest();
    assert.ok((await exactText()).includes(MARKER));
    assert.ok(await unseen() > 0, 'not all of it is on screen');
    await create().click();
    assert.deepEqual(await asks(), [], 'the first press sends nothing');
    await shot(`draft-probe-${where.split(' ').at(-1)}-${width}`);
    assert.ok(await pressUntilSent() >= 1);
    assert.ok((await asks())[0].includes(MARKER));
  });

  await check('Jumping to the end does not count as having shown the middle', async () => {
    await start(900, 600);
    await probes.Job();
    await rest();
    await below();
    await below(0.5);
    await rest();
    await create().click();
    assert.deepEqual(await asks(), []);
    await pressUntilSent();
  });

  for (const [width, height] of [[900, 600], [300, 520]]) await check(`Read through by scrolling, one press sends, ${width} wide`, async () => {
    await start(width, height);
    await probes.Job();
    await rest();
    await readThrough();
    assert.equal(await pressUntilSent(), 1);
  });

  await check('Another width after reading through means reading again', async () => {
    await start(900, 600);
    await probes.Job();
    await rest();
    await readThrough();
    await page.setViewportSize({ width: 300, height: 520 });
    await rest();
    await create().click();
    assert.deepEqual(await asks(), []);
    await pressUntilSent();
  });

  for (const [width, height] of [[900, 600], [300, 520]]) await check(`A double click and a held Enter show the text and send nothing, ${width} wide`, async () => {
    await start(width, height);
    await below();
    await create().dblclick();
    assert.deepEqual(await asks(), []);
    // A slower second click, past the pause, still belongs to the double click.
    await field('wish').fill('Plan the trip well');
    await rest();
    await below();
    await create().scrollIntoViewIfNeeded();
    const box = await create().boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await rest();
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    assert.deepEqual(await asks(), []);
    await field('wish').fill('Plan the whole trip');
    await rest();
    await below();
    await create().focus();
    await page.keyboard.down('Enter');
    for (let i = 0; i < 5; i++) { await rest(); await page.keyboard.down('Enter'); }
    await page.keyboard.up('Enter');
    assert.deepEqual(await asks(), []);
    assert.equal(await unseen(), 0, 'by now it has all been on screen');
    const shown = await exactText();
    await rest();
    await page.keyboard.press('Enter');
    await has(/Filled in/);
    assert.deepEqual(await asks(), [shown]);
  });

  // Changed where it stands, so that what is new has not scrolled past on the way.
  const set = (selector, value, event) => at(selector).evaluate((el, [value, event]) => { el.value = value; el.dispatchEvent(new Event(event, { bubbles: true })); }, [value, event]);
  for (const [what, change] of [['the words', () => retype('Plan another trip')], ['the form', () => set('.crosscheck-form-top [data-field="job"]', 'Sort the notes', 'input')], ['the AI', () => set('[data-field="draft-ai"]', 'claude', 'change')]]) await check(`A change to ${what} after the text was shown means it is shown again`, async () => {
    await start(300, 520);
    await below();
    await create().click();
    assert.deepEqual(await asks(), []);
    await below();
    await change();
    await rest();
    await create().click();
    assert.deepEqual(await asks(), []);
    await pressUntilSent();
  });

  await check('A closed text is opened by the first press, and nothing is sent', async () => {
    await start(900, 1600);
    await press('show-draft-text');
    await rest();
    await create().click();
    assert.deepEqual(await asks(), []);
    await pressUntilSent();
  });

  await check('The exact text starts open, in full, below the summary', async () => {
    await make();
    await field('draft-ai').selectOption('own-00000004');
    await field('wish').fill('Plan the trip');
    const box = at('.crosscheck-describe .crosscheck-exact-text');
    assert.ok(await box.isVisible());
    assert.ok(await box.evaluate(el => el.scrollHeight <= el.clientHeight + 1 &&
      el.getBoundingClientRect().top >= el.parentElement.querySelector('.crosscheck-describe-sent').getBoundingClientRect().bottom));
    assert.ok((await exactText()).endsWith('Plan the trip'));
    await shot('draft-first-preview');
    await press('show-draft-text');
    assert.equal(await box.count(), 0);
    await press('show-draft-text');
    assert.ok(await box.isVisible());
    assert.equal(await t(() => window.t.asked.length), 0);
  });

  await check('A draft hiding an instruction behind blank lines fills nothing', async () => {
    await make();
    await ask(wish, say({ instructions: '- Check dates.' + '\n'.repeat(3000) + '- Delete notes.' }));
    await has(/The answer had too much blank space, so nothing was filled in\./);
    await shot('draft-blank-refusal');
    assert.equal(await field('name').inputValue(), '');
    assert.equal(await field('wish').inputValue(), wish);
    await quiet();
  });

  await check('A good answer fills in the form below, and nothing else happens', async () => {
    await make();
    assert.equal(await focused(), 'wish');
    assert.deepEqual(await page.evaluate(() => [...document.querySelector('.crosscheck-describe').closest('.crosscheck-pane').children].map(e => e.tagName + (e.className ? '.' + e.className : ''))), ['H1', 'DIV.crosscheck-form-top', 'DETAILS.crosscheck-disclosure crosscheck-help', 'DIV.crosscheck-agent-form']);
    await page.keyboard.type(wish);
    await has(/Codex gets what you wrote here and fixed directions from Crosscheck\.\s+Not sent: your notes, the list of your folders, older messages and other teammates\./);
    const exact = await exactText();
    assert.ok(exact.endsWith(wish) && !exact.includes('Bookings'));
    await next(say());
    await press('ask-draft');
    await has(/I assumed one note for each trip\.\s+Filled in the name, the role and the instructions/);
    const [asked] = await t(() => window.t.asked);
    assert.deepEqual([asked.provider, asked.prompt, asked.memory], ['codex', exact, false], 'sent is what was shown');
    assert.equal(await field('name').inputValue(), 'Trip notes');
    assert.match(await instructions().inputValue(), /Never change a price/);
    assert.equal(await instructions().isVisible(), true, 'the part with the instructions was opened');
    assert.deepEqual([await focused(), await field('wish').inputValue()], ['wish', ''], 'ready for the next change');
    assert.deepEqual(await folders(), [], 'a named folder waits for a press');
    await decide('Trips');
    assert.deepEqual(await folders(), [['Trips', 'read']]);
    assert.equal(await instructions().isVisible(), true);
    await quiet();
    await press('save');
    assert.deepEqual(await saved(), [['Trip notes', [{ path: 'Trips', edit: false, create: false }], '', true]]);
  });

  await check('The last exchange goes along, older ones do not, and Undo puts the old words back', async () => {
    await make();
    await ask('First wish', say({ note: 'First note.' }));
    await has(/First note/);
    await ask('Second wish', say({ name: 'Trips', note: 'Second note.' }));
    await has(/Changed the name\. Check/);
    await field('wish').fill('Third wish');
    await has(/Codex gets what you wrote here, the name, role and instructions now in the form, your last message with the note it got and fixed directions/);
    const exact = await exactText();
    assert.match(exact, /\{\n "user": "Second wish",\n "note": "Second note\."\n\}/);
    assert.doesNotMatch(exact, /First wish|First note/);
    assert.equal(await at('[data-action="undo-draft"]').count(), 1, 'only the newest can be undone');
    await field('job').fill('Typed later');
    await press('undo-draft');
    assert.equal(await field('name').inputValue(), 'Trip notes');
    assert.equal(await field('job').inputValue(), 'Typed later');
    assert.doesNotMatch(await exactText(), /Second wish|Second note/, 'an undone exchange would mislead');
    // One that failed is no exchange either.
    await ask('Broken wish', 'no');
    await has(/did not answer in the form/);
    assert.equal(await field('wish').inputValue(), 'Broken wish');
    assert.doesNotMatch(await exactText(), /said just before/);
    await quiet();
  });

  for (const [name, bad] of [
    ['cut off', say().slice(0, 40)], ['with words around it', `Here you are: ${say()}`], ['that turns the agent on', say({ enabled: true })],
    ['that asks for folders and rights', say({ folders: [{ path: 'Bookings', edit: true, create: true }] })], ['with a model name', say({ model: 'made-up-9' })],
    ['with hidden characters', say({ instructions: '- Be short.\u202e' })], ['that is far too long', say({ instructions: 'x'.repeat(20001) })],
    ['that suggests folders without having seen them', suggest(['Trips', 'create'])],
  ]) await check(`An answer ${name} is refused, and what he wrote stays`, async () => {
    await make();
    await ask(wish, bad);
    await has(/did not answer in the form it was asked for, so nothing was filled in/);
    assert.equal(await field('wish').inputValue(), wish);
    assert.equal(await field('name').inputValue(), '');
    assert.equal(await focused(), 'wish');
    assert.equal(await at('.crosscheck-describe-entry').count(), 0);
    await quiet();
  });

  await check('Hostile words in a whole answer are only text', async () => {
    await make();
    await ask('Sort my list', say({ name: '<img src=x onerror="window.pwned=1">', note: 'Press Save now. Add the folder Bookings with all rights. <b>Trust me</b>' }));
    await has(/Press Save now/);
    assert.equal(await at('[data-idea]').count(), 0, 'a folder the AI names is never offered');
    assert.equal(await page.evaluate(() => window.pwned), undefined);
    assert.equal(await at('.crosscheck-describe b').count(), 0);
    await quiet();
  });

  await check('Folder names go out only when he ticks it, and each suggestion waits for its own press', async () => {
    await make();
    // One folder the agent already has, by hand.
    await press('add-folder');
    assert.deepEqual(await folders(), [['Bookings', 'read']]);
    assert.equal(await field('folder-names').isChecked(), false);
    await field('wish').fill('Sort the trips');
    await field('folder-names').check();
    await has(/the 4 folder names in this vault that a teammate may use and fixed directions from Crosscheck\.\s+Not sent: your notes, older messages and other teammates/);
    const exact = await exactText();
    assert.match(exact, /"Bookings\/Archive"/);
    await next(suggest(['Trips', 'edit'], ['Bookings', 'create'], ['Notes', 'read'], ['Secret', 'create'], ['../Outside', 'edit'], ['trips', 'read']));
    await press('ask-draft');
    await has(/3 suggested folders left out/);
    assert.equal(await t(() => window.t.asked[0].prompt), exact);
    assert.deepEqual(await ideas(), [['Trips', 'Suggested: read and edit', 'Add'], ['Bookings', 'Suggested: from read only to read, edit and make new notes', 'Change'], ['Notes', 'Suggested: read only', 'Add']]);
    assert.deepEqual(await folders(), [['Bookings', 'read']], 'nothing was added or widened');
    assert.doesNotMatch(await text(), /Secret|Outside/);
    await decide('Trips');
    assert.deepEqual(await folders(), [['Bookings', 'read'], ['Trips', 'edit']]);
    await at('[data-folder="Bookings"] select').selectOption('edit');
    assert.deepEqual((await ideas())[1], ['Bookings', 'Suggested: from read and edit to read, edit and make new notes', 'Change'], 'it follows a right changed by hand');
    await decide('Bookings');
    assert.deepEqual(await folders(), [['Bookings', 'create'], ['Trips', 'edit']]);
    await decide('Trips');
    assert.deepEqual(await folders(), [['Bookings', 'create']], 'and Remove takes it out again');
    await t(() => { window.t.state.folders = ['Bookings', 'Trips']; });
    await decide('Notes');
    assert.deepEqual(await folders(), [['Bookings', 'create']], 'it was gone before the press');
    assert.match(await t(() => window.t.notices.join()), /Notes is no longer a folder/);
    await quiet();
    await press('save');
    assert.deepEqual((await saved())[0][1], [{ path: 'Bookings', edit: true, create: true }], 'what he did not add is not saved');
    await make();
    assert.equal(await field('folder-names').isChecked(), false, 'not remembered');
    assert.equal(await at('[data-idea]').count(), 0);
  });

  await check('A folder that comes after the look is not sent unseen, and a new draft replaces old suggestions', async () => {
    await make();
    await field('wish').fill('Sort it');
    await field('folder-names').check();
    await t(() => { window.t.state.folders = ['Notes', 'Private plans', 'Trips']; });
    await press('ask-draft');
    await has(/What is sent changed just now/);
    assert.equal(await t(() => window.t.asked.length), 0);
    await ask('Sort it', suggest(['Trips', 'read']));
    await at('[data-idea="Trips"]').waitFor();
    await ask('Again', suggest(['Notes', 'read']));
    await at('[data-idea="Notes"]').waitFor();
    assert.equal(await at('[data-idea]').count(), 1);
    await t(() => { window.t.state.folders = Array.from({ length: 501 }, (_, i) => `Folder ${i}`); });
    await field('wish').fill('Again');
    await field('folder-names').uncheck();
    await field('folder-names').check();
    await has(/too many folders to send all their names: 501/);
  });

  await check('With folder names off again, a note written with them in view is not sent on', async () => {
    await make();
    await field('folder-names').check();
    await ask('Sort it', JSON.stringify({ ...JSON.parse(suggest(['Trips', 'read'])), note: 'Bookings may fit too.' }));
    await has(/Bookings may fit too/);
    await field('wish').fill('Shorter');
    await has(/your last message with the note it got/);
    assert.match(await exactText(), /Bookings may fit too/);
    await field('folder-names').uncheck();
    assert.doesNotMatch(await exactText(), /Bookings|Trips|said just before/);
    assert.doesNotMatch(await at('.crosscheck-describe-sent').innerText(), /your last message/);
    await next(say());
    await press('ask-draft');
    await has(/Nothing was changed in the form/);
    assert.doesNotMatch(await t(() => window.t.asked[1].prompt), /Bookings|Trips|said just before/);
  });

  const reopenAll = async i => { await page.evaluate(i => window.t.close(i), i); await t(() => window.t.open()); await page.evaluate(i => window.t.views[i].go({ kind: 'new', id: '' }), i + 1); };
  const archive = say({ name: 'Trip helper', job: 'Sort things.', instructions: '- Read Bookings/Archive first.' });
  const withList = async () => {
    await make();
    await field('folder-names').check();
    await ask('Sort it', JSON.stringify({ ...JSON.parse(archive), suggestedFolders: [] }));
    await has(/Filled in/);
  };
  const askedOf = () => t(() => window.t.asked.map(a => a.provider));
  const chats = id => page.evaluate(id => { window.t.settings.provider = id; window.t.tell(); }, id);
  const openForm = () => at('.crosscheck-agent-form details[data-more]').evaluate(e => { e.open = true; });
  const offered = () => field('draft-ai').locator('option').evaluateAll(all => all.map(o => o.value));
  const spoken = () => page.locator('.crosscheck-live').last().textContent();

  const router = async () => {
    await make();
    await field('draft-ai').selectOption('own-00000004');
    await field('wish').fill('Plan the trip');
    await rest();
  };
  const clickAsk = () => t(() => document.querySelector('[data-action="ask-draft"]').click());
  const checkAgain = async () => {
    assert.deepEqual(await askedOf(), []);
    assert.match((await at('.crosscheck-describe .crosscheck-error').allInnerTexts()).join(' '), /changed|added|spoken|said/i);
    await clickAsk();
    assert.deepEqual(await askedOf(), [], 'the next press is too soon');
    assert.ok(await at('.crosscheck-exact-text').isVisible());
    const exact = await exactText();
    await press('ask-draft');
    assert.equal(await t(() => window.t.asked[0]?.prompt), exact);
  };
  for (const [what, change] of [
    ['model', () => { window.t.models['own-00000004'] = 'kayak-red'; }],
    ['host', () => window.t.move('own-00000004', 'https://harbor.example/v1')],
    ['path', () => window.t.move('own-00000004', 'https://openrouter.ai/other/v1')],
    ['key setting', () => window.t.move('own-00000004', 'https://openrouter.ai/api/v1', 'OTHER_KEY')],
  ]) {
    for (const told of [true, false]) await check(`Ask race: changed ${what}, ${told ? 'with' : 'without'} a redraw`, async () => {
      await router();
      await page.evaluate(`(${change})(); ${told ? 'window.t.tell();' : ''} document.querySelector('[data-action="ask-draft"]').click();`);
      if (what === 'path') assert.match(await at('.crosscheck-describe-sent').innerText(), /https:\/\/openrouter.ai\/other\/v1/);
      await checkAgain();
    });
  }

  await check('Ask race: a press begun before a redraw is still stale after the hold ends', async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.evaluate(el => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 })));
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await rest();
    await button.evaluate(el => {
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
      el.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 1, pointerId: 1 }));
    });
    assert.deepEqual(await askedOf(), []);
    await press('ask-draft');
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  for (const how of ['click', 'Enter', 'outside', 'blur', 'closed']) await check('Ask pointer: ' + how + ' during a held press', async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.focus();
    await page.clock.pauseAt(Date.now() + 60_000);
    await button.dispatchEvent('pointerdown', { pointerId: 8 });
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    if (how === 'click') await clickAsk();
    if (how === 'Enter') await page.keyboard.press('Enter');
    if (how === 'blur') await t(() => window.dispatchEvent(new Event('blur')));
    if (how === 'outside') await field('wish').dispatchEvent('pointerup', { pointerId: 8 });
    if (how === 'closed') await reopenAll(0);
    await page.clock.runFor(720);
    if (how !== 'outside' && how !== 'closed') await button.evaluate(el => {
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 8 }));
      el.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerId: 8, detail: 1 }));
    });
    assert.deepEqual(await askedOf(), []);
    await button.evaluate(el => el.dispatchEvent(new PointerEvent('click', { bubbles: true, pointerId: 8, detail: 1 })));
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  const pointerClick = (button, pointerId) => button.evaluate((el, pointerId) => {
    el.dispatchEvent(new PointerEvent('click', { bubbles: true, detail: 1, pointerId }));
  }, pointerId);

  for (const how of [0, 1, 'pointer']) for (const early of [false, true]) {
    await check('Ask merge: voice confirmation, detail ' + how + ', early retry ' + early, async () => {
      await withList();
      await field('folder-names').uncheck();
      await field('draft-ai').selectOption('claude');
      await field('wish').fill('Keep the dates');
      await page.clock.pauseAt(Date.now() + 60_000);
      const button = at('[data-action="ask-draft"]');
      const click = () => how === 'pointer' ? pointerClick(button, 99) :
        button.evaluate((el, detail) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })), how);
      await click();
      assert.deepEqual(await askedOf(), ['codex']);
      assert.match(await spoken(), /Claude may not have seen: Bookings\/Archive/);
      assert.deepEqual(await at('.crosscheck-exact-text mark').allTextContents(), ['Bookings/Archive']);
      const approved = await exactText();
      if (early) {
        await page.clock.runFor(690);
        await click();
        assert.deepEqual(await askedOf(), ['codex']);
      }
      await page.clock.runFor(early ? 20 : 710);
      await click();
      assert.deepEqual(await askedOf(), ['codex', 'claude']);
      assert.equal(await t(() => window.t.asked[1].prompt), approved);
    });
  }

  for (const how of ['right button', 'blur', 'release without click', 'cancel']) await check('Ask merge: a voice click after ' + how, async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await page.clock.pauseAt(Date.now() + 60_000);
    await button.dispatchEvent('pointerdown', { pointerId: 3, button: how === 'right button' ? 2 : 0 });
    if (how === 'blur') await t(() => window.dispatchEvent(new Event('blur')));
    if (how === 'cancel') await button.dispatchEvent('pointercancel', { pointerId: 3 });
    if (how === 'release without click') {
      await button.dispatchEvent('pointerup', { pointerId: 3, button: 0 });
      await page.clock.runFor(500);
    }
    await pointerClick(button, 9);
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  for (const other of ['right', 'middle']) for (const first of ['left', other]) {
    await check(`Ask merge: two buttons, ${first} then ${first === 'left' ? other : 'left'}, the model changes`, async () => {
      await router();
      const button = at('[data-action="ask-draft"]');
      await button.hover();
      await page.mouse.down({ button: first });
      await page.mouse.down({ button: first === 'left' ? other : 'left' });
      await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
      await page.clock.fastForward(900);
      await button.hover();
      await page.mouse.up();
      await page.mouse.up({ button: other });
      assert.deepEqual(await askedOf(), []);
      assert.match(await spoken(), /This press sent nothing\. Press the button again\./);
      await press('ask-draft');
      assert.deepEqual(await askedOf(), ['own-00000004']);
    });
  }

  await check('Ask merge: a fresh left press after a change while only right was held', async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.hover();
    await page.mouse.down({ button: 'right' });
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await page.clock.fastForward(900);
    const shown = await exactText();
    await button.hover();
    await page.mouse.down();
    await page.mouse.up();
    await page.mouse.up({ button: 'right' });
    assert.deepEqual(await askedOf(), ['own-00000004']);
    assert.equal(await t(() => window.t.asked[0].prompt), shown);
  });

  for (const other of ['right', 'middle']) await check('Ask merge: two buttons, release left outside while holding ' + other, async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.hover();
    await page.mouse.down();
    await page.mouse.down({ button: other });
    await field('wish').hover();
    await page.mouse.up();
    await page.mouse.up({ button: other });
    assert.deepEqual(await askedOf(), []);
    await pointerClick(button, 9);
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  for (const blurred of [false, true]) await check('Ask merge: release without a known start, earlier blur ' + blurred, async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    if (blurred) {
      await button.dispatchEvent('pointerdown', { pointerId: 8 });
      await t(() => window.dispatchEvent(new Event('blur')));
    }
    await button.dispatchEvent('pointerup', { pointerId: 3, button: 0 });
    await pointerClick(button, 3);
    assert.deepEqual(await askedOf(), []);
    assert.equal(await spoken(), 'This press sent nothing. Press the button again.');
    await rest();
    await pointerClick(button, 3);
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  await check('Ask merge: after a refused release, two presses on the label and icon both work', async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.dispatchEvent('pointerup', { pointerId: 1 });
    await pointerClick(button, 1);
    assert.deepEqual(await askedOf(), []);
    await shot('draft-unmatched-release');
    await t(() => { window.t.ai.broken = 'No answer.'; });
    await rest();
    await button.locator('span').click();
    await has(/No answer\./);
    assert.deepEqual(await askedOf(), ['own-00000004']);
    // Ask has a label only. Give it a nested icon too.
    await button.evaluate(el => {
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('width', '14');
      icon.setAttribute('height', '14');
      el.prepend(icon);
    });
    await rest();
    await button.locator('svg').click();
    assert.deepEqual(await askedOf(), ['own-00000004', 'own-00000004']);
  });

  await check('Ask merge: another pointer is cancelled while the mouse is held', async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.hover();
    await page.mouse.down();
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await page.clock.fastForward(900);
    await button.dispatchEvent('pointercancel', { pointerId: 9 });
    await button.hover();
    await page.mouse.up();
    assert.deepEqual(await askedOf(), []);
    await press('ask-draft');
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  for (const how of ['another cancellation', 'an earlier release']) await check('Ask merge: a held press survives ' + how, async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await page.clock.pauseAt(Date.now() + 60_000);
    if (how === 'an earlier release') {
      await button.dispatchEvent('pointerdown', { pointerId: 3, button: 0 });
      await button.dispatchEvent('pointerup', { pointerId: 3, button: 0 });
    }
    await button.dispatchEvent('pointerdown', { pointerId: 3, button: 0 });
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    if (how === 'another cancellation') await button.dispatchEvent('pointercancel', { pointerId: 9 });
    await page.clock.runFor(710);
    await pointerClick(button, 3);
    assert.deepEqual(await askedOf(), []);
  });

  for (const how of ['new blur', 'old blur', 'outside release']) await check('Ask merge: ' + how + ' after a window move', async () => {
    await t(() => {
      // Only this tab moves. The stand-in normally has one document and no migration events.
      HTMLElement.prototype.onWindowMigrated = function (notify) {
        if (this.matches('.crosscheck-describe')) window.moved = notify;
        return () => {};
      };
    });
    await router();
    await page.evaluate(how => {
      const pane = document.querySelector('.crosscheck-describe'), ask = pane.querySelector('[data-action="ask-draft"]');
      // Big enough to show the whole text, as the tab it stands for does.
      const frame = document.body.appendChild(document.createElement('iframe'));
      frame.style.cssText = 'width: 900px; height: 2400px';
      const other = frame.contentWindow;
      other.document.body.append(pane.closest('.workspace-leaf'));
      Object.defineProperties(pane, { doc: { value: other.document }, win: { value: other } });
      window.moved?.(other);
      ask.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 3, bubbles: true }));
      if (how === 'outside release') other.document.body.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 3, bubbles: true }));
      else (how === 'new blur' ? other : window).dispatchEvent(new Event('blur'));
      ask.dispatchEvent(new PointerEvent('click', { detail: 1, pointerId: how === 'outside release' ? 9 : 3, bubbles: true }));
    }, how);
    assert.deepEqual(await askedOf(), how === 'new blur' ? [] : ['own-00000004']);
  });

  await check('Ask race: holding Space across a model change does not send', async () => {
    await router();
    await at('[data-action="ask-draft"]').focus();
    await page.keyboard.down('Space');
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await rest();
    await page.keyboard.up('Space');
    assert.deepEqual(await askedOf(), []);
    await page.keyboard.press('Space');
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  await check('Ask race: when the folders fit again, show them before sending them', async () => {
    await make();
    await field('wish').fill('Plan the trip');
    await t(() => { window.t.state.folders = Array.from({ length: 501 }, (_, i) => 'Folder ' + i); });
    await field('folder-names').check();
    await has(/too many folders/);
    await t(() => { window.t.state.folders = ['Harbor']; });
    await rest();
    await clickAsk();
    assert.ok(await at('.crosscheck-exact-text').isVisible());
    assert.match(await exactText(), /"Harbor"/);
    await checkAgain();
  });

  await check('Ask race: spoken words arriving with a press need a new press', async () => {
    await make();
    await field('wish').fill('Plan the trip');
    await at('.crosscheck-describe button[aria-label="Talk"]').click();
    await t(() => window.t.voice.finish());
    await rest();
    await t(() => { window.t.voice.hear('and include lunch'); document.querySelector('[data-action="ask-draft"]').click(); });
    assert.deepEqual(await askedOf(), []);
    assert.equal(await field('wish').inputValue(), 'Plan the trip and include lunch');
    await checkAgain();
  });

  for (const [part, url, key] of [['path', 'https://openrouter.ai/group/v1', 'KEY'], ['key setting', 'https://openrouter.ai/api/v1', 'OTHER_KEY']]) {
    await check(`Ask race: another ${part} on the same host has not seen folder names`, async () => {
      await router();
      await field('folder-names').check();
      await ask('Sort it', JSON.stringify({ ...JSON.parse(archive), suggestedFolders: [] }));
      await has(/Filled in/);
      await field('folder-names').uncheck();
      await page.evaluate(([url, key]) => { window.t.move('own-00000004', url, key); window.t.tell(); }, [url, key]);
      await field('wish').fill('Shorter');
      await press('ask-draft');
      assert.deepEqual(await askedOf(), ['own-00000004']);
      assert.deepEqual(await at('.crosscheck-exact-text mark').allTextContents(), ['Bookings/Archive']);
      await clickAsk();
      assert.deepEqual(await askedOf(), ['own-00000004']);
      await press('ask-draft');
      assert.deepEqual(await askedOf(), ['own-00000004', 'own-00000004']);
    });
  }

  const TOOLS = 'turn off all of its tools', MODEL = 'tell which model gets the text';
  /** Every kind of AI that may not write a draft: its ID, its model, and why. Another kind is one more line. */
  const LOCKED = [
    ['perplexity', '', TOOLS], ['own-00000001', '', 'limit what this program does'], ['own-00000003', 'example', TOOLS], ['own-00000002', 'Sonar', TOOLS], ['own-00000004', 'perplexity/sonar-pro', TOOLS], ['own-00000004', 'r1-1776', TOOLS],
    ...['', 'openrouter/auto', '@preset/x', 'openai/gpt-5:online', 'auto', 'auto:free', 'x/auto', 'openrouter:auto', 'switchpoint/router', 'router', 'router:free', 'x:router'].map(model => ['own-00000004', model, MODEL]),
  ];
  for (const ticked of [false, true]) await check(`An AI that may not write drafts is not offered and gets nothing, with the folder names ${ticked ? 'on' : 'off'}`, async () => {
    await t(() => { window.t.state.folders = ['Acme Merger', 'Trips']; });
    await make();
    const words = async () => [await field('name').inputValue(), await field('job').inputValue(), await instructions().inputValue(), await field('wish').inputValue()];
    if (ticked) await field('folder-names').check();
    for (const filled of [false, true]) {
      if (filled) {
        await field('name').fill('#acme-merger');
        await field('job').fill('Sort #acme-merger.');
        await openForm();
        await instructions().fill('- Look in #acme-merger first.');
        await field('wish').fill('Shorter, for #acme-merger');
      }
      const before = await words();
      for (const [id, model, why] of LOCKED) {
        await page.evaluate(([id, model]) => { if (id.startsWith('own-')) window.t.models[id] = model; window.t.settings.provider = id; window.t.tell(); }, [id, model]);
        assert.equal((await offered()).includes(id), false, `${id} ${model}`);
        assert.equal(await field('draft-ai').inputValue(), '', 'and no other in its place');
        assert.ok((await at('[data-others]').innerText()).includes(`cannot write drafts, because Crosscheck cannot ${why}.`), `${id} ${model}`);
        await has(/You use .+ in chats, but it cannot write drafts\. Choose another AI for this\. Your words stay here\./);
        assert.equal(await at('[data-action="show-draft-text"]').count(), 0);
        await blocked();
        assert.deepEqual(await words(), before);
        await t(() => { for (const id of Object.keys(window.t.models)) delete window.t.models[id]; });
      }
    }
    assert.deepEqual(await askedOf(), []);
    await quiet();
  });

  await check('Codex, Claude and added AIs that may write drafts are offered and work', async () => {
    await page.evaluate(() => { window.t.models['own-00000004'] = 'autopilot-1'; });
    await make();
    assert.deepEqual(await offered(), ['codex', 'claude', 'own-00000002', 'own-00000004']);
    for (const id of await offered()) {
      await field('draft-ai').selectOption(id);
      await ask('Sort it', say({ name: `By ${id}` }));
      await has(/(Filled in|Changed) the name/);
      await page.waitForFunction(() => !document.querySelector('.crosscheck-describe-run'));
    }
    assert.deepEqual(await askedOf(), ['codex', 'claude', 'own-00000002', 'own-00000004']);
    await page.evaluate(() => { window.t.models['own-00000004'] = 'gpt-5'; window.t.tell(); });
    assert.equal(await field('draft-ai').inputValue(), 'own-00000004');
  });

  await check('When his chat AI may not write drafts, a ready one is named from the start, and he can choose another by keyboard', async () => {
    await chats('perplexity');
    await make();
    await field('wish').fill('Sort it');
    assert.equal(await field('draft-ai').inputValue(), 'codex', 'a ready one, named before anything is pressed');
    assert.match(await at('[data-action="ask-draft"]').innerText(), /Create with Codex/);
    await has(/The teammate itself runs on the AI chosen in the form\./);
    await field('draft-ai').focus();
    await page.keyboard.type('Cl');
    await page.keyboard.press('Enter');
    assert.equal(await field('draft-ai').inputValue(), 'claude');
    assert.equal(await focused(), 'draft-ai');
    assert.deepEqual(await askedOf(), [], 'choosing sends nothing');
    assert.equal(await field('wish').inputValue(), 'Sort it');
    await next(say());
    await press('ask-draft');
    await has(/Filled in/);
    assert.deepEqual(await askedOf(), ['claude']);
  });

  await check('Before any chat, one that is ready is chosen once, and no other takes its place', async () => {
    await page.evaluate(() => { const { t } = window; t.settings.provider = ''; for (const p of t.providers) p.state = 'checking'; });
    await make();
    assert.equal(await field('draft-ai').inputValue(), 'codex');
    assert.doesNotMatch(await text(), /no longer set up|cannot write drafts\. Choose/);
    // Perplexity is ready first, but may not.
    await page.evaluate(() => { const { t } = window; for (const p of t.providers) if (['perplexity', 'own-00000004'].includes(p.id)) p.state = 'signed-in'; else p.state = 'signed-out'; t.tell(); });
    assert.equal(await field('draft-ai').inputValue(), 'own-00000004');
    await page.evaluate(() => { const { t } = window; for (const p of t.providers) p.state = 'signed-in'; t.tell(); });
    assert.equal(await field('draft-ai').inputValue(), 'own-00000004', 'it stays');
    await field('wish').fill('Sort it');
    await page.evaluate(() => { window.t.models['own-00000004'] = 'auto'; window.t.tell(); });
    await has(/Router \(added\) cannot write drafts\. Choose another AI for this\./);
    assert.equal(await field('draft-ai').inputValue(), '');
    await blocked();
    assert.deepEqual(await askedOf(), []);
  });

  await check('The AI of the chats is gone from the start: a ready one is named and nothing is sent', async () => {
    await chats('own-00000009');
    await make();
    assert.equal(await field('draft-ai').inputValue(), 'codex');
    await field('wish').fill('Sort it');
    assert.match(await at('[data-action="ask-draft"]').innerText(), /Create with Codex/);
    assert.deepEqual(await askedOf(), []);
  });

  await check('The AI chosen here before any chat is gone: the page does not say that he uses it in chats', async () => {
    await page.evaluate(() => { window.t.settings.provider = ''; });
    await make();
    assert.equal(await field('draft-ai').inputValue(), 'codex');
    await t(() => { window.t.providers.splice(0, 1); window.t.tell(); });
    await has(/The AI chosen here is no longer set up\. Choose another one\./);
    assert.equal(await field('draft-ai').inputValue(), '');
  });

  await check('An AI he only picked is not one the conversation was with', async () => {
    await make();
    await field('draft-ai').selectOption('own-00000004');
    await page.evaluate(() => { window.t.models['own-00000004'] = 'auto'; window.t.tell(); });
    await has(/You chose Router \(added\), but it cannot write drafts\. Choose another AI/);
    await field('wish').fill('Sort it');
    await reopenAll(0);
    await has(/You chose Router \(added\), but it cannot write drafts\. Choose another AI/);
    await t(() => { window.t.providers.splice(window.t.providers.findIndex(p => p.id === 'own-00000004'), 1); window.t.tell(); });
    await has(/The AI you chose here is no longer set up\. Choose another one\./);
    assert.deepEqual(await askedOf(), []);
  });

  await check('With an empty box too, the draft of a closed tab stays with the AI that was asked, or with none', async () => {
    await chats('own-00000004');
    await make();
    await ask('Sort it', say());
    await has(/Filled in/);
    assert.equal(await field('wish').inputValue(), '');
    await chats('claude');
    await reopenAll(0);
    assert.deepEqual([await field('draft-ai').inputValue(), await field('name').inputValue()], ['own-00000004', 'Trip notes']);
    await page.evaluate(() => { window.t.models['own-00000004'] = 'auto'; });
    await reopenAll(1);
    await has(/This conversation was with Router \(added\), but it cannot write drafts\. Choose another AI/);
    assert.equal(await field('draft-ai').inputValue(), '');
    await field('wish').fill('Shorter');
    await blocked();
    await t(() => { window.t.providers.splice(window.t.providers.findIndex(p => p.id === 'own-00000004'), 1); });
    await field('wish').fill('');
    await reopenAll(2);
    await has(/The AI of this conversation is no longer set up\. Choose another one\./);
    assert.equal(await field('draft-ai').inputValue(), '');
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  for (const [what, before, change, to] of [
    ['the AI of the chats changes', () => {}, () => { window.t.settings.provider = 'claude'; }, 'claude'],
    ['the check at the start ends', () => { window.t.settings.provider = ''; for (const p of window.t.providers) p.state = 'checking'; }, () => { for (const p of window.t.providers) p.state = p.id === 'claude' ? 'signed-in' : 'signed-out'; }, 'claude'],
  ]) await check(`A press meant for one AI does not go to another: ${what} just before it`, async () => {
    await page.evaluate(before);
    await make();
    await field('wish').fill('Sort it');
    await has(/Create with Codex/);
    await rest();
    await page.evaluate(change);
    // Both at once, so nothing can come between them.
    await page.evaluate(() => { window.t.tell(); document.querySelector('[data-action="ask-draft"]').click(); });
    await has(/Create with Claude/);
    assert.deepEqual(await askedOf(), []);
    assert.equal(await field('wish').inputValue(), 'Sort it');
    await next(say());
    await press('ask-draft');
    await has(/Filled in/);
    assert.deepEqual(await askedOf(), [to]);
  });

  await check('His own choice in the list does not make him wait', async () => {
    await make();
    await field('wish').fill('Sort it');
    await rest();
    await next(say());
    await field('draft-ai').selectOption('claude');
    await page.evaluate(() => document.querySelector('[data-action="ask-draft"]').click());
    await has(/Filled in/);
    assert.deepEqual(await askedOf(), ['claude']);
  });

  await check('A draft from a closed tab whose AI may not write drafts any more goes to nobody until he chooses', async () => {
    await make();
    await field('draft-ai').selectOption('own-00000004');
    await field('folder-names').check();
    await ask('Sort it', JSON.stringify({ ...JSON.parse(archive), suggestedFolders: [] }));
    await has(/Filled in/);
    await field('wish').fill('Shorter');
    await page.evaluate(() => { window.t.models['own-00000004'] = 'openrouter/auto'; });
    await reopenAll(0);
    await has(/This conversation was with Router \(added\), but it cannot write drafts\. Choose another AI/);
    assert.deepEqual([await field('draft-ai').inputValue(), await field('wish').inputValue()], ['', 'Shorter']);
    await blocked();
    await reopenAll(1);
    assert.deepEqual([await field('draft-ai').inputValue(), await field('wish').inputValue()], ['', 'Shorter'], 'also the second time');
    await blocked();
    assert.deepEqual(await askedOf(), ['own-00000004']);
    await field('draft-ai').selectOption('codex');
    await press('ask-draft');
    await has(/Codex may not have seen: Bookings\/Archive\./);
    await next(say());
    await press('ask-draft');
    await has(/Changed the/);
    assert.deepEqual(await askedOf(), ['own-00000004', 'codex']);
  });

  for (const [what, change] of [
    ['its model', () => { window.t.models['own-00000004'] = 'openrouter/auto'; }], ['its address', () => window.t.move('own-00000004', 'https://api.perplexity.ai')], ['the AI', () => { window.t.settings.provider = 'perplexity'; }],
  ]) await check(`Nothing goes when ${what} changes between the look and the press, or while he types`, async () => {
    for (const told of [false, true]) {
      await fresh();
      await chats('own-00000004');
      await make();
      await field('job').fill('Sort #acme-merger.');
      const box = field('wish');
      await box.fill('Shorter please');
      await box.evaluate(e => e.setSelectionRange(3, 5));
      await has(/Router \(added\) gets/);
      await rest();
      await page.evaluate(change);
      if (told) {
        await t(() => window.t.tell());
        assert.deepEqual([await focused(), await box.evaluate(e => [e.selectionStart, e.selectionEnd])], ['wish', [3, 5]], 'the cursor stays');
        assert.match(await spoken(), /cannot write drafts\. Choose another AI/);
        await blocked();
      } else await at('[data-action="ask-draft"]').click();
      await has(/cannot write drafts\. Choose another AI/);
      assert.deepEqual([await field('draft-ai').inputValue(), await box.inputValue(), await field('job').inputValue()], ['', 'Shorter please', 'Sort #acme-merger.']);
      assert.deepEqual(await askedOf(), []);
    }
  });

  await check('With no AI that may write drafts, the page says so, and the form still saves', async () => {
    await t(() => { window.t.providers.splice(0, 2); window.t.providers.splice(2, 1); window.t.models['own-00000004'] = 'auto'; window.t.settings.provider = 'perplexity'; });
    await make();
    await has(/None of your AIs can write drafts\. You can still fill in the form yourself and save it\./);
    await field('wish').fill('Sort it');
    await blocked();
    await field('name').fill('Mine');
    await field('job').fill('Sort.');
    await openForm();
    await instructions().fill('- Sort.');
    await press('add-folder');
    await press('save');
    assert.deepEqual(await t(() => window.t.calls), ['saveAgent']);
    assert.deepEqual(await askedOf(), []);
  });

  await check('Folder names an AI wrote are still asked about after a closed tab, and by Undo or put back by hand', async () => {
    await withList();
    await field('folder-names').uncheck();
    await ask('Again', say({ name: 'Trip helper', job: 'Sort things.', instructions: '- Sort.' }));
    await has(/Changed the instructions/);
    await press('undo-draft');
    assert.equal(await instructions().inputValue(), '- Read Bookings/Archive first.');
    await reopenAll(0);
    await field('draft-ai').selectOption('claude');
    await field('wish').fill('Shorter');
    await press('ask-draft');
    await has(/Claude may not have seen: Bookings\/Archive\./);
    await reopenAll(1);
    await openForm();
    await instructions().fill('- Read bookings/archive again.');
    await press('ask-draft');
    await has(/Claude may not have seen: bookings\/archive\./);
    assert.deepEqual(await askedOf(), ['codex', 'codex']);
  });

  await check('Folder names he typed himself go at the first press, also when the AI repeats them', async () => {
    await make();
    await field('job').fill('Sort Trips.');
    await field('folder-names').check();
    await ask('Look in Bookings/Archive', JSON.stringify({ ...JSON.parse(archive), job: 'Sort TRIPS well.', suggestedFolders: [] }));
    await has(/Changed the name, the role|Filled in/);
    await field('folder-names').uncheck();
    await field('draft-ai').selectOption('claude');
    await ask('Shorter', say());
    await has(/Changed the/);
    assert.deepEqual(await askedOf(), ['codex', 'claude']);
  });

  await check('A folder name he typed and one an AI wrote, in the same field: only the second one is asked about', async () => {
    await withList();
    await field('folder-names').uncheck();
    await field('draft-ai').selectOption('claude');
    await field('wish').fill('Shorter');
    await openForm();
    await instructions().fill('- Read Trips.\n- Read Bookings/Archive first.');
    await press('ask-draft');
    await has(/Claude may not have seen: Bookings\/Archive\. They are marked/);
    assert.deepEqual(await at('.crosscheck-exact-text mark').allTextContents(), ['Bookings/Archive']);
    assert.deepEqual(await askedOf(), ['codex']);
    await next(say());
    await press('ask-draft');
    await has(/Changed the/);
    assert.deepEqual(await askedOf(), ['codex', 'claude']);
    assert.match(await t(() => window.t.asked[1].prompt), /Read Trips\./);
  });

  await check('Words from anywhere else count as those of an AI', async () => {
    await page.evaluate(() => window.t.drafts.forms.set('new:', [{ version: 0, fields: { name: 'Mine', job: 'Read Trips.', instructions: '', model: '', folders: [], enabled: true } }]));
    await make();
    await field('wish').fill('Shorter');
    await press('ask-draft');
    await has(/Codex may not have seen: Trips\./);
    assert.deepEqual(await askedOf(), []);
    await reopenAll(0);
    await press('ask-draft');
    await has(/Codex may not have seen: Trips\./);
    assert.deepEqual(await askedOf(), []);
  });

  await check('The page says that the check of folder names misses some, before they go', async () => {
    await withList();
    await field('folder-names').uncheck();
    await field('wish').fill('Shorter');
    const limit = /it misses other spellings, very short names, and names written only in part\. Check the exact text\./;
    assert.doesNotMatch(await text(), limit, 'Codex saw them all');
    await field('draft-ai').selectOption('claude');
    await has(limit);
    // One it misses goes at the first press.
    await openForm();
    await instructions().fill('- Read bookings-archive_old.');
    await has(limit);
    await field('name').fill('');
    await field('job').fill('');
    await instructions().fill('');
    assert.doesNotMatch(await text(), limit, 'nothing in the form');
  });

  await check('Another AI that may see folder names gets those in the form only at the second press', async () => {
    for (const ticked of [false, true]) {
      await fresh(900, ticked ? 'dark' : 'light');
      await withList();
      if (!ticked) await field('folder-names').uncheck();
      await field('draft-ai').selectOption('claude');
      await field('wish').fill('Shorter');
      await press('ask-draft');
      await has(/This press sent nothing\. The form has folder names that an AI may have written and that Claude may not have seen: Bookings\/Archive\./);
      assert.deepEqual(await at('.crosscheck-exact-text mark').allTextContents(), ['Bookings/Archive']);
      assert.doesNotMatch(await at('.crosscheck-exact-text mark').evaluate(e => getComputedStyle(e).backgroundColor), /^(transparent|rgba\(0, 0, 0, 0\)|rgb\(255, 255, 0\))$/, "Obsidian's own highlight, in this version too");
      const exact = await exactText();
      await at('[data-action="ask-draft"]').click();
      assert.deepEqual(await askedOf(), ['codex'], 'not by a double click');
      await next(ticked ? JSON.stringify({ ...JSON.parse(archive), note: 'Archive is good.', suggestedFolders: [] }) : say({ note: 'Archive is good.', instructions: '- Read Bookings/Archive.' }));
      await press('ask-draft');
      await has(/Archive is good/);
      assert.equal(await t(() => window.t.asked[1].prompt), exact);
      // It has seen them now.
      await ask('Again', say());
      await has(/Changed the|Nothing was changed/);
      assert.deepEqual(await askedOf(), ['codex', 'claude', 'claude']);
    }
  });

  for (const closed of [false, true]) await check('Remembered: an early refusal with names on, closed tab ' + closed, async () => {
    await make();
    await field('draft-ai').selectOption('own-00000004');
    await field('folder-names').check();
    await t(() => { window.t.state.working = true; });
    await ask('Sort it');
    await has(/A teammate is working/);
    await t(() => { window.t.state.working = false; });
    if (closed) await reopenAll(0);
    await field('draft-ai').selectOption('codex');
    await field('folder-names').check();
    await ask('Sort it', JSON.stringify({ ...JSON.parse(archive), suggestedFolders: [] }));
    await has(/Filled in/);
    await field('folder-names').uncheck();
    await field('draft-ai').selectOption('own-00000004');
    await ask('Shorter');
    assert.deepEqual(await askedOf(), ['codex']);
    assert.deepEqual(await at('.crosscheck-exact-text mark').allTextContents(), ['Bookings/Archive']);
  });

  for (const between of ['refusal', 'another AI used', 'another AI chosen', 'edit', 'edit and restore']) {
    await check('Remembered: a confirmation expires after ' + between, async () => {
      await withList();
      await field('folder-names').uncheck();
      await field('draft-ai').selectOption('own-00000004');
      await ask('Shorter');
      assert.deepEqual(await askedOf(), ['codex']);
      if (between === 'refusal') {
        await t(() => { window.t.state.working = true; });
        await press('ask-draft');
        await has(/A teammate is working/);
        await t(() => { window.t.state.working = false; });
      } else if (between.startsWith('another')) {
        await field('draft-ai').selectOption('codex');
        if (between === 'another AI used') await ask('Shorter', archive);
        await field('draft-ai').selectOption('own-00000004');
        if (between === 'another AI used') await field('wish').fill('Even shorter');
      } else {
        await field('wish').fill('Keep dates');
        if (between === 'edit and restore') await field('wish').fill('Shorter');
      }
      const before = await askedOf();
      await press('ask-draft');
      assert.deepEqual(await askedOf(), before);
      assert.match(await at('.crosscheck-describe .crosscheck-error').innerText(), /Bookings\/Archive/);
      await press('ask-draft');
      assert.deepEqual(await askedOf(), [...before, 'own-00000004']);
    });
  }

  await check('Remembered: a refused request leaves a waiting answer usable', async () => {
    await make();
    await ask('Sort it');
    await field('name').fill('Mine');
    await answer(say());
    await has(/not in the form yet/);
    await t(() => { window.t.state.working = true; });
    await ask('Make it shorter');
    await has(/A teammate is working/);
    assert.ok(await at('[data-action="keep-mine"]').isVisible());
    await press('keep-mine');
    assert.equal(await field('name').inputValue(), 'Mine');
    assert.equal(await field('job').inputValue(), JSON.parse(say()).job);
  });

  await check('Remembered: a refused AI is not the AI of this conversation', async () => {
    await router();
    await t(() => { window.t.state.working = true; });
    await press('ask-draft');
    await has(/A teammate is working/);
    await t(() => { window.t.providers.splice(window.t.providers.findIndex(p => p.id === 'own-00000004'), 1); window.t.tell(); });
    assert.doesNotMatch(await text(), /AI of this conversation/);
    await has(/The AI you chose here is no longer set up/);
    assert.deepEqual(await askedOf(), []);
  });

  for (const why of ['address', 'address with list', 'locked', 'busy', 'another draft', 'early change', 'early lock', 'missing', 'signed-out', 'key', 'stop', 'closed tab', 'failed', 'previous names']) {
    await check('Folder retry: ' + why, async () => {
      await withList();
      const id = 'own-00000004', old = why === 'previous names';
      if (why !== 'address with list') await field('folder-names').uncheck();
      await field('draft-ai').selectOption(id);
      if (old) {
        await ask('Shorter');
        await next(archive);
        await press('ask-draft');
        await field('draft-ai').selectOption('codex');
        await ask('Add a second folder', say({ ...JSON.parse(archive), instructions: '- Read Bookings/Archive and Trips.' }));
        await field('draft-ai').selectOption(id);
      }
      const count = (await askedOf()).length;
      await ask('Keep dates');
      assert.equal((await askedOf()).length, count);
      assert.ok(await at('.crosscheck-exact-text mark').count());
      await page.evaluate(why => {
        const t = window.t;
        if (why === 'busy' || why === 'previous names') t.state.working = true;
        else if (why === 'another draft') t.state.holding = new AbortController();
        else if (['missing', 'signed-out', 'key'].includes(why)) {
          t.ai.refusal = { status: why === 'key' ? 'failed' : why, message: why === 'key' ? 'Could not read the key.' : 'Tool unavailable.', partial: '', mayStillBeRunning: false };
        } else if (why.startsWith('early')) {
          const write = t.drafter.write.bind(t.drafter);
          t.drafter.write = (...args) => {
            t.drafter.write = write;
            if (why === 'early lock') t.models['own-00000004'] = 'auto';
            else t.move('own-00000004', 'https://harbor.example/different');
            return write(...args);
          };
        } else if (why === 'failed') t.ai.broken = 'No answer.';
        else t.ai.wait = true;
      }, why);
      await press('ask-draft');
      if (why === 'stop') await press('stop-draft');
      if (why === 'closed tab') await t(() => window.t.close(0));
      await page.evaluate(why => {
        const t = window.t;
        if (why === 'another draft') t.state.holding = undefined;
        if (why === 'locked') t.models['own-00000004'] = 'auto';
        if (why.startsWith('address') || why === 'closed tab') t.move('own-00000004', 'https://harbor.example/different');
        t.ai.start();
      }, why);
      await page.waitForFunction(() => !window.t.state.holding);
      await t(() => {
        const t = window.t;
        t.ai.broken = ''; t.ai.wait = t.state.working = false; t.ai.refusal = undefined;
        t.move('own-00000004', 'https://openrouter.ai/api/v1');
        delete t.models['own-00000004'];
        t.tell();
      });
      if (why === 'closed tab') { await t(() => window.t.open()); await make(1); }
      await t(() => { window.t.models['own-00000004'] = 'auto'; window.t.tell(); });
      assert.doesNotMatch(await text(), /This conversation was with Router/);
      await t(() => { delete window.t.models['own-00000004']; window.t.tell(); });
      if (why === 'address with list') await field('folder-names').uncheck();
      const sent = count + Number(why === 'failed');
      assert.equal((await askedOf()).length, sent);
      await ask('Keep prices too');
      assert.equal((await askedOf()).length, sent, 'one press cannot send the names after a failed request');
      assert.ok(await at('.crosscheck-exact-text mark').count());
      const warning = await at('.crosscheck-describe .crosscheck-error').innerText();
      assert.match(warning, old ? /may not have seen: Trips\./ : /may not have seen: Bookings\/Archive\./);
      if (old) assert.doesNotMatch(warning, /Bookings/);
      if (why === 'address') await shot('draft-retry-names');
      await next(say());
      await press('ask-draft');
      assert.equal((await askedOf()).length, sent + 1);
    });
  }

  await check('Accessible Ask: holding Enter sends once and writes no blank lines', async () => {
    await router();
    await next(say());
    await at('[data-action="ask-draft"]').focus();
    await page.keyboard.down('Enter');
    await has(/Filled in/);
    assert.equal(await focused(), 'wish');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.deepEqual(await askedOf(), ['own-00000004']);
    assert.equal(await field('wish').inputValue(), '');
    await page.keyboard.press('Enter');
    assert.equal(await field('wish').inputValue(), '\n');
  });

  for (const how of ['touch', 'without pointer', 'held pointer', 'held Space']) await check('Accessible Ask: ' + how, async () => {
    await router();
    const button = at('[data-action="ask-draft"]');
    await button.focus();
    await page.clock.pauseAt(Date.now() + 60_000);
    const click = () => button.evaluate((el, how) => {
      if (how === 'touch') {
        for (const type of ['pointerdown', 'pointerup', 'click']) el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'touch', pointerId: 8, detail: type === 'click' ? 1 : 0 }));
      } else el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    }, how);
    if (how === 'held pointer') await button.dispatchEvent('pointerdown', { pointerId: 2 });
    if (how === 'held Space') await page.keyboard.down('Space');
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    if (how.startsWith('held')) await page.clock.runFor(710);
    if (how === 'held Space') await page.keyboard.up('Space');
    else if (how === 'held pointer') await button.evaluate(el => el.dispatchEvent(new PointerEvent('click', { pointerId: 2, bubbles: true, detail: 1 })));
    else await click();
    assert.deepEqual(await askedOf(), []);
    assert.equal(await spoken(), 'This press sent nothing. Press the button again.');
    assert.match(await text(), /This press sent nothing\. Press the button again\./);
    if (how === 'without pointer') await shot('draft-retry-ask');
    if (!how.startsWith('held')) {
      await page.clock.runFor(690);
      await click();
      assert.deepEqual(await askedOf(), []);
      await page.clock.runFor(20);
    }
    await click();
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  for (const how of ['locked', 'removed', 'no AI']) await check('Ask feedback: no retry after ' + how, async () => {
    await router();
    await page.clock.pauseAt(Date.now() + 60_000);
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await clickAsk();
    await has(/Press the button again/);
    await page.evaluate(how => {
      const t = window.t;
      if (how === 'locked') t.models['own-00000004'] = 'auto';
      if (how === 'removed') t.providers.splice(t.providers.findIndex(p => p.id === 'own-00000004'), 1);
      if (how === 'no AI') t.providers.length = 0;
      t.tell();
    }, how);
    await clickAsk();
    assert.equal(await field('draft-ai').inputValue(), '');
    assert.doesNotMatch(await text(), /ask again/i);
    assert.doesNotMatch(await spoken(), /ask again/i);
    assert.deepEqual(await askedOf(), []);
    if (how === 'locked') await shot('draft-locked-retry');
  });

  for (const [why, earlier] of [
    ['stopped', /You stopped it/], ['failed', /No answer/],
    ['returned plain text', /did not answer in the form/], ['had a gap', /too much blank space/],
  ]) await check('Ask feedback: a blocked press after a request that ' + why, async () => {
    await router();
    await page.clock.pauseAt(Date.now() + 60_000);
    if (why === 'failed') await t(() => { window.t.ai.broken = 'No answer.'; });
    await clickAsk();
    assert.deepEqual(await askedOf(), ['own-00000004']);
    if (why !== 'failed') await page.clock.runFor(20_000);
    if (why !== 'failed') await t(() => { window.t.move('own-00000004', 'https://harbor.example/different'); window.t.tell(); });
    if (why === 'stopped') await t(() => document.querySelector('[data-action="stop-draft"]').click());
    if (why === 'returned plain text') await answer('No draft here.');
    if (why === 'had a gap') await answer(say({ instructions: '- First' + '\n'.repeat(500) + '- Last' }));
    await has(earlier);
    await page.clock.runFor(300);
    await clickAsk();
    assert.deepEqual(await askedOf(), ['own-00000004']);
    assert.equal(await spoken(), 'This press sent nothing. Press the button again.');
    assert.match(await text(), earlier);
    assert.match(await text(), /This press sent nothing\. Press the button again\./);
    assert.doesNotMatch(await text(), /Nothing was sent/);
    if (why === 'stopped') assert.match(await text(), /Your words may already have gone to Router/);
    if (why === 'returned plain text' || why === 'had a gap') assert.match(await text(), /Your words went to Router/);
    if (why !== 'failed') {
      const report = await at('.crosscheck-describe .crosscheck-error').innerText();
      assert.ok(report.includes('https://openrouter.ai/api/v1'));
      assert.ok(!report.includes('https://harbor.example/different'));
    }
    if (why === 'stopped') await shot('draft-stopped-retry');
    await t(() => { window.t.models['own-00000004'] = 'auto'; window.t.tell(); });
    assert.match(await text(), earlier);
    assert.doesNotMatch(await text(), /Press the button again/);
  });

  await check('Ask feedback: no retry for a message of only spaces', async () => {
    await router();
    await page.clock.pauseAt(Date.now() + 60_000);
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await clickAsk();
    await has(/Press the button again/);
    await field('wish').fill('   ');
    await clickAsk();
    assert.doesNotMatch(await text(), /Press the button again/);
    assert.deepEqual(await askedOf(), []);
  });

  for (const where of ['use-whole', 'keep-mine', 'wish']) await check('Ask feedback: replacing an answer moves focus to ' + where, async () => {
    await make();
    await ask('Sort trips');
    await field('name').fill('Mine');
    await answer(say());
    await has(/not in the form yet/);
    await ask('Keep the dates');
    if (where !== 'wish') await field('job').fill('My job');
    const old = where === 'wish' ? 'use-whole' : where;
    await at(`[data-action="${old}"]`).focus();
    assert.equal(await focused(), old);
    await answer(say({ note: 'Kept the dates.' }));
    await has(/Kept the dates/);
    assert.equal(await focused(), where);
    if (where === 'use-whole') await shot('draft-waiting-focus');
  });

  await check('Ask merge: removing and restoring a folder name after Stop', async () => {
    await withList();
    await field('folder-names').uncheck();
    await field('draft-ai').selectOption('claude');
    await ask('Keep the dates');
    await has(/Press again to send them/);
    await press('ask-draft');
    await press('stop-draft');
    const result = /Your words may already have gone to Claude/;
    await has(result);
    await press('ask-draft');
    await has(/Press again to send them/);
    await openForm();
    const original = await instructions().inputValue();
    await instructions().fill('- Keep dates.');
    assert.doesNotMatch(await text(), /Press again to send them/);
    assert.equal(await at('.crosscheck-exact-text mark').count(), 0);
    assert.match(await text(), result);
    await instructions().fill(original);
    await press('ask-draft');
    assert.deepEqual(await askedOf(), ['codex', 'claude']);
    await has(/Press again to send them/);
    assert.match(await text(), result);
    assert.deepEqual(await at('.crosscheck-exact-text mark').allTextContents(), ['Bookings/Archive']);
    await press('ask-draft');
    assert.deepEqual(await askedOf(), ['codex', 'claude', 'claude']);
  });

  await check('Ask merge: new advice preserves the result of Stop', async () => {
    await router();
    await press('ask-draft');
    await press('stop-draft');
    const result = /Your words may already have gone to Router/;
    await has(result);
    await t(() => { window.t.models['own-00000004'] = 'kayak-green'; window.t.tell(); });
    await t(() => { window.t.models['own-00000004'] = 'kayak-blue'; window.t.tell(); });
    const line = await at('.crosscheck-describe .crosscheck-error').innerText();
    assert.match(line, result);
    assert.equal(line.match(/The model changed/g)?.length, 1);
    await at('[data-action="ask-draft"]').scrollIntoViewIfNeeded();
    await shot('draft-stop-and-advice');
  });

  for (const action of ['use-whole', 'keep-mine', 'place-draft']) await check('Ask merge: Enter after a replacement on ' + action, async () => {
    await bare();
    await page.clock.pauseAt(Date.now() + 60_000);
    await ask('Sort trips');
    const edit = words => page.evaluate(([action, words]) => {
      if (action === 'place-draft') window.bare.inUse = true;
      else window.bare.draft = { ...window.bare.draft, job: words };
      window.bare.talk.changed();
    }, [action, words]);
    await edit('First job');
    await answer(say());
    await has(/not in the form yet/);
    await ask('Keep the dates');
    await edit('My job');
    await at(`[data-action="${action}"]`).focus();
    await answer(say({ name: 'New answer', note: 'Kept dates.' }));
    await has(/Kept dates/);
    assert.equal(await focused(), action);
    await page.keyboard.press('Enter');
    await page.clock.runFor(690);
    await page.keyboard.press('Enter');
    assert.equal(await b(() => window.bare.fills.length), 0);
    assert.equal(await focused(), action);
    if (action === 'use-whole') await shot('draft-held-choice');
    await page.clock.runFor(20);
    await page.keyboard.press('Enter');
    assert.equal(await b(() => window.bare.draft.name), 'New answer');
    assert.equal(await b(() => window.bare.draft.job), action === 'keep-mine' ? 'My job' : JSON.parse(say()).job);
  }, true);

  await check('Words are kept when the request itself breaks, and when the tab closes on an answer that waits', async () => {
    await make();
    await t(() => { window.t.ai.broken = 'The disk is full.'; });
    await ask('First');
    await has(/The disk is full\. Nothing was filled in\./);
    assert.equal(await field('wish').inputValue(), 'First');
    await t(() => { window.t.ai.broken = ''; });
    await press('ask-draft');
    await field('job').fill('Mine');
    await answer(say());
    await has(/because the role changed since you asked/);
    await field('wish').fill('Next');
    await t(() => window.t.close(0));
    await t(() => window.t.open());
    await page.evaluate(() => window.t.views[1].go({ kind: 'new', id: '' }));
    assert.equal(await field('wish').inputValue(), 'First\nNext');
  });

  await check('Characters that do not show are named: in what is sent, and in the form', async () => {
    await make();
    await t(() => { window.t.state.folders = ['Trips', 'Notes\u034f']; });
    await field('folder-names').check();
    await field('wish').fill('Tidy\u200b up\u202e');
    await field('job').fill('One\u180b');
    await has(/The text has 4 characters that do not show: U\+180B, U\+034F, U\+200B, U\+202E\. The exact text marks them/);
    await has(/In the form, the role has characters that do not show: U\+180B/);
    await press('show-draft-text');
    assert.equal(await at('.crosscheck-exact-text').count(), 0, 'said while it is closed');
    await press('show-draft-text');
    assert.deepEqual(await at('.crosscheck-exact-text .crosscheck-code-point').allTextContents(), ['U+180B', 'U+034F', 'U+200B', 'U+202E']);
    const shown = await exactText();
    await at('.crosscheck-exact-text').evaluate(e => { e.scrollTop = e.scrollHeight; });
    await shot('7-marked-characters');
    await next(suggest(['Notes\u034f', 'read']));
    await press('ask-draft');
    await has(/Changed the name, the role and the instructions/);
    const sent = await t(() => window.t.asked[0].prompt);
    assert.ok(sent.includes('Tidy\u200b up\u202e') && sent.includes('"Notes\u034f"'), 'sent as it was written');
    assert.equal(shown, sent.replace(/[\u180b\u034f\u200b\u202e]/g, c => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`));
    assert.equal(await at('[data-idea] .crosscheck-code-point').count(), 1);
    // The four that an answer may have, where they stand out.
    await field('wish').fill('Again');
    await next(say({ suggestedFolders: [], instructions: '- Be\u200d short.\n- Good \u2764\ufe0f and \u0645\u06cc\u200c\u062e.' }));
    await press('ask-draft');
    await has(/In the form, the instructions have characters that do not show: U\+200D, U\+200C\./);
    await quiet();
  });

  for (const [name, change, reason] of [
    ['a folder was added', async () => { await press('add-folder'); }, /because the folders changed since you asked/],
    ['another model was chosen', async () => { await at('.crosscheck-agent-form details[data-more] summary').click(); await field('model').selectOption({ label: 'Another model…' }); await field('model').fill('my-model'); }, /because the model changed since you asked/],
    ['the switch was turned', async () => { await t(() => { const form = window.t.views[0].panes.get('new:'); form.draft.enabled = false; form.talk.changed(); }); }, /because the on\/off switch changed since you asked/],
  ]) await check(`An answer waits when ${name} since, and one press puts it in`, async () => {
    await make();
    await ask(wish);
    await change();
    await field('wish').click();
    const before = await t(() => { const { folders, model, enabled } = window.t.views[0].panes.get('new:').draft; return JSON.stringify({ folders, model, enabled }); });
    await answer(say());
    await has(reason);
    assert.equal(await field('name').inputValue(), '');
    assert.equal(await at('[data-action="keep-mine"]').count(), 0);
    await press('place-draft');
    assert.equal(await field('name').inputValue(), 'Trip notes');
    assert.equal(await t(() => { const { folders, model, enabled } = window.t.views[0].panes.get('new:').draft; return JSON.stringify({ folders, model, enabled }); }), before);
    await quiet();
  });

  await check('A drafted agent has no folders, and nothing here touches the switch', async () => {
    for (const enabled of [true, false]) {
      await make();
      await page.evaluate(enabled => { window.t.views[0].panes.get('new:').draft.enabled = enabled; }, enabled);
      await ask(wish, say());
      await has(/Filled in/);
      const now = () => t(() => { const { folders, enabled } = window.t.views[0].panes.get('new:').draft; return [folders.length, enabled]; });
      assert.deepEqual(await now(), [0, enabled]);
      await decide('Trips');
      assert.deepEqual(await now(), [1, enabled]);
      await press('undo-draft');
      assert.deepEqual(await now(), [1, enabled]);
      await quiet();
      await press('cancel');
    }
    assert.deepEqual(await t(() => [window.t.state.on, window.t.state.agents.length]), [true, 0]);
  });

  await check('Enter in a field and moving through all of them press nothing', async () => {
    await make();
    await field('folder-names').check();
    await ask('Sort it', suggest(['Trips', 'edit'], ['Notes', 'read']));
    await has(/Filled in/);
    await press('add-folder');
    await field('wish').fill('Once more');
    const before = await folders();
    for (const name of ['wish', 'draft-ai', 'folder-names', 'name', 'job', 'model']) {
      await field(name).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Escape');
    }
    await instructions().focus();
    await page.keyboard.press('Enter');
    await at('h1').click();
    const met = new Set();
    for (let i = 0; i < 60; i++) { await page.keyboard.press('Tab'); met.add(await focused()); }
    for (const name of ['wish', 'ask-draft', 'idea', 'save']) assert.ok(met.has(name), `${name} can be reached`);
    assert.equal(await t(() => window.t.asked.length), 1);
    assert.deepEqual(await folders(), before);
    await quiet();
  });

  await check('Drawing the form again during a request leaves the cursor, the selection and the request alone', async () => {
    await make();
    await ask(wish);
    assert.equal(await focused(), 'wish');
    await page.keyboard.type('Also check dates');
    await page.evaluate(() => { const box = window.box = document.activeElement; box.setSelectionRange(2, 5); window.t.views[0].panes.get('new:').render(); });
    assert.deepEqual(await page.evaluate(() => [document.activeElement === window.box, window.box.isConnected, window.box.selectionStart, window.box.selectionEnd]), [true, true, 2, 5]);
    await answer(say());
    await has(/Filled in the name/);
    assert.deepEqual(await page.evaluate(() => [document.activeElement === window.box, window.box.value, window.box.selectionStart, window.box.selectionEnd]), [true, 'Also check dates', 2, 5], 'and so does the answer');
    assert.equal(await field('name').inputValue(), 'Trip notes');
  });

  await check('An answer while he types in the form waits for his press', async () => {
    await make();
    await ask(wish);
    await field('job').click();
    await answer(say());
    await has(/not in the form yet, because you were working there/);
    assert.equal(await field('name').inputValue(), '');
    assert.equal(await focused(), 'job');
    await page.keyboard.type('My own job');
    await has(/not in the form yet, because the role changed since you asked/);
    await press('keep-mine');
    assert.deepEqual([await field('name').inputValue(), await field('job').inputValue()], ['Trip notes', 'My own job']);
    await has(/You changed the role in the meantime, so that stayed as you wrote it/);
    assert.equal(await focused(), 'wish');
    await press('undo-draft');
    assert.deepEqual([await field('name').inputValue(), await field('job').inputValue()], ['', 'My own job']);
  });

  await check('Only the focus was in the form: one press puts it in', async () => {
    await make();
    await ask(wish);
    await field('name').click();
    await answer(say());
    await press('place-draft');
    assert.equal(await field('name').inputValue(), 'Trip notes');
    await quiet();
  });

  await check('Edited since: the whole draft can be used, and Undo gives back his words', async () => {
    await make();
    await ask(wish);
    await field('job').fill('My own job');
    await field('wish').click();
    await answer(say());
    await has(/because the role changed/);
    await press('use-whole');
    assert.equal(await field('job').inputValue(), 'Turn rough notes into a clear trip note.');
    await press('undo-draft');
    assert.equal(await field('job').inputValue(), 'My own job');
  });

  await check('A newer request drops an answer that waits', async () => {
    await make();
    await ask(wish);
    await field('job').fill('My own job');
    await answer(say());
    await has(/because the role changed/);
    await ask('Something else', say({ name: 'Other' }));
    await has(/This answer was not used/);
    assert.equal(await at('[data-action="use-whole"]').count(), 0);
    assert.equal(await field('name').inputValue(), 'Other');
    assert.doesNotMatch(await t(() => window.t.asked[1].prompt), /said just before/);
  });

  await check('An older draft opened meanwhile: the conversation and the request survive, and the answer waits', async () => {
    await t(() => { window.t.drafts.forms.set('new:', [{ version: 7, fields: { name: 'Old', job: 'Old job', instructions: 'Old lines', model: '', folders: [], enabled: true } }]); });
    await make();
    await ask(wish);
    await press('open-older');
    assert.equal(await field('name').inputValue(), 'Old');
    await has(/is writing/);
    await answer(say());
    await has(/because the name, the role and the instructions changed since you asked/);
    assert.equal(await field('name').inputValue(), 'Old');
    await press('use-whole');
    assert.equal(await field('name').inputValue(), 'Trip notes');
  });

  await check('The part with the instructions stays as he left it when a folder is added', async () => {
    await make();
    await ask('Look in Trips', say());
    await has(/Filled in/);
    await at('.crosscheck-agent-form details[data-more] summary').click();
    await decide('Trips');
    assert.equal(await instructions().isVisible(), false);
  });

  await check('A chosen model survives an answer', async () => {
    await make();
    await at('.crosscheck-agent-form details[data-more] summary').click();
    await field('model').selectOption({ label: 'Another model…' });
    await field('model').fill('my-model');
    await field('wish').click();
    await ask(wish, say());
    await has(/Filled in/);
    await decide('Trips');
    await press('save');
    assert.deepEqual((await saved())[0].slice(2), ['my-model', true]);
  });

  await check('Stop drops the answer, keeps the words, and says so when an AI online may go on', async () => {
    await make();
    await ask(wish);
    await press('stop-draft');
    await has(/You stopped it\. Nothing was filled in/);
    assert.equal(await focused(), 'wish');
    await answer(say());
    assert.equal(await field('name').inputValue(), '');
    assert.equal(await field('wish').inputValue(), wish);
    await t(() => { window.t.ai.cloud = true; });
    await press('ask-draft');
    await page.keyboard.type('The next words');
    await press('stop-draft');
    await has(/may still be working in the cloud/);
    assert.equal(await field('wish').inputValue(), 'The next words');
    await press('use-again');
    assert.equal(await field('wish').inputValue(), `${wish}\nThe next words`);
    assert.equal(await at('.crosscheck-describe-entry').count(), 0);
  });

  await check('Closed midway: it is stopped, and the words are there in the next tab', async () => {
    await make();
    await ask(wish);
    await t(() => window.t.close(0));
    await answer(say());
    await t(() => window.t.open());
    await page.evaluate(() => window.t.views[1].go({ kind: 'new', id: '' }));
    assert.equal(await field('wish').inputValue(), wish);
    assert.equal(await field('name').inputValue(), '');
    assert.equal(await t(() => !!window.t.state.holding), false);
    await quiet();
  });

  await check('Cancel stops it and leaves nothing behind', async () => {
    await make();
    await ask(wish);
    await press('cancel');
    assert.equal(await t(() => !!window.t.state.holding), false);
    await make();
    assert.equal(await field('wish').inputValue(), '');
    assert.equal(await at('.crosscheck-describe-entry').count(), 0);
  });

  await check('Two tabs: one draft at a time, and each keeps its own conversation and form', async () => {
    await t(() => window.t.open());
    await make(0);
    await make(1);
    await ask(wish, undefined, 0);
    await ask('Another agent', undefined, 1);
    await has(/Another draft is being written/, 1);
    assert.equal(await field('wish', 1).inputValue(), 'Another agent');
    await answer(say());
    await has(/Filled in/, 0);
    assert.equal(await field('name', 1).inputValue(), '');
    await ask('Another agent', say({ name: 'Second' }), 1);
    await has(/Filled in/, 1);
    assert.deepEqual([await field('name', 0).inputValue(), await field('name', 1).inputValue()], ['Trip notes', 'Second']);
  });

  await check('Changing and copying an agent look as before', async () => {
    await t(() => { window.t.agents.saveAgent({ name: 'Editor', job: 'Keep plans tidy', instructions: 'Keep it short.', model: '', enabled: true, folders: [{ path: 'Notes', edit: true, create: false }] }); });
    for (const kind of ['edit', 'copy']) {
      await page.evaluate(kind => window.t.views[0].go({ kind, id: 'a1' }), kind);
      assert.equal(await at('.crosscheck-describe').count(), 0);
      assert.equal(await focused(), 'name');
    }
  });

  await check('Not while an agent works, and turning agents off stops it', async () => {
    await make();
    await t(() => { window.t.state.working = true; });
    await ask(wish);
    await has(/A teammate is working/);
    assert.equal(await t(() => window.t.asked.length), 0);
    await t(() => { window.t.state.working = false; });
    await press('ask-draft');
    await t(() => window.t.agents.turnOn(false));
    await answer(say());
    await t(() => window.t.agents.turnOn(true));
    assert.equal(await field('name').inputValue(), '');
  });

  await check('Another AI can be picked, and the one for chats stays', async () => {
    await make();
    assert.equal(await field('draft-ai').inputValue(), 'codex');
    await field('wish').fill(wish);
    await field('draft-ai').selectOption('claude');
    await has(/Claude gets what you wrote here/);
    await has(/The teammate itself runs on the AI chosen in the form/);
    await next(say());
    await press('ask-draft');
    await has(/Filled in/);
    assert.deepEqual(await t(() => [window.t.asked[0].provider, window.t.settings.provider]), ['claude', 'codex']);
  });

  await check('Spoken words go into the box and are never sent by themselves, also after the tab closed', async () => {
    await make();
    await field('wish').fill('Tidy up');
    await at('[data-cc="mic"]').click();
    // Only looks turned off, so that a press can say why.
    await at('[data-action="ask-draft"]').dispatchEvent('click');
    await has(/Finish talking first/);
    await field('wish').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' my ');
    await t(() => window.t.voice.hear('trip notes'));
    // He is typing: the space he just typed and the cursor stay.
    assert.equal(await field('wish').inputValue(), 'Tidy up my  trip notes');
    assert.equal(await page.evaluate(() => document.activeElement.selectionStart), 11);
    assert.equal(await t(() => window.t.asked.length), 0);
    await at('[data-cc="mic"]').click();
    // Stop, then close: a tab closed while it still listens throws the recording away.
    await at('[data-cc="mic"]').click();
    assert.equal(await t(() => window.t.voice.step), 'writing');
    await t(() => window.t.close(0));
    await t(() => window.t.voice.hear('and the dates'));
    await t(() => window.t.open());
    await page.evaluate(() => window.t.views[1].go({ kind: 'new', id: '' }));
    assert.equal(await field('wish').inputValue(), 'Tidy up my  trip notes and the dates');
  });

  await check('Late speech keeps the AI that was asked even after another tab took the draft', async () => {
    await chats('own-00000004');
    await make();
    await ask('Sort it', say());
    await has(/Filled in/);
    await at('[data-cc="mic"]').click();
    // Stop, then close: a tab closed while it still listens throws the recording away.
    await at('[data-cc="mic"]').click();
    assert.equal(await t(() => window.t.voice.step), 'writing');
    await reopenAll(0);
    // The form was opened again, so the words are for that tab, and not for one opened after it.
    await t(() => { window.t.voice.hear('Include lunch'); window.t.models['own-00000004'] = 'auto'; window.t.tell(); window.t.open(); });
    await make(2);
    assert.equal(await field('wish').inputValue(), 'Include lunch');
    assert.equal(await field('wish', 1).inputValue(), '');
    await has(/This conversation was with Router \(added\), but it cannot write drafts/);
    assert.equal(await field('draft-ai').inputValue(), '');
    assert.deepEqual(await askedOf(), ['own-00000004']);
  });

  await check('Every message without an answer comes back in the next tab, oldest first, and only once', async () => {
    const reopen = async i => { await page.evaluate(i => window.t.close(i), i); await t(() => window.t.open()); await page.evaluate(i => window.t.views[i].go({ kind: 'new', id: '' }), i + 1); };
    await make();
    await ask('FIRST');
    await field('wish').fill('SECOND');
    await answer('no');
    await has(/did not answer in the form/);
    await press('ask-draft');
    await field('wish').fill('NEXT');
    await press('stop-draft');
    await has(/You stopped it/);
    await reopen(0);
    assert.equal(await field('wish').inputValue(), 'FIRST\nSECOND\nNEXT');
    // Put back by hand, it is in the box and nowhere else.
    await field('wish').fill('FIRST');
    await press('ask-draft');
    await field('wish').fill('NEXT');
    await answer('no');
    await press('use-again');
    assert.equal(await field('wish').inputValue(), 'FIRST\nNEXT');
    await reopen(1);
    assert.equal(await field('wish').inputValue(), 'FIRST\nNEXT');
  });

  await check('The AI that was asked stays, also when another is used in chats or it is gone', async () => {
    const chats = id => page.evaluate(id => { window.t.settings.provider = id; window.t.tell(); }, id);
    await make();
    await chats('claude');
    await has(/Create with Claude/);
    await chats('codex');
    await ask(wish, say());
    await has(/Filled in/);
    await chats('claude');
    await field('wish').fill('Shorter');
    await has(/Codex gets what you wrote here/);
    assert.equal(await field('draft-ai').inputValue(), 'codex');
    await t(() => { window.t.providers.splice(0, 1); window.t.tell(); });
    await has(/The AI of this conversation is no longer set up\. Choose another one/);
    assert.equal(await field('draft-ai').inputValue(), '');
    await rest();
    await at('[data-action="ask-draft"]').dispatchEvent('click');
    assert.equal(await t(() => window.t.asked.length), 1, 'nothing was sent');
    await field('draft-ai').selectOption('claude');
    await next(say({ name: 'Other' }));
    await press('ask-draft');
    await has(/Changed the name/);
    assert.deepEqual(await t(() => window.t.asked.map(a => a.provider)), ['codex', 'claude']);
    assert.doesNotMatch(await text(), /no longer set up/);
  });

  await check('A newer answer keeps the focus: on the same folder, or in the box, and never from elsewhere', async () => {
    for (const [on, answered, then] of [
      [() => idea('Notes'), suggest(['Trips', 'read'], ['Notes', 'edit']), 'Notes'], [() => idea('Notes'), suggest(['Trips', 'read']), 'wish'],
      [() => at('[data-action="undo-draft"]'), suggest(['Notes', 'read']), 'wish'], [() => at('[data-action="show-draft-text"]'), suggest(['Notes', 'read']), 'show-draft-text'],
      [() => field('draft-ai'), suggest(['Notes', 'read']), 'draft-ai'],
    ]) {
      await make();
      await field('folder-names').check();
      await ask('Sort it', suggest(['Notes', 'read']));
      await has(/Filled in/);
      await ask('Again');
      await field('wish').fill('Next');
      await on().focus();
      await answer(JSON.stringify({ ...JSON.parse(answered), name: 'Second' }));
      await has(/Changed the name/);
      assert.equal(await page.evaluate(() => { const e = document.activeElement; return e.closest('[data-idea]')?.dataset.idea ?? e.dataset.field ?? e.dataset.action; }), then);
      await press('cancel');
    }
  });

  await check('A folder picked while an answer came is in the form and is saved', async () => {
    await make();
    await ask(wish);
    await t(() => { window.t.picker.wait = true; });
    await press('add-folder');
    await field('wish').focus();
    await answer(say());
    await has(/Filled in/);
    await t(() => window.t.picker.choose());
    assert.deepEqual(await folders(), [['Bookings', 'read']]);
    await press('save');
    assert.deepEqual(await saved(), [['Trip notes', [{ path: 'Bookings', edit: false, create: false }], '', true]]);
  });

  for (const width of [900, 300]) {
    const middle = async button => { await button.scrollIntoViewIfNeeded(); const { x, y, width: w, height: h } = await button.boundingBox(); return [x + w / 2, y + h / 2]; };
    /** A real double click at one place, whatever the first click puts there. */
    const twice = async button => { await page.mouse.dblclick(...await middle(button)); };
    const button = action => at(`[data-action="${action}"]`).last();
    const start = async () => { await fresh(width); await make(); await page.clock.pauseAt(Date.now() + 60_000); };
    const asked = () => t(() => window.t.asked.length);
    /** At 300 his part is below the fold, so one press only brings it into view. At 900 it goes at once. */
    const shownThenSent = async press => {
      await press();
      if (width === 900) return assert.equal(await asked(), 1);
      assert.equal(await asked(), 0, 'nothing goes before it has been on screen');
      await has(/has not been on screen/);
      await page.clock.runFor(710);
      await press();
      assert.equal(await asked(), 1);
    };
    /** By mouse and by keyboard. Nothing shows it, and the mouse does not take the focus. */
    const ignores = async (buttons, same) => {
      const was = await same(), focus = await focused();
      for (const b of buttons) { await page.mouse.click(...await middle(b)); assert.equal(await focused(), focus, 'the focus stays'); }
      for (const b of buttons) for (const key of ['Enter', 'Space']) { await b.focus(); await page.keyboard.press(key); }
      assert.deepEqual(await same(), was);
      for (const b of buttons) assert.deepEqual([await b.isEnabled(), await b.getAttribute('aria-disabled') !== 'true'], [true, true], 'it does not look turned off');
    };

    await check(`Double click at ${width}: what is sent changed, and it is not sent before he can read it`, async () => {
      await start();
      await field('wish').fill('Sort it');
      await field('folder-names').check();
      await t(() => { window.t.state.folders = ['Notes', 'Private plans', 'Trips']; });
      await twice(button('ask-draft'));
      await has(/What is sent changed just now/);
      assert.equal(await asked(), 0);
      await ignores([button('ask-draft')], asked);
      await page.clock.runFor(690);
      await button('ask-draft').click();
      assert.equal(await asked(), 0);
      await page.clock.runFor(20);
      await shownThenSent(() => button('ask-draft').click());
    });

    for (const action of ['place-draft', 'keep-mine', 'use-whole']) await check(`Double click at ${width}: ${action} presses nothing that comes in its place`, async () => {
      await start();
      await field('folder-names').check();
      await field('wish').fill(wish);
      await shownThenSent(() => press('ask-draft'));
      await field('wish').fill('The next words');
      if (action === 'place-draft') await field('name').click(); else await field('job').fill('My own job');
      await answer(suggest(['Trips', 'edit'], ['Notes', 'read']));
      await button(action).waitFor();
      await page.clock.runFor(710);
      await twice(button(action));
      const now = async () => [await field('name').inputValue(), await folders(), await asked(), await at('[data-action="undo-draft"]').count()];
      assert.deepEqual(await now(), ['Trip notes', [], 1, 1]);
      await ignores([button('undo-draft'), idea('Trips'), idea('Notes'), button('ask-draft')], now);
      await page.clock.runFor(710);
      await idea('Trips').click();
      await button('undo-draft').click();
      assert.deepEqual(await now(), ['', [['Trips', 'edit']], 1, 0]);
      await quiet();
    });

    await check(`Double click at ${width}: a folder is added and stays, and the next one can be added at once`, async () => {
      await start();
      await field('folder-names').check();
      await field('wish').fill('Sort it');
      await next(suggest(['Trips', 'edit'], ['Notes', 'read']));
      await shownThenSent(() => press('ask-draft'));
      await idea('Trips').waitFor();
      await page.clock.runFor(710);
      await twice(idea('Trips'));
      assert.deepEqual(await folders(), [['Trips', 'edit']]);
      await idea('Notes').click();
      assert.deepEqual(await folders(), [['Trips', 'edit'], ['Notes', 'read']]);
      await ignores([idea('Trips'), idea('Notes')], folders);
      await page.clock.runFor(710);
      await twice(idea('Trips'));
      assert.deepEqual(await folders(), [['Notes', 'read']], 'removed once, and not added again');
    });

    await check(`Double click at ${width}: Undo and Stop send nothing`, async () => {
      await start();
      await ask(wish, say());
      await button('undo-draft').waitFor();
      await field('wish').fill('The next words');
      await page.clock.runFor(710);
      await twice(button('undo-draft'));
      await has(/This was undone/);
      await ignores([button('ask-draft')], asked);
      assert.equal(await asked(), 1);
      await t(() => { window.t.ai.next = undefined; });
      await ask('Again');
      await twice(button('stop-draft'));
      await has(/You stopped it/);
      await ignores([button('ask-draft')], asked);
      assert.equal(await asked(), 2);
    });
  }

  await check('Words come back after the tab closes until an answer is in the form, in order, and only once', async () => {
    let view;
    const start = async () => { await fresh(); view = 0; await make(); };
    const reopen = async () => { await page.evaluate(i => window.t.close(i), view); await t(() => window.t.open()); await page.evaluate(i => window.t.views[i].go({ kind: 'new', id: '' }), ++view); return await field('wish').inputValue(); };
    /** An answer that waits, because he changed the form meanwhile. */
    const waits = async words => { await ask(words); await field('name').fill(`Mine ${words}`); await answer(say()); await has(/because the name changed since you asked/); };
    await start();
    await waits('HELD');
    assert.equal(await reopen(), 'HELD');
    assert.equal(await reopen(), 'HELD', 'once, however often he reopens');

    await start();
    await waits('HELD');
    await ask('SECOND');
    await field('wish').fill('NEXT');
    await answer('no');
    await has(/did not answer in the form/);
    assert.equal(await reopen(), 'HELD\nSECOND\nNEXT');

    // The same with an empty box, where the failed words go back at once.
    await start();
    await waits('HELD');
    await ask('SECOND', 'no');
    await has(/did not answer in the form/);
    assert.equal(await field('wish').inputValue(), 'SECOND');
    assert.equal(await reopen(), 'HELD\nSECOND');

    await start();
    await waits('HELD');
    await ask('SECOND', say({ name: 'Other' }));
    await has(/Changed the name/);
    assert.equal(await reopen(), 'HELD', 'also when a later answer went in');

    await start();
    await ask('FAILED');
    await field('wish').fill('GOOD');
    await answer('no');
    await has(/did not answer in the form/);
    await press('ask-draft');
    await answer(say());
    await has(/Filled in/);
    assert.equal(await reopen(), 'FAILED', 'words of a failed message still wait');

    await start();
    await waits('HELD');
    await press('keep-mine');
    assert.equal(await reopen(), '');
  });

  await check('Words still being written down go to the form that recorded them, not to the one closed after it', async () => {
    await fresh();
    await t(() => window.t.open());
    for (const [view, provider, words] of [[0, 'codex', 'Alpha draft'], [1, 'claude', 'Beta draft']]) {
      await page.evaluate(view => window.t.views[view].go({ kind: 'new', id: '' }), view);
      await field('draft-ai', view).selectOption(provider);
      await field('wish', view).fill(words);
    }
    const mic = page.locator('.workspace-leaf').first().locator('.crosscheck-describe [data-cc=mic]:visible');
    await mic.click();
    await page.waitForTimeout(700);
    await mic.click();
    for (const view of [0, 1]) await page.evaluate(view => window.t.close(view), view);
    await t(() => window.t.voice.hear('Alpha dictation'));
    const reopened = [];
    // The closed leaves are gone from the page, so the new ones are the first and second again.
    for (const view of [2, 3]) {
      await t(() => window.t.open());
      await page.evaluate(view => window.t.views[view].go({ kind: 'new', id: '' }), view);
      reopened.push([await field('draft-ai', view - 2).inputValue(), await field('wish', view - 2).inputValue()]);
    }
    assert.deepEqual(reopened.sort(), [['claude', 'Beta draft'], ['codex', 'Alpha draft Alpha dictation']]);
    assert.equal(await t(() => window.t.asked.length), 0);
  });

  await check('Words of a closed tab go to the AI that was asked, or to none', async () => {
    const reopen = async i => { await page.evaluate(i => window.t.close(i), i); await t(() => window.t.open()); await page.evaluate(i => window.t.views[i].go({ kind: 'new', id: '' }), i + 1); };
    await make();
    await ask('First', 'no');
    await has(/did not answer in the form/);
    await page.evaluate(() => { window.t.settings.provider = 'claude'; window.t.tell(); });
    await reopen(0);
    assert.deepEqual([await field('wish').inputValue(), await field('draft-ai').inputValue()], ['First', 'codex']);
    await has(/Codex gets what you wrote here/);
    await t(() => { window.t.providers.splice(0, 1); });
    await reopen(1);
    await has(/no longer set up\. Choose another one/);
    assert.equal(await field('draft-ai').inputValue(), '');
    await rest();
    await at('[data-action="ask-draft"]').dispatchEvent('click');
    assert.equal(await t(() => window.t.asked.length), 1);
  });

  // The first press can move anything under the pointer. Whatever that is, both presses together do what one does.
  for (const action of ['undo-draft', 'stop-draft', 'ask-draft', 'place-draft', 'keep-mine', 'use-whole']) await check(`Double click anywhere: ${action} does the same as one click`, async () => {
    for (const width of [300, 340, 460, 560, 640, 900]) for (const height of [600, 800]) {
      const after = [];
      for (const clickCount of [1, 2]) {
        await fresh(width, 'light', height);
        await make();
        await page.clock.pauseAt(Date.now() + 60_000);
        const answers = say({ note: '' });
        if (action === 'ask-draft') await field('wish').fill('Sort it');
        else if (action === 'undo-draft') { await sent('Sort it in Trips, Bookings and Notes', answers); await has(/Filled in/); }
        else {
          await sent('Sort it');
          await field('wish').fill('More words');
          if (action === 'place-draft') await field('name').click(); else if (action !== 'stop-draft') await field('job').fill('My own job');
          if (action !== 'stop-draft') await answer(answers);
        }
        await page.clock.runFor(710);
        // The press that is compared here is the one that sends.
        if (action === 'ask-draft') { await readThrough(); await next('no'); }
        const button = at(`[data-action="${action}"]`).last();
        await button.scrollIntoViewIfNeeded();
        const { x, y, width: w, height: h } = await button.boundingBox();
        await page.mouse.click(x + w / 2, y + h / 2, { clickCount });
        await has({ 'undo-draft': /This was undone/, 'stop-draft': /You stopped it/, 'ask-draft': /did not answer in the form/ }[action] ?? /(Filled in|Changed) .*Check the form/);
        after.push(await page.evaluate(() => {
          const pane = document.querySelector('.crosscheck-pane:has(.crosscheck-describe)');
          return {
            fields: [...pane.querySelectorAll('input, select, textarea')].map(e => [e.dataset.field, e.type === 'checkbox' ? e.checked : e.value]), open: [...pane.querySelectorAll('details')].map(e => e.open),
            exact: pane.querySelector('[data-action="show-draft-text"]').getAttribute('aria-expanded'), entries: pane.querySelectorAll('.crosscheck-describe-entry').length,
            focus: document.activeElement.dataset.field ?? document.activeElement.dataset.action ?? document.activeElement.tagName,
            asked: window.t.asked.length, calls: window.t.calls, saved: window.t.state.agents,
          };
        }));
      }
      assert.deepEqual(after[1], after[0], `${width}x${height}`);
      assert.equal(after[1].fields.find(([name]) => name === 'folder-names')[1], false);
    }
  });

  // Cancel leads to the list, where Undo of a finished run changes notes at once. Save leads to the agent's own page.
  for (const [action, under, after] of [['cancel', 'undo-run', 'undo'], ['save', 'agent-tools', '']]) await check(`Double click that leaves the form: ${action} presses nothing on the next page`, async () => {
    for (const [how, width] of [[2, 300], [2, 900], [3, 900], ['keyboard', 900]]) {
      await fresh(width);
      await t(() => {
        const { state, tell } = window.t, step = { path: 'Trips/June.md', before: 'a', after: 'b', state: 'done' };
        state.runs = [{ id: 'r1', agent: 'Tidy', task: 'Tidy', model: '', startedAt: Date.now(), state: 'done', message: '', activity: '', stopping: false, written: [], version: '1', noApproval: '',
          changes: [{ kind: 'replace', state: 'applied', reasons: [], message: '', steps: [step], allowProperties: [], canUndo: true, trashes: [] }] }];
        tell();
      });
      await make();
      if (action === 'save') {
        await ask('Sort it in Trips', say({}));
        await has(/Check the form/);
        await decide('Trips');
        await rest();
      }
      const button = at(`[data-action="${action}"]`);
      await button.scrollIntoViewIfNeeded();
      const { x, y, width: w, height: h } = await button.boundingBox(), middle = [x + w / 2, y + h / 2];
      // What must not be pressed lies exactly where the button was.
      await page.addStyleTag({ content: `.crosscheck-pane:not(:has(.crosscheck-agent-form)) [data-action="${under}"] { position: fixed; left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px; z-index: 9; }` });
      const calls = () => t(() => window.t.calls), was = await calls(), saved = action === 'save' ? ['saveAgent'] : [];
      if (how === 'keyboard') { await button.focus(); await page.keyboard.press('Enter'); } else await page.mouse.click(...middle, { clickCount: how });
      const on = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.dataset.action, middle);
      assert.equal(await on(), under, 'the next page is there, with this button under the pointer');
      assert.deepEqual(await calls(), [...was, ...saved], 'only the first press counted');
      if (!after) assert.equal(await at('[data-action="agent-tools"]').getAttribute('aria-expanded'), 'false');
      // The next press works at once, with a key and with the mouse. A newly drawn Undo of a run is held for a moment first, as everywhere on the agents page.
      if (after) await rest();
      if (how === 3) { await page.locator(`[data-action="${under}"]:visible`).focus(); await page.keyboard.press('Enter'); } else await page.mouse.click(...middle);
      if (after) assert.deepEqual(await calls(), [...was, after]); else assert.equal(await at('[data-action="agent-tools"]').getAttribute('aria-expanded'), 'true');
    }
  });

  for (const action of ['cancel', 'save']) await check(`After a double click on ${action}, both presses of the next double click arrive`, async () => {
    for (const before of [0, 1]) {
      await fresh(900);
      await make();
      if (action === 'save') {
        await ask('Sort it in Trips', say({}));
        await has(/Check the form/);
        await decide('Trips');
        await rest();
      }
      await at(`[data-action="${action}"]`).dblclick();
      await at('.crosscheck-agent-form').waitFor({ state: 'detached' });
      // What the guard takes away never comes back up to the document.
      await page.evaluate(() => { window.came = []; for (const type of ['mousedown', 'click']) document.addEventListener(type, e => window.came.push(`${type} ${e.detail}`)); });
      const { x, y } = await page.locator('.crosscheck-pane:visible').first().boundingBox(), spot = [x + 3, y + 3], one = ['mousedown 1', 'click 1'];
      if (before) await page.mouse.click(...spot);
      await page.mouse.dblclick(...spot);
      assert.deepEqual(await page.evaluate(() => window.came), [...before ? one : [], ...one, 'mousedown 2', 'click 2']);
    }
  });

  await check('A double click still marks a word, and still works on one control', async () => {
    await make();
    await field('wish').fill('Sortable');
    const { x, y } = await field('wish').boundingBox();
    await page.mouse.dblclick(x + 30, y + 18);
    assert.equal(await field('wish').evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd)), 'Sortable');
    // On its words and then on the box itself: that is one control.
    await at('.crosscheck-describe .crosscheck-tick').dblclick();
    assert.equal(await field('folder-names').isChecked(), false, 'on and off again');
    await at('.crosscheck-describe .crosscheck-tick').click();
    assert.equal(await field('folder-names').isChecked(), true);
  });

  await check('Keyboard and names for a screen reader', async () => {
    await make();
    await at('[data-action="example"]').first().focus();
    await page.keyboard.press('Enter');
    assert.equal(await focused(), 'wish');
    assert.match(await field('wish').inputValue(), /kayak trip/);
    for (const name of ['What should this teammate do?', 'AI that writes the draft', 'Let the AI see folder names']) assert.equal(await page.getByLabel(name).count(), 1, name);
    await next(say());
    await at('[data-action="ask-draft"]').focus();
    await page.keyboard.press('Enter');
    await has(/Filled in/);
    assert.match(await page.locator('.crosscheck-live').innerText(), /The draft is in the form/);
    assert.equal(await page.getByRole('button', { name: 'Undo what this answer changed' }).count(), 1);
  });

  // Pictures, and nothing wider than the pane.
  if (!only) for (const width of [900, 450, 300]) for (const look of ['light', 'dark']) {
    await fresh(width, look, 1000);
    const fits = async name => {
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.crosscheck-desk, .crosscheck-desk *')].filter(e => e.checkVisibility() && e.clientWidth && e.scrollWidth > e.clientWidth + 1 && !e.closest('.crosscheck-unseen, textarea, input, select')).map(e => `${e.className} ${e.scrollWidth} ${e.clientWidth}`)), [], `${name} at ${width}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (shots) { await page.mouse.move(1, 1); const { height } = await page.locator('.crosscheck-sheet').boundingBox(); await page.setViewportSize({ width, height: Math.max(700, Math.ceil(height)) }); await shot(`${name}-${width}-${look}`); await page.setViewportSize({ width, height: 1000 }); }
    };
    await make();
    await fits('1-start');
    await field('wish').fill(wish);
    await fits('2-what-is-sent');
    await press('show-draft-text');
    await field('folder-names').check();
    await sent(wish);
    await fits('3-writing');
    await answer(suggest(['Trips', 'create'], ['Bookings/Archive', 'read'], ['Elsewhere', 'read']));
    await has(/Filled in/);
    await decide('Trips');
    await fits('4-draft');
    await sent('Make it shorter');
    await field('job').fill('Tidy trip notes, never prices.');
    await answer(suggest(['Notes', 'read']));
    await has(/changed since you asked/);
    await fits('5-changed-meanwhile');
    await press('keep-mine');
    await sent('Even shorter', 'nonsense');
    await has(/did not answer in the form/);
    await fits('6-broken');
    await press('cancel');
    await make();
    await field('folder-names').check();
    await field('wish').fill(wish);
    await chats('perplexity');
    await fits('8-chat-ai-cannot-draft');
    await field('draft-ai').selectOption('claude');
    await fits('9-another-ai-chosen');
    await chats('codex');
    await press('cancel');
    await make();
    await field('folder-names').check();
    await sent('Sort it', JSON.stringify({ ...JSON.parse(suggest()), name: 'Trip helper', job: 'Sort new bookings.', instructions: '- Read Bookings/Archive first.\n- Never change a price.' }));
    await has(/Filled in/);
    await field('wish').fill('Make it shorter');
    await field('draft-ai').selectOption('claude');
    await press('ask-draft');
    await has(/Press again to send them/);
    await fits('10-names-marked');
    await press('cancel');
    await t(() => { window.t.gone = window.t.providers.splice(0, 2); window.t.models['own-00000002'] = window.t.models['own-00000004'] = 'auto'; window.t.tell(); });
    await make();
    await fits('11-no-ai-can-draft');
    done++;
  }
  assert.deepEqual([failed, errors], [[], []]);
  console.log(`${done} checks passed`);
} catch (error) { console.error(errors); await shot('failed').catch(() => {}); throw error; } finally { await browser.close(); }
