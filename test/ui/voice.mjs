// Talking to a chat and hearing the answer. A real Obsidian that hears a made-up microphone, with stand-ins for yap,
// the store and the voice that reads aloud. Nothing here says that yap or the voices of macOS work.
// Run with: node test/ui/voice.mjs [light]   (Linux and xvfb, see test/obsidian/harness.mjs)
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { open, wait } from '../obsidian/harness.mjs';

const look = process.argv.includes('light') ? 'light' : 'dark', PATH = 'Crosscheck/New chat.md';
const app = { entry: 'test/ui/main.ts', dark: look === 'dark', args: ['--use-fake-device-for-media-stream'] };
let o, page;

const plugin = (fn, arg) => page.evaluate(([src, arg]) => (0, eval)(`(${src})`)(window.app.plugins.plugins.crosscheck, arg), [String(fn), arg]);
const engine = change => plugin((p, change) => { Object.assign(p.engine, change); }, change);
const settings = change => plugin((p, change) => p.fake.setSettings(change), change);
const heard = () => plugin(p => p.engine.files);
const sent = () => plugin(p => p.fake.calls.filter(c => c[0] === 'send').map(c => c[1].question));
const accepted = () => plugin(p => p.fake.calls.filter(c => ['settle', 'answerChallenge'].includes(c[0])).length);
const read = () => page.evaluate(() => window.spoken);
const microphones = () => page.evaluate(() => window.streams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length);
const cc = name => page.locator(`.crosscheck-assistant [data-cc="${name}"]:visible`).first();
const question = () => cc('question').inputValue();
const line = words => page.locator('.crosscheck-assistant .crosscheck-voice:visible', { hasText: words }).waitFor();
const quiet = () => page.locator('.crosscheck-assistant .crosscheck-voice:visible').waitFor({ state: 'detached' });
const mine = () => readdirSync(tmpdir()).filter(name => name.startsWith('crosscheck-voice-') && !before.includes(name));
const before = readdirSync(tmpdir());
const panel = () => page.evaluate(() => { window.app.commands.executeCommandById('crosscheck:open-assistant'); });

/** This computer has no voice, so a stand-in writes down what it would say. */
async function start(options = {}) {
  o = await open({ ...app, ...options });
  ({ page } = o);
  page.setDefaultTimeout(4000);
  await page.evaluate(() => {
    window.spoken = []; window.streams = []; window.voices = [{ name: 'Cloud', lang: 'en-US', localService: false, default: true }, { name: 'Local', lang: 'en-US', localService: true, default: false }];
    window.SpeechSynthesisUtterance = class extends EventTarget { constructor(text) { super(); this.text = text; } };
    let waiting = [];
    Object.defineProperties(window.speechSynthesis, {
      getVoices: { value: () => window.voices },
      speak: { value: part => { window.spoken.push(`${part.voice.name}: ${part.text}`); waiting.push(part); } },
      cancel: { value: () => { waiting = []; } },
    });
    window.endSpeech = () => { for (const part of waiting.splice(0)) part.dispatchEvent(new Event('end')); };
    const { mediaDevices } = navigator, real = mediaDevices.getUserMedia.bind(mediaDevices);
    window.real = window.microphone = real;
    mediaDevices.getUserMedia = async what => { const stream = await window.microphone(what); window.streams.push(stream); return stream; };
  });
  await panel();
  await cc('question').waitFor();
}
const talk = async (ms = 900) => { await cc('mic').click(); await line('Listening'); await wait(ms); };
const finish = (change = {}) => plugin((p, [path, change]) => p.fake.finish(path, change), [PATH, change]);

