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
/** Recordings of this run. Another Obsidian on this computer can have its own. */
const mine = () => readdirSync(tmpdir()).filter(name => windows.some(pid => name.startsWith(`crosscheck-voice-${pid}-`)));
const windows = [];
const panel = () => page.evaluate(() => { window.app.commands.executeCommandById('crosscheck:open-assistant'); });

/** This computer has no voice, so a stand-in writes down what it would say. */
async function start(options = {}) {
  o = await open({ ...app, ...options });
  ({ page } = o);
  page.setDefaultTimeout(4000);
  windows.push(await page.evaluate(() => process.pid));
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
    window.real = window.microphone = real; window.realRecorder = window.MediaRecorder; window.realContext = window.AudioContext; window.realNow = Date.now;
    mediaDevices.getUserMedia = async what => { const stream = await window.microphone(what); window.streams.push(stream); return stream; };
  });
  await panel();
  await cc('question').waitFor();
}
// The fake microphone is silent for its first half second, so nothing here records less than this.
const talk = async (ms = 900) => { await cc('mic').click(); await line('Listening'); await wait(ms); };
const finish = (change = {}) => plugin((p, [path, change]) => p.fake.finish(path, change), [PATH, change]);

const failed = [];
let number = 0;
async function test(name, run) {
  try {
    await plugin(async (p, path) => {
      p.fake.calls = []; p.engine.files = [];
      Object.assign(p.engine, { missing: false, text: 'What should the shop do when it rains?', wait: 300, fail: '', stuck: false, aborted: 0 });
      // "Show the text" would hold a spoken or typed question for a second press, so it is off here.
      await p.fake.setSettings({ mute: false, review: false });
      await p.fake.add(path, { title: 'New chat', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] });
    }, PATH);
    await page.evaluate(() => { window.spoken.length = 0; window.microphone = window.real; window.MediaRecorder = window.realRecorder; window.AudioContext = window.realContext; Date.now = window.realNow; });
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
    assert.ok(file.there && file.head.startsWith('RIFF') && file.size > 20000 && Math.abs(file.seconds - (file.size - 44) / 32000) < 0.01, JSON.stringify(file));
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
    assert.equal(await plugin(p => p.engine.aborted), 1, 'yap goes on');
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
      await talk();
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

  await test('a stuck yap is tried again, and the panel says so', async () => {
    await engine({ stuck: true, wait: 2500 });
    await talk();
    await cc('mic').click();
    await line('Trying again to write down what you said');
    await page.locator('.crosscheck-assistant').getByText('There was no answer yet, so another try was started.').waitFor();
    await o.shot(`voice-again-${look}`);
    await quiet();
    assert.equal(await question(), 'What should the shop do when it rains?');
  });

  /** Makes the recorder fail. `press` clicks the microphone or Cancel and counts what is still on right after. */
  const broken = how => page.evaluate(how => {
    const fail = () => { throw new Error('made up'); };
    if (how === 'sound') window.AudioContext = class { constructor() { fail(); } };
    window.MediaRecorder = class extends window.realRecorder {
      constructor(stream) { if (how === 'constructor') fail(); super(stream); window.recorder = this; }
      start() { if (how === 'start') fail(); super.start(); }
      stop() { if (how === 'stop') fail(); if (how !== 'silent') super.stop(); }
      addEventListener(type, ...rest) { if (how !== 'silent' || type !== 'stop') super.addEventListener(type, ...rest); }
    };
  }, how);
  const press = name => page.evaluate(name => {
    document.querySelector(`.crosscheck-assistant [data-cc="${name}"]`).click();
    return window.streams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length;
  }, name);

  for (const how of ['sound', 'constructor', 'start']) await test(`the microphone is off after a failure at the start: ${how}`, async () => {
    await broken(how);
    const before = await page.evaluate(() => window.streams.length);
    await cc('mic').click();
    await line('The microphone could not be turned on');
    assert.equal(await page.evaluate(() => window.streams.length), before + 1);
    assert.equal(await microphones(), 0);
    await cc('close-voice').click();
  });

  for (const how of ['', 'stop', 'silent']) await test(`the microphone is off at once when it is stopped or canceled: ${how || 'nothing fails'}`, async () => {
    await broken(how);
    await talk();
    assert.equal(await microphones(), 1);
    assert.equal(await press('cancel-voice'), 0);
    await quiet();
    await talk();
    assert.equal(await press('mic'), 0);
    if (!how) { await quiet(); return; }
    if (how === 'silent') { await line('Writing down'); await cc('cancel-voice').click(); await quiet(); await talk(); assert.equal(await press('mic'), 0); }
    await line('The recording could not be used. Try again.');
    await cc('close-voice').click();
  });

  await test('a recorder that ends by itself ends the recording', async () => {
    await broken('');
    await talk();
    await page.evaluate(() => { window.recorder.dispatchEvent(new Event('error')); window.realRecorder.prototype.stop.call(window.recorder); });
    await quiet();
    assert.equal(await question(), 'What should the shop do when it rains?');
    assert.deepEqual(await sent(), []);
  });

  // Whatever ends the recording, only a press on Send or Enter sends the words.
  const words = 'What should the shop do when it rains?';
  const waits = (name, run, expected = words) => test(`nothing is sent by itself: ${name}`, async () => {
    await engine({ wait: 900 });
    await run();
    await wait(1500);
    assert.deepEqual(await sent(), []);
    assert.equal(await question(), expected);
    await plugin(p => p.fake.setSettings({ provider: 'codex' }));
  });
  const writing = async () => { await cc('mic').click(); await line('Writing down'); };
  await waits('the field was empty and the microphone was pressed', async () => { await talk(); await writing(); });
  await waits('there was text before', async () => { await cc('question').fill('Half a'); await talk(); await writing(); }, `Half a ${words}`);
  await waits('text was typed meanwhile', async () => { await talk(); await writing(); await cc('question').fill('Private'); }, `Private ${words}`);
  await waits('text was typed and removed', async () => { await talk(); await cc('question').fill('x'); await cc('question').fill(''); await writing(); });
  await waits('the AI was changed', async () => {
    await talk();
    await writing();
    const other = await plugin(p => p.fake.get().providers.find(p => p.id !== 'codex').id);
    await cc('provider').selectOption(other);
  });
  await waits('the time was up', async () => { await talk(); await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 301000; }); await line('Writing down'); });
  await waits('the panel was hidden', async () => {
    await talk();
    await page.evaluate(() => window.app.workspace.rightSplit.collapse());
    await wait(2000);
    await panel();
    await cc('question').waitFor();
  });
  const closePanel = () => page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-assistant')[0].detach());
  await waits('the panel was closed while it was written down', async () => {
    await talk();
    await writing();
    await closePanel();
    await wait(1500);
    await panel();
    await cc('question').waitFor();
  });

  await test('a panel that is closed and opened again still shows the work, and half a question is not sent', async () => {
    await cc('question').fill('Half a');
    await engine({ wait: 2500 });
    await talk();
    await writing();
    await closePanel();
    await panel();
    await line('Writing down');
    assert.equal(await cc('send').getAttribute('aria-disabled'), 'true');
    await cc('question').press('Enter');
    await quiet();
    assert.equal(await question(), `Half a ${words}`);
    assert.deepEqual(await sent(), []);
    await engine({ wait: 2500 });
    await talk();
    await writing();
    await closePanel();
    await panel();
    await cc('cancel-voice').click();
    await wait(2700);
    assert.equal(await question(), `Half a ${words}`);
  });

  const full = name => page.locator(`.mod-root [data-cc="${name}"]:visible`).first();
  const openFull = path => page.evaluate(path => window.app.workspace.getLeaf('tab').setViewState({ type: 'crosscheck-page', state: { path }, active: true }), path);
  const closeFull = () => page.evaluate(() => window.app.workspace.detachLeavesOfType('crosscheck-page'));
  await test('spoken words go only to the view they were spoken in, and the other keeps its own text', async () => {
    await openFull(PATH);
    await full('question').fill('Written in full.');
    await cc('question').fill('Written in the panel.');
    await engine({ wait: 1500 });
    await talk();
    await writing();
    await full('question').fill('Edited in full.');
    assert.equal(await full('send').getAttribute('aria-disabled'), 'true');
    await full('question').press('Enter');
    await o.shot(`voice-both-${look}`);
    await quiet();
    const both = async () => [await question(), await full('question').inputValue()];
    assert.deepEqual(await both(), [`Written in the panel. ${words}`, 'Edited in full.']);
    // The other way round, with a field that is empty in the panel.
    await cc('question').fill('');
    await full('question').fill('Private');
    await full('mic').click();
    await wait(1200);
    await full('mic').click();
    await quiet();
    await wait(1600);
    assert.deepEqual(await both(), ['', `Private ${words}`]);

    // Its view is closed: the recording ends, the full chat can cancel, and the words never land there.
    await cc('question').fill('Half a');
    await engine({ wait: 1500 });
    await talk();
    await closePanel();
    await wait(600);
    assert.equal(await microphones(), 1);
    await full('mic').click();
    await full('cancel-voice').waitFor();
    await wait(2500);
    assert.equal(await full('question').inputValue(), `Private ${words}`);
    await panel();
    await cc('question').waitFor();
    assert.deepEqual(await both(), [`Half a ${words}`, `Private ${words}`]);
    assert.deepEqual(await sent(), []);

    // The same, canceled from the full chat: what was typed is still there.
    await cc('question').fill('Half a');
    await talk();
    await closePanel();
    await wait(600);
    await full('cancel-voice').click();
    await wait(1600);
    await panel();
    await cc('question').waitFor();
    assert.deepEqual(await both(), ['Half a', `Private ${words}`]);

    // Text typed in the full chat after that is not lost when it closes too.
    await talk();
    await closePanel();
    await full('mic').click();
    await wait(2700);
    await full('question').fill('Typed later');
    await closeFull();
    await panel();
    await cc('question').waitFor();
    assert.equal(await question(), `Half a ${words}\nTyped later`);
    // Text left behind does not take the words away from the view that is spoken in now.
    await openFull(PATH);
    await cc('question').fill('Left behind');
    await talk();
    await closePanel();
    await wait(600);
    await full('cancel-voice').click();
    await full('question').fill('');
    await full('mic').click();
    await wait(1200);
    await panel();
    await cc('question').waitFor();
    await full('mic').click();
    await wait(2000);
    await quiet();
    assert.deepEqual(await both(), ['Left behind', words]);

    // Both are spoken in and closed, one after the other. Both texts and both sets of words are there afterwards.
    await full('question').fill('Draft B');
    await cc('question').fill('Draft A');
    await engine({ wait: 1250, text: 'Spoken A' });
    await talk();
    await cc('mic').click();
    await closePanel();
    await wait(1900);
    await engine({ wait: 1250, text: 'Spoken B' });
    await full('mic').click();
    await wait(1200);
    await full('mic').click();
    await closeFull();
    await wait(1900);
    await panel();
    await cc('question').waitFor();
    assert.equal(await question(), 'Draft A Spoken A\nDraft B Spoken B');
    await openFull(PATH);
    await full('question').waitFor();
    assert.deepEqual(await both(), Array(2).fill('Draft A Spoken A\nDraft B Spoken B'));
    await closeFull();
    assert.deepEqual(await sent(), []);
  });

  // Real keys, because they go to whatever has the focus.
  const keys = text => page.keyboard.type(text), focused = () => page.evaluate(() => document.activeElement?.dataset.cc ?? document.activeElement?.tagName);
  const speak = async (wait = 1500, change = {}) => { await engine({ wait, ...change }); await talk(); await writing(); };

  await test('a model name that is being typed stays there when the words arrive', async () => {
    await cc('provider').selectOption('codex');
    await cc('question').fill('Typed');
    await speak(2500);
    await cc('model').selectOption('another model');
    await keys('partial');
    await quiet();
    await wait(200);
    await keys('-suffix');
    assert.deepEqual([await focused(), await cc('model').inputValue(), await question()], ['model', 'partial-suffix', `Typed ${words}`]);
    await o.shot(`voice-model-${look}`);
    await page.keyboard.press('Enter');
    await wait(300);
    assert.deepEqual([await focused(), await cc('model').inputValue()], ['model', 'partial-suffix']);
    assert.deepEqual(await sent(), []);
    await cc('model').selectOption('');
  });

  await test('so does the cursor in the text that will be sent', async () => {
    // The only case here that opens the text, and the button for it is there with the setting on.
    await settings({ review: true });
    await cc('question').fill('Typed');
    await cc('preview').click();
    await speak(2500);
    await cc('packet').focus();
    await page.evaluate(() => { const el = document.activeElement; el.setSelectionRange(3, 3); });
    await keys('MY-');
    await quiet();
    await wait(400);
    await keys('OWN');
    assert.equal(await focused(), 'packet');
    assert.equal((await cc('packet').inputValue()).slice(3, 9), 'MY-OWN');
    assert.equal(await question(), `Typed ${words}`);
    // The words are not in this text, so it is not sent before the user has seen that.
    await cc('question').press('Enter');
    await wait(400);
    assert.deepEqual(await sent(), []);
    assert.equal((await cc('packet').inputValue()).slice(3, 9), 'MY-OWN');
    await o.shot(`voice-packet-${look}`);
    await cc('start-again').click();
    await cc('preview').click();
  });

  await test('so does the cursor in a note, also when the panel was closed or opened again meanwhile', async () => {
    const path = 'Notes/Focus test.md';
    await page.evaluate(async path => { await window.app.vault.create(path, ''); }, path);
    const note = () => page.evaluate(() => window.app.workspace.activeEditor?.editor?.getValue());
    const openNote = () => page.evaluate(async path => { const leaf = window.app.workspace.getLeaf('tab'); await leaf.openFile(window.app.vault.getFileByPath(path), { active: true, state: { mode: 'source' } }); leaf.view.editor.focus(); }, path);
    for (const step of ['open', 'closed', 'opened again']) {
      await cc('question').fill('Typed');
      await speak(3500);
      await openNote();
      await page.evaluate(() => window.app.workspace.activeEditor.editor.setValue(''));
      await keys('Life ');
      if (step !== 'open') await closePanel();
      if (step === 'opened again') await page.evaluate(async path => { await window.app.workspace.ensureSideLeaf('crosscheck-assistant', 'right', { active: false, reveal: true, state: { path } }); }, PATH);
      await keys('jackets ');
      await wait(3600);
      await keys('are free.');
      assert.equal(await note(), 'Life jackets are free.', step);
      if (step === 'closed') await panel();
      await cc('question').waitFor();
      assert.equal(await question(), `Typed ${words}`, step);
      await page.evaluate(path => { for (const leaf of window.app.workspace.getLeavesOfType('markdown')) if (leaf.view.file?.path === path) leaf.detach(); }, path);
      await panel();
    }
  });

  await test('so does the cursor in a dialog of Obsidian', async () => {
    await speak(2000);
    await page.evaluate(() => { window.app.commands.executeCommandById('command-palette:open'); });
    await page.locator('.prompt-input').waitFor();
    await keys('open ');
    await quiet();
    await wait(200);
    await keys('graph');
    assert.equal(await page.locator('.prompt-input').inputValue(), 'open graph');
    assert.equal(await question(), words);
    await page.keyboard.press('Escape');
  });

  await test('typing in the question goes on where the cursor was', async () => {
    const cursor = at => page.evaluate(at => document.activeElement.setSelectionRange(at, at), at);
    for (const [text, at, before, after, expected] of [
      ['Refunds rain', 8, 'for ', 'heavy ', `Refunds for heavy rain ${words}`],
      ['', 0, 'Refunds ', 'for rain.', `Refunds for rain. ${words}`],
    ]) {
      await cc('question').fill(text);
      await speak(2000);
      await cc('question').focus();
      await cursor(at);
      await keys(before);
      await quiet();
      await keys(after);
      assert.equal((await question()).replace(/ +/g, ' '), expected);
    }
    // A selection stays selected, and in the direction it was made.
    for (const [start, end, direction] of [[2, 7, 'forward'], [2, 7, 'backward']]) {
      await cc('question').fill('Refunds rain');
      await speak();
      await cc('question').focus();
      await page.evaluate(range => document.activeElement.setSelectionRange(...range), [start, end, direction]);
      await quiet();
      assert.deepEqual(await page.evaluate(() => { const { selectionStart, selectionEnd, selectionDirection } = document.activeElement; return [selectionStart, selectionEnd, selectionDirection]; }), [start, end, direction]);
      assert.equal(await question(), `Refunds rain ${words}`);
    }
    // With nothing typed there is no place to keep, so it goes on after the words.
    await cc('question').fill('');
    await speak();
    await cc('question').focus();
    await quiet();
    await keys(' Today.');
    assert.equal(await question(), `${words} Today.`);
    // A long question stays where it was scrolled to.
    await cc('question').fill('A line\n'.repeat(60));
    await speak(2000);
    await cc('question').focus();
    await cursor(0);
    const top = () => page.evaluate(() => document.activeElement.scrollTop);
    await page.evaluate(() => { document.activeElement.scrollTop = 40; });
    const was = await top();
    await quiet();
    await wait(300);
    assert.equal(await top(), was);
    assert.deepEqual(await sent(), []);
  });

  await test('from the microphone, from Cancel and from nowhere, the cursor goes after the words', async () => {
    for (const from of ['mic', 'cancel-voice', 'nowhere']) {
      await cc('question').fill('Typed');
      await speak();
      if (from === 'nowhere') await page.evaluate(() => document.activeElement.blur()); else await cc(from).focus();
      await quiet();
      await keys('!');
      assert.equal(await question(), `Typed ${words}!`, from);
    }
  });

  await test('Cancel keeps the focus when another try begins, and an error puts it on Close', async () => {
    await speak(20000, { stuck: true });
    await cc('cancel-voice').focus();
    await line('Trying again');
    assert.equal(await focused(), 'cancel-voice');
    await page.keyboard.press('Enter');
    await quiet();
    assert.equal(await focused(), 'mic');
    await speak(1500, { stuck: false, fail: 'It did not work.' });
    await cc('cancel-voice').focus();
    await line('It did not work.');
    assert.equal(await focused(), 'close-voice');
    await page.keyboard.press('Enter');
    await quiet();
    assert.equal(await focused(), 'mic');
  });

  await test('an error, and Cancel in another view, leave the cursor in the model name', async () => {
    for (const how of ['error', 'canceled']) {
      await speak(2500, { fail: how === 'error' ? 'It did not work.' : '' });
      await cc('model').selectOption('another model');
      await keys('par');
      if (how === 'error') await line('It did not work.'); else { await plugin(p => { p.app.workspace.getLeavesOfType('crosscheck-assistant')[0].view.host.voice.cancel(); }); await quiet(); }
      await wait(200);
      await keys('tial');
      assert.deepEqual([await focused(), await cc('model').inputValue(), await question()], ['model', 'partial', ''], how);
      await page.keyboard.press('Enter');
      await wait(300);
      await cc('model').selectOption('');
      if (how === 'error') await cc('close-voice').click();
    }
  });

  await test('the microphone of another chat does not end this recording', async () => {
    const other = 'Crosscheck/Another chat.md';
    await plugin((p, path) => p.fake.add(path, { title: 'Another chat', goal: '', sample: false, decisions: [], questions: [], next: [], turns: [] }), other);
    await openFull(other);
    await talk();
    assert.equal(await full('mic').getAttribute('aria-disabled'), 'true');
    await full('mic').click({ force: true });
    await wait(500);
    await line('Listening');
    assert.equal(await microphones(), 1);
    assert.deepEqual(await sent(), []);
    await cc('cancel-voice').click();
    await closeFull();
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

  await test('closing the last view while listening discards the recording', async () => {
    await talk();
    await page.evaluate(() => window.app.workspace.getLeavesOfType('crosscheck-assistant')[0].detach());
    await wait(1500);
    assert.equal(await microphones(), 0);
    await panel();
    await cc('question').waitFor();
    assert.equal(await question(), '');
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

  // The same right after Cancel, while yap still needs a moment to end.
  await start();
  await engine({ wait: 20000, linger: 975 });
  await talk();
  await cc('mic').click();
  for (let i = 0; i < 150 && !mine().length; i++) await wait(100);
  assert.equal(mine().length, 1);
  await cc('cancel-voice').click();
  await o.close();
  assert.deepEqual(mine(), []);
  console.log('ok   closing Obsidian right after Cancel removes the recording');

  // It crashes, so nothing can be removed until the next start.
  await start();
  await engine({ wait: 20000 });
  await talk();
  await cc('mic').click();
  for (let i = 0; i < 30 && !mine().length; i++) await wait(100);
  const { vault } = o;
  await o.close({ kill: true, keep: true });
  assert.equal(mine().length, 1);
  await start({ vault });
  assert.deepEqual(mine(), []);
  console.log('ok   after a crash, the next start removes it');

  // Two were cancelled, and Obsidian quits before either yap has ended.
  await engine({ wait: 20000, linger: 20000 });
  for (const count of [1, 2]) {
    await talk();
    await cc('mic').click();
    for (let i = 0; i < 150 && mine().length < count; i++) await wait(100);
    await cc('cancel-voice').click();
    await quiet();
    assert.equal(mine().length, count, 'it was removed while yap still had it open');
  }
  // Asked in the same moment, because nothing runs after it when Obsidian really quits.
  assert.deepEqual(await page.evaluate(ours => { window.app.workspace.trigger('quit'); return ours.filter(name => require('fs').existsSync(require('path').join(require('os').tmpdir(), name))); }, mine()), []);
  await page.evaluate(async () => { const { plugins } = window.app; await plugins.disablePlugin('crosscheck'); await plugins.enablePlugin('crosscheck'); });
  await panel();
  await cc('question').waitFor();
  console.log('ok   quitting right after Cancel removes every recording');

  // The plugin is turned off while it listens, and while yap works.
  for (const step of ['Listening', 'Writing down']) {
    await engine({ wait: 20000 });
    await talk();
    if (step !== 'Listening') { await cc('mic').click(); for (let i = 0; i < 150 && !mine().length; i++) await wait(100); assert.equal(mine().length, 1, `yap never began: ${await cc('question').inputValue()} ${await page.locator('.crosscheck-voice').first().innerText()}`); }
    const aborted = await page.evaluate(async () => { const { plugins } = window.app, { engine } = plugins.plugins.crosscheck; await plugins.disablePlugin('crosscheck'); return engine.aborted; });
    assert.equal(aborted, step === 'Listening' ? 0 : 1);
    assert.equal(await microphones(), 0);
    assert.deepEqual(mine(), []);
    await page.evaluate(() => window.app.plugins.enablePlugin('crosscheck'));
    await panel();
    await cc('question').waitFor();
  }
  console.log('ok   turning the plugin off ends the microphone and yap');

  assert.deepEqual(o.errors, []);
  assert.deepEqual(failed, []);
  console.log('Talking works with stand-ins.');
} catch (error) {
  console.log('page errors:', o?.errors);
  throw error;
} finally { await o?.close(); }
