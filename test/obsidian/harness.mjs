// Starts a real Obsidian on a throwaway copy of the demo vault with the built plugin enabled.
// Linux only. Needs xvfb. OBSIDIAN_VERSION picks another version. Set OBSIDIAN_APP to an unpacked
// app's executable to skip the download.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createServer } from 'node:net';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

// The app updates itself separately from its installer, and not every version has an installer.
const INSTALLER = '1.12.7', VERSION = process.env.OBSIDIAN_VERSION ?? '1.16.2';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
export const fakeCli = path.join(root, 'test/fixtures/fake-cli.mjs');
export const wait = ms => new Promise(r => setTimeout(r, ms));
/** Run and Send work only after every private line was on screen. Each press moves on, and none sends. */
export async function readThrough(button) {
  for (let i = 0; i < 80 && /Check the text/.test(await button.innerText()); i++) {
    await button.click();
    await wait(850);
  }
}

/** The Obsidian the window tests run, fetched the first time. */
export function app() {
  if (process.env.OBSIDIAN_APP) return process.env.OBSIDIAN_APP;
  const cache = path.join(root, '.cache', `obsidian-${VERSION}`), file = path.join(cache, 'squashfs-root/obsidian');
  if (existsSync(file)) return file;
  rmSync(cache, { recursive: true, force: true });
  const making = `${cache}-${process.pid}`, image = path.join(making, 'Obsidian.AppImage'), code = path.join(making, 'app.gz');
  mkdirSync(making, { recursive: true });
  const get = (to, name) => execFileSync('curl', ['-fsSL', '-o', to, `https://github.com/obsidianmd/obsidian-releases/releases/download/${name}`]);
  get(image, `v${INSTALLER}/Obsidian-${INSTALLER}.AppImage`);
  get(code, `v${VERSION}/obsidian-${VERSION}.asar.gz`);
  chmodSync(image, 0o755);
  execFileSync(image, ['--appimage-extract'], { cwd: making, stdio: 'ignore' });
  writeFileSync(path.join(making, 'squashfs-root/resources/obsidian.asar'), gunzipSync(readFileSync(code)));
  rmSync(image); rmSync(code);
  renameSync(making, cache);
  return file;
}

const PLUGINS = {
  dataview: ['blacksmithgu/obsidian-dataview/releases/download/0.5.68', '794e9eaede73920bb8d54b0eda4f5de2182d698cc638774500f24f14bcd4da0b'],
  'templater-obsidian': ['SilentVoid13/Templater/releases/download/2.16.4', '72faa43509a4a371c322125c827f1a22c9051c06a80b5155df77424d7eed3616'],
};
/** The folder of another plugin's own release, downloaded for testing and never shipped. It must be exactly the one we tested. */
export function released(id) {
  const [from, sum] = PLUGINS[id], folder = path.join(root, '.cache/plugins', id);
  mkdirSync(folder, { recursive: true });
  for (const name of ['manifest.json', 'main.js']) {
    const file = path.join(folder, name);
    if (!existsSync(file)) execFileSync('curl', ['-fsSL', '--retry', '3', '-o', file, `https://github.com/${from}/${name}`]);
  }
  if (createHash('sha256').update(readFileSync(path.join(folder, 'main.js'))).digest('hex') === sum) return folder;
  rmSync(folder, { recursive: true });
  throw new Error(`The release of ${id} is not the one we tested.`);
}

// A test that throws or is told to stop must not leave its own Obsidian running.
const started = new Set();
process.on('exit', () => { for (const pid of started) try { process.kill(-pid, 'SIGKILL'); } catch {} });
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) process.on(signal, () => process.exit(code));

const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

/** A call reported as garbage collected is asked for again, without running it twice. Whether a finished call can be reported so
 * is not proven; one that never ends fails by name after 90 seconds. */