const failed = [];
let number = 0;
async function test(name, run) {
  try {
    await plugin(async (p, path) => {
      p.fake.calls = []; p.engine.files = [];
      Object.assign(p.engine, { missing: false, text: 'What should the shop do when it rains?', wait: 300, fail: '' });
      await p.fake.setSettings({ mute: false, sendSpoken: false });
      await p.fake.add(path, { title: 'New chat', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] });
    }, PATH);
    await page.evaluate(() => { window.spoken.length = 0; window.microphone = window.real; });
    await cc('question').fill('');
    await run();
    await wait(100);
    assert.equal(await microphones(), 0, 'the microphone was left on');
    assert.deepEqual(mine(), [], 'a recording was left on disk');
    console.log('ok  ', name);
  } catch (error) {
    failed.push(name);
    console.log('FAIL', name, '\n     ', String(error.message).split('\n').filter(Boolean).slice(0, 4).join(' '));
    await o.shot(`voice-fail-${++number}`);
    await plugin((p, path) => { if (p.fake.pages.get(path).view.run) p.fake.finish(path, {}); }, PATH);
    if (await cc('cancel-voice').or(cc('close-voice')).first().isVisible()) await cc('cancel-voice').or(cc('close-voice')).first().click();
  }
}

try {
  await start();
  await o.shot(`voice-panel-${look}`);

  await test('nothing listens before the press', async () => {
    assert.equal(await page.evaluate(() => window.streams.length), 0);
    assert.equal(await cc('mic').getAttribute('aria-label'), 'Talk');
  });

  await test('what was said lands in the question, and is not sent', async () => {
    await cc('question').fill('About rain.');
    await talk();
    assert.equal(await microphones(), 1);
    assert.equal(await cc('mic').getAttribute('aria-label'), 'Stop, and write down what I said');
    await o.shot(`voice-listening-${look}`);
    await engine({ wait: 900 });
    await cc('mic').click();
    await line('Writing down what you said');
    assert.equal(await microphones(), 0, 'the microphone stays on while it is written down');
    await o.shot(`voice-writing-${look}`);
    await quiet();
    assert.equal(await question(), 'About rain. What should the shop do when it rains?');
    const [file] = await heard();
    assert.ok(file.there && file.head.startsWith('RIFF') && file.size > 20000, JSON.stringify(file));
    assert.equal(existsSync(file.path), false);
    await wait(400);
    assert.deepEqual(await sent(), []);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.cc), 'question');
    await o.shot(`voice-words-${look}`);
  });

  await test('words typed while it is written down are kept', async () => {
    await engine({ wait: 900 });
    await talk();
    await cc('mic').click();
    await line('Writing down');
    await cc('question').fill('Typed meanwhile.');
    await quiet();
    assert.equal(await question(), 'Typed meanwhile. What should the shop do when it rains?');
  });

  await test('half a question is not sent while the rest is being said', async () => {
    await cc('question').fill('About rain.');
    await talk();
    for (const step of ['listening', 'writing']) {
      if (step === 'writing') { await engine({ wait: 900 }); await cc('mic').click(); await line('Writing down'); }
      assert.equal(await cc('send').getAttribute('aria-disabled'), 'true', step);
      await cc('send').click({ force: true });
      await cc('question').press('Enter');
    }
    await quiet();
    assert.deepEqual(await sent(), []);
    assert.equal(await cc('send').getAttribute('aria-disabled'), 'false');
    assert.equal(await question(), 'About rain. What should the shop do when it rains?');
  });

  await test('it is sent at once only when that is turned on', async () => {
    await cc('voice-options').click();
    await page.locator('.menu-item', { hasText: 'Send as soon as I stop talking' }).click();
    await talk();
    await cc('mic').click();
    await cc('stop').waitFor();
    assert.deepEqual(await sent(), ['What should the shop do when it rains?']);
    await finish({ reply: 'Refund the trip.' });
  });

  await test('a spoken question gets a spoken answer once, by a voice of this computer, and nothing is accepted', async () => {
    await talk();
    await cc('mic').click();
    await quiet();
    await cc('send').click();
    await cc('stop').waitFor();
    await plugin((p, path) => p.fake.finish(path, { reply: '## Rain\n\n**Refund** the trip.', proposals: [p.fake.proposal(31, 'decide', 'Refund every rained out trip')] }), PATH);
    await line('Reading the answer aloud');
    assert.deepEqual(await read(), ['Local: Rain', 'Local: Refund the trip.', 'Local: Codex proposes 1 change. You decide on the screen.']);
    await o.shot(`voice-reading-${look}`);
    await page.evaluate(() => window.endSpeech());
    await quiet();
    assert.equal((await read()).length, 3);
    assert.equal(await accepted(), 0);
  });

  await test('Stop ends the reading, and an answer can be read again', async () => {
    await talk(); await cc('mic').click(); await quiet();
    await cc('send').click(); await cc('stop').waitFor();
    await finish({ reply: 'Refund the trip.' });
    await cc('stop-reading').click();
    await quiet();
    await cc('read').click();
    await line('Reading the answer aloud');
    assert.equal((await read()).length, 2);
    // Or the microphone would hear it.
    await cc('mic').click();
    await line('Listening');
    await cc('cancel-voice').click();
    await quiet();
  });

  await test('a typed question, or one while muted, is not read aloud', async () => {
    await cc('question').fill('Where do they go?');
    await cc('send').click(); await cc('stop').waitFor();
    await finish({ reply: 'In the barn.' });
    await wait(500);
    await cc('voice-options').click();
    await page.locator('.menu-item', { hasText: 'Read answers aloud when I talk' }).click();
    await talk(); await cc('mic').click(); await quiet();
    await cc('send').click(); await cc('stop').waitFor();
    await finish({ reply: 'In the barn.' });
    await wait(500);
    assert.deepEqual(await read(), []);
  });

  await test('without a voice of its own, the computer stays quiet and says why', async () => {
    const all = await page.evaluate(() => { const all = window.voices; window.voices = all.filter(v => !v.localService); return all; });
    await talk(); await cc('mic').click(); await quiet();
    await cc('send').click(); await cc('stop').waitFor();
    await finish({ reply: 'In the barn.' });
    await page.locator('.crosscheck-assistant .crosscheck-error:visible', { hasText: 'has no voice' }).waitFor();
    assert.deepEqual(await read(), []);
    await page.evaluate(all => { window.voices = all; }, all);
  });

  await test('Cancel throws the words away, while listening and while writing', async () => {
    await cc('question').fill('Mine.');
    await talk();
    await cc('cancel-voice').click();
    await quiet();
    await engine({ wait: 3000 });
    await talk();
    await cc('mic').click();
    for (let i = 0; i < 40 && !mine().length; i++) await wait(50);
    assert.equal(mine().length, 1);
    await cc('cancel-voice').click();
    assert.deepEqual(mine(), []);
    await wait(3200);
    assert.equal(await question(), 'Mine.');
  });

  await test('without yap it says how to get it, and does not listen', async () => {
    await engine({ missing: true });
    const streams = await page.evaluate(() => window.streams.length);
    await cc('mic').click();
    await line('To talk, install yap.');
    await o.shot(`voice-missing-${look}`);
    assert.equal(await page.evaluate(() => window.streams.length), streams);
    await cc('close-voice').click();
    await quiet();
  });

  await test('a refused microphone is explained', async () => {
    await page.evaluate(() => { window.microphone = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
    await cc('mic').click();
    await line('Obsidian may not use the microphone, so nothing was recorded.');
    await o.shot(`voice-refused-${look}`);
    await page.evaluate(() => { window.microphone = window.real; });
    await cc('close-voice').click();
  });

  await test('a silent microphone, and speech without words, both say that nothing was heard', async () => {
    // One gives no sound at all, the other gives silence.
    for (const silence of [false, true]) {
      await page.evaluate(silence => { window.microphone = async () => {
        const context = new AudioContext(), out = context.createMediaStreamDestination(), none = context.createGain(), tone = context.createOscillator();
        none.gain.value = 0;
        if (silence) { tone.connect(none).connect(out); tone.start(); }
        return out.stream;
      }; }, silence);
      await talk(500);
      await cc('mic').click();
      await line('Nothing was heard');
      assert.deepEqual(await heard(), [], 'silence was sent to yap');
      await cc('close-voice').click();
    }
    await page.evaluate(() => { window.microphone = window.real; });
    await engine({ text: '' });
    await talk();
    await cc('mic').click();
    await line('Nothing was heard');
    assert.equal(await question(), '');
    await cc('close-voice').click();
  });

  await test('a long wait says that macOS may be downloading its language model', async () => {
    await engine({ wait: 20000 });
    await talk();
    await cc('mic').click();
    await line('Writing down');
    const words = page.locator('.crosscheck-assistant .crosscheck-voice', { hasText: 'may have to download' }).getByText('may have to download');
    assert.equal(await words.isVisible(), false);
    await words.waitFor({ timeout: 8000 });
    await o.shot(`voice-slow-${look}`);
    await cc('cancel-voice').click();
  });

  await test('hiding the panel ends the recording, and the words wait in the question', async () => {
    await talk();
    await page.evaluate(() => window.app.workspace.rightSplit.collapse());
    await wait(1500);
    assert.equal(await microphones(), 0);
    await panel();
    await cc('question').waitFor();
    assert.equal(await question(), 'What should the shop do when it rains?');
    assert.deepEqual(await sent(), []);
  });

  await test('closing the panel does the same', async () => {
    await talk();
    await page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-assistant')[0].detach());
    await wait(1500);
    assert.equal(await microphones(), 0);
    await panel();
    await cc('question').waitFor();
    assert.equal(await question(), 'What should the shop do when it rains?');
  });

  await test('when its chat is gone, the panel opens another', async () => {
    await plugin((p, path) => p.fake.remove(path), PATH);
    await cc('question').waitFor({ state: 'detached' });
    await panel();
    await cc('question').waitFor();
  });

  await test('the keyboard alone is enough', async () => {
    await cc('mic').focus();
    await page.keyboard.press('Enter');
    await line('Listening');
    await wait(600);
    await page.keyboard.press('Enter');
    await quiet();
    assert.equal(await question(), 'What should the shop do when it rains?');
  });

  await test('a long name keeps its ending, and the buttons stay together', async () => {
    const name = 'The quick local model on the shop (added)';
    await plugin((p, name) => p.fake.provider('codex', { name }), name);
    await wait(200);
    await o.shot(`voice-long-name-${look}`);
    const at = await page.evaluate(() => { const box = name => document.querySelector(`.crosscheck-assistant [data-cc="${name}"]`).getBoundingClientRect().toJSON(); return { mic: box('mic'), send: box('send'), provider: box('provider'), panel: document.querySelector('.crosscheck-assistant').getBoundingClientRect().toJSON() }; });
    assert.equal(Math.round(at.mic.top), Math.round(at.send.top));
    assert.equal(await cc('provider').locator('option:checked').textContent(), 'The quick local mod…shop (added)');
    assert.ok(at.send.right <= at.panel.right && at.provider.right <= at.panel.right, JSON.stringify(at));
    await plugin(p => p.fake.provider('codex', { name: 'Codex' }));
  });

  // The full chat has the same microphone.
  await page.evaluate(path => window.app.workspace.getLeaf('tab').setViewState({ type: 'crosscheck-page', state: { path }, active: true }), PATH);
  await page.locator('.mod-root [data-cc=mic]:visible').click();
  await page.locator('.mod-root .crosscheck-voice:visible', { hasText: 'Listening' }).waitFor();
  await wait(500);
  await o.shot(`voice-full-${look}`);
  assert.deepEqual(o.errors, []);

  // Obsidian is closed while a recording is on disk.
  await engine({ wait: 20000 });
  await page.locator('.mod-root [data-cc=mic]:visible').click();
  for (let i = 0; i < 30 && !mine().length; i++) await wait(100);
  assert.equal(mine().length, 1);
  await o.close();
  assert.deepEqual(mine(), []);
  console.log('ok   closing Obsidian removes the recording');

  // It crashes, so nothing can be removed until the next start.
  await start();
  await engine({ wait: 20000 });
  await talk(500);
  await cc('mic').click();
  for (let i = 0; i < 30 && !mine().length; i++) await wait(100);
  const { vault } = o;
  await o.close({ kill: true, keep: true });
  assert.equal(mine().length, 1);
  await start({ vault });
  assert.deepEqual(mine(), []);
  console.log('ok   after a crash, the next start removes it');

  assert.deepEqual(o.errors, []);
  assert.deepEqual(failed, []);
  console.log('Talking works with stand-ins.');
} catch (error) {
  console.log('page errors:', o?.errors);
  throw error;
} finally { await o?.close(); }