function keepCalls(page) {
  const evaluate = page.evaluate.bind(page), finished = [];
  let calls = 0;
  page.evaluate = async (work, arg) => {
    const ask = [++calls, String(work), typeof work === 'function', finished.splice(0), arg];
    for (let tries = 0; ; tries++) try {
      const { value, error } = await evaluate(([id, source, isFunction, finished, arg]) => {
        const kept = window.testCalls ??= new Map();
        for (const id of finished) kept.delete(id);
        if (!kept.has(id)) kept.set(id, Promise.race([
          (async () => { const work = (0, eval)(`(${source})`); return { value: await (isFunction ? work(arg) : work) }; })(),
          new Promise(done => { setTimeout(() => done({ error: `This never finished: ${source.slice(0, 200)}` }), 90000); }),
        ]).catch(error => ({ error: String(error?.stack ?? error) })));
        return kept.get(id);
      }, ask);
      finished.push(ask[0]);
      if (error !== undefined) throw new Error(`In the page: ${error}`);
      return value;
    } catch (error) { if (tries === 5 || !/promise was garbage collected/.test(String(error))) throw error; }
  };
}

/** The names the plugin looks for. No window test may reach a real one: it would be started to read its status. */
const TOOLS = ['codex', 'claude', 'perplexity', 'pplx', 'meta', 'muse', 'agy', 'antigravity', 'llm'];

/**
 * Obsidian gets a home of its own, no login shell, and a PATH on which a do-nothing stand-in comes before any real
 * tool. The plugin takes the first one on the PATH, so this holds wherever the real ones are installed.
 * Folders a test adds to the PATH still come first, for its own stand-ins.
 */
function sealed(env, box) {
  const home = path.join(box, 'home'), decoys = path.join(box, 'decoys');
  mkdirSync(home, { recursive: true });
  mkdirSync(decoys, { recursive: true });
  for (const name of TOOLS) writeFileSync(path.join(decoys, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const outer = process.env.PATH ?? '', usual = outer.split(path.delimiter), own = env.PATH ?? '';
  // A folder the test put in front of the usual PATH comes first, also if the usual PATH has it too.
  const added = outer && own.endsWith(`${path.delimiter}${outer}`) ? own.slice(0, -outer.length - 1).split(path.delimiter)
    : own.split(path.delimiter).filter(folder => folder && !usual.includes(folder));
  const PATH = [...added, decoys, ...usual].filter(Boolean).join(path.delimiter);
  return { ...process.env, HOME: home, SHELL: '', ...env, PATH };
}

/** The plugin is built from `entry` into the throwaway vault, so parallel runs do not share main.js.
 * `env` is added to Obsidian's own environment. `vault` reopens an earlier copy, for restart tests.
 * `args` are more switches for the app, such as a made-up microphone.
 * `review` turns on "Let me review the text before each send", which most tests of sending are written for. */
export async function open({ env = {}, dark = true, vault, entry = 'src/main.ts', size = '1440x900', args = [], review = true } = {}) {
  const port = await freePort();
  const box = vault ? path.dirname(vault) : mkdtempSync(path.join(tmpdir(), 'obsidian-test-'));
  const folder = vault ?? path.join(box, 'Demo');
  if (!vault) cpSync(path.join(root, 'test/obsidian/vault'), folder, { recursive: true });
  const dir = path.join(folder, '.obsidian/plugins', manifest.id);
  mkdirSync(dir, { recursive: true });
  await build({ entryPoints: [path.join(root, entry)], outfile: path.join(dir, 'main.js'), bundle: true, platform: 'node', format: 'cjs', target: 'es2022', external: ['obsidian', 'electron'], logLevel: 'error' });
  for (const name of ['manifest.json', 'styles.css']) copyFileSync(path.join(root, name), path.join(dir, name));
  writeFileSync(path.join(folder, '.obsidian/community-plugins.json'), JSON.stringify([manifest.id]));
  writeFileSync(path.join(folder, '.obsidian/appearance.json'), JSON.stringify({ theme: dark ? 'obsidian' : 'moonstone' }));
  const config = path.join(box, 'config');
  mkdirSync(path.join(config, 'obsidian'), { recursive: true });
  writeFileSync(path.join(config, 'obsidian/obsidian.json'), JSON.stringify({ updateDisabled: true, vaults: { demo: { path: folder, ts: 1, open: true } } }));

  const child = spawn('xvfb-run', ['-a', '-s', `-screen 0 ${size}x24`, app(), '--no-sandbox', '--disable-gpu',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', `--remote-debugging-port=${port}`, ...args],
    { detached: true, stdio: 'ignore', env: sealed({ XDG_CONFIG_HOME: config, ...env }, box) });
  if (child.pid) started.add(child.pid);
  const url = `http://127.0.0.1:${port}`;
  let browser;
  for (let i = 0; i < 60 && !browser; i++) { await wait(500); browser = await chromium.connectOverCDP(url).catch(() => undefined); }
  if (!browser) throw new Error('Obsidian did not start');
  let page;
  for (let i = 0; i < 40 && !page; i++) { page = browser.contexts()[0]?.pages().find(p => p.url().startsWith('app://')); if (!page) await wait(250); }
  const errors = [];
  const listen = page => {
    keepCalls(page);
    // An Electron fault, fixed in Electron 42: closing any window can break off work that is waiting in the main one.
    // It happens with an empty plugin too. https://github.com/electron/electron/pull/52964
    page.on('pageerror', error => { if (String(error) !== 'illegal access') errors.push(String(error)); });
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  };
  listen(page);
  page.context().on('page', listen);
  await page.waitForFunction(() => window.app?.workspace?.layoutReady, null, { timeout: 30000 });
  const trust = page.getByRole('button', { name: /trust author/i });
  if (await trust.isVisible({ timeout: 3000 }).catch(() => false)) await trust.click();
  await page.waitForFunction(id => window.app.plugins.plugins[id], manifest.id, { timeout: 15000 });
  await wait(300);
  // Closing a window can drop what the main one is waiting for (electron/electron#52964), even the answer to the call that closes it.
  // So that call ends first, and nothing is asked until the window is gone.
  const closeSettings = async () => {
    await page.evaluate(() => { setTimeout(() => window.app.setting.close(), 50); });
    await wait(1000);
    for (let i = 0; i < 50 && page.context().pages().length > 1; i++) await wait(100);
  };
  // Trusting the vault opens the settings, in a window of their own from 1.16 on.
  await closeSettings();
  if (review) await page.evaluate(async id => { await window.app.plugins.plugins[id].store?.setSettings?.({ review: true }); }, manifest.id);
  const [w, h] = size.split('x').map(Number);
  await page.evaluate(([w, h]) => { window.resizeTo(w, h); window.moveTo(0, 0); }, [w, h]);

  // What the running app says, not what was asked for.
  const version = /Obsidian v?([\d.]+)/.exec(await page.title())?.[1];
  if (!process.env.OBSIDIAN_APP && version !== VERSION) throw new Error(`Obsidian ${version} started instead of ${VERSION}`);

  return {
    page, errors, version, vault: folder,
    /** An agent gets no note until the note settings allow its AI. The finder needs a moment to have read the notes. */
    allowNotes: async (choice = { scope: 'whole', excluded: [] }) => {
      await page.evaluate(([id, choice]) => {
        const { notes } = window.app.plugins.plugins[id].store;
        if (!notes.choose(choice).ok || !notes.allow('codex', true).ok) throw new Error('Note choices were not saved');
      }, [manifest.id, choice]);
      await wait(1700);
    },
    read: name => readFileSync(path.join(folder, name), 'utf8'),
    shot: async (name, from = page) => { mkdirSync(path.join(root, 'artifacts'), { recursive: true }); await from.screenshot({ path: path.join(root, 'artifacts', `${name}.png`) }); },
    /** Newer versions open settings in a window of their own. Returns the page that shows them. */
    openSettings: async () => {
      await page.evaluate(id => { window.app.setting.open(); window.app.setting.openTabById(id); }, manifest.id);
      for (let i = 0; i < 75; i++, await wait(200))
        for (const p of browser.contexts().flatMap(c => c.pages()))
          if (await p.locator('.crosscheck-provider').count().catch(() => 0)) {
            // Exclusions are folded away until asked for. These tests work inside them.
            await p.evaluate(() => document.querySelectorAll('details.crosscheck-optional').forEach(el => { el.open = true; }));
            return p;
          }
      throw new Error('Settings did not open');
    },
    closeSettings,
    /** `kill` imitates a crash: no cleanup code runs in the app. */
    close: async ({ kill = false, keep = false } = {}) => {
      if (!kill) await page.evaluate(() => window.close()).catch(() => {});
      if (!kill) await wait(1000);
      await browser.close().catch(() => {});
      // Only the app's own group. Runs lead their own groups, so a crash test can see what survives.
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      started.delete(child.pid);
      await wait(500);
      if (!keep) rmSync(box, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
