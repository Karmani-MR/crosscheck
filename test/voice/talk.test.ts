import assert from 'node:assert/strict';
import test from 'node:test';
import { Talk, spoken, type VoiceLike } from '../../src/voice/talk/talk';
import type { Speech } from '../../src/voice/voice';

/** Stand-in for the shared Voice: recorded made-up words, no microphone, no yap. */
function fakeVoice(heard = 'what should I pack') {
  const listeners = new Set<() => void>();
  const tell = () => { for (const f of [...listeners]) f(); };
  let speech: Speech | undefined;
  const v = {
    step: 'idle' as VoiceLike['step'], speech: undefined as Speech | undefined, opened: 0, cancelled: 0, reads: [] as string[][],
    async start(s: Speech) { if (v.step !== 'idle') return; v.speaker.stop(); speech = v.speech = s; s.began(); v.opened++; v.step = 'listening'; tell(); },
    async finish() { if (v.step !== 'listening') return; v.step = 'writing'; tell(); v.step = 'idle'; tell(); const s = speech; speech = v.speech = undefined; s!.words(heard); },
    cancel() { v.cancelled++; v.step = 'idle'; speech = v.speech = undefined; tell(); },
    subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; },
    speaker: { now: undefined as unknown, async read(about: unknown, lines: string[]) { v.reads.push(lines); v.speaker.now = about; tell(); return true; }, stop() { if (v.speaker.now === undefined) return; v.speaker.now = undefined; tell(); } }, // like the real Speaker
  };
  return v;
}
const chat = () => { const c = { about: {}, shown: true, box: [] as string[], sent: 0, visible: () => c.shown, fill: (w: string) => { c.box.push(w); } }; return c; };

test('Off by default: without the setting, or without a press, nothing starts and no microphone opens', async () => {
  const v = fakeVoice(), c = chat();
  const off = new Talk(v, c, () => false);
  assert.equal(off.begin(true), false); await off.talk(true); assert.equal(v.opened, 0);
  const on = new Talk(v, c, () => true);
  assert.equal(on.begin(false), false); assert.equal(on.step, 'off');
});

test('Speech only fills the question box; nothing is sent by itself', async () => {
  const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true);
  t.begin(true); await t.talk(true); assert.equal(t.step, 'listening');
  await t.done(true); assert.deepEqual(c.box, ['what should I pack']); assert.equal(c.sent, 0); assert.equal(t.step, 'ready');
});

test('The answer is read aloud, and pressing Talk interrupts it', async () => {
  const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true);
  t.begin(true); await t.answer('Bring a jacket.'); assert.equal(t.step, 'reading');
  await t.talk(true); assert.equal(v.speaker.now, undefined, 'reading stopped'); assert.equal(t.step, 'listening');
  t.stop(); t.end();
});

test('Stop always stops the reading', async () => {
  const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true);
  t.begin(true); await t.answer('Long answer.'); t.stop(); assert.equal(v.speaker.now, undefined); assert.equal(t.step, 'ready');
});

test('End, leaving the chat, or turning the setting off closes the microphone and stops reading', async () => {
  for (const how of ['end', 'hide', 'setting'] as const) {
    let enabled = true; const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => enabled);
    t.begin(true); await t.talk(true); assert.equal(v.step, 'listening');
    if (how === 'end') t.end(); else if (how === 'hide') { c.shown = false; t.end(); } else { enabled = false; t.settingChanged(); }
    assert.equal(t.step, 'off', how); assert.equal(v.step, 'idle', how); assert.ok(v.cancelled >= 1, how);
    await t.answer('late'); assert.equal(v.reads.length, 0, 'nothing read after the end: ' + how);
  }
});

test('Words that arrive after the end are dropped', async () => {
  const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true);
  t.begin(true); await t.talk(true); t.end(); await v.finish(); assert.deepEqual(c.box, []);
});

test('Turning the setting off closes a listening microphone at once, and the Voice sees it too', async () => {
  let enabled = true; const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => enabled);
  t.begin(true); await t.talk(true); enabled = false;
  assert.equal(v.speech!.visible(), false, 'the Voice 200 ms check ends it');
  t.settingChanged(); assert.equal(v.step, 'idle'); assert.equal(t.step, 'off');
});

test('Talk never touches another chat\'s microphone or reading', async () => {
  const v = fakeVoice(), a = chat(), b = chat(), t = new Talk(v, a, () => true);
  t.begin(true);
  await v.start({ about: b.about, began() {}, visible: () => true, words: w => b.box.push(w) });
  assert.equal(t.step, 'ready', 'not shown as listening');
  await t.done(true); assert.equal(v.step, 'listening', 'Done in A does not finish B');
  await t.talk(true); assert.equal(v.opened, 1, 'no second start while B records');
  t.end(); assert.equal(v.step, 'listening', 'ending A keeps B recording'); assert.equal(v.cancelled, 0);
  await v.finish(); v.speaker.now = b.about; t.stop(); assert.equal(v.speaker.now, b.about, 'B reading untouched');
});

test('If no voice can read, Talk says so', async () => {
  const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true);
  v.speaker.read = async () => false; t.begin(true);
  assert.equal(await t.answer('Hi.'), false); assert.match(t.problem!, /No voice/);
});

test('Code and links are left out of the reading, and the reading says so', { todo: 'needs the shared reader fix (spoken.ts) from the vault context line, not yet cleared' }, () => {
  const lines = spoken('Here you go.\n\n```js\nsecret()\n```\n\nUse `rm -rf /tmp/x` and see [the guide](https://x.y).').join(' ');
  assert.ok(!lines.includes('secret'), lines); assert.ok(lines.includes('There is a block of code here.'), lines);
  assert.ok(!lines.includes('https://x.y'), lines); assert.ok(lines.includes('left out of the reading'), lines); assert.ok(!lines.includes('rm -rf'), lines);
  for (const x of ['![chart](http://a.b/c.png)', 'See www.example.com/path now.', '<a href="http://x">x</a>', '```js\nsecret()'])
    for (const bad of ['http', 'www', 'href', 'secret', '](']) assert.ok(!spoken(x).join(' ').includes(bad), x + ' -> ' + spoken(x).join(' '));
});

// With the real Speaker: voices load slowly, as on a real computer.
import { Speaker } from '../../src/voice/speaker';
function realSpeakerWorld(loadMs = 200) {
  const spoken: string[] = [];
  const g = globalThis as any;
  let ready = false; setTimeout(() => { ready = true; }, loadMs);
  g.window = g.window ?? { setTimeout, clearTimeout, setInterval, clearInterval };
  // Node 21+ has a getter-only navigator with a language; only add one where it is missing.
  if (!g.navigator?.language) Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true });
  g.SpeechSynthesisUtterance = class { voice: unknown; lang = ''; listeners: Record<string, () => void> = {}; constructor(public text: string) {} addEventListener(k: string, f: () => void) { this.listeners[k] = f; } };
  g.speechSynthesis = { getVoices: () => ready ? [{ localService: true, default: true, lang: 'en-US' }] : [], speak: (u: any) => { spoken.push(u.text); }, cancel() {} };
  return spoken;
}
const speakers: Speaker[] = [];
import { afterEach } from 'node:test';
afterEach(() => { for (const s of speakers.splice(0)) s.stop(); });
function withReal(v: ReturnType<typeof fakeVoice>) {
  const real = new Speaker(() => {}); speakers.push(real); (v as any).speaker = real; return real;
}

test('Real Speaker: no answer is read while the microphone is on, here or in another chat', async () => {
  const spokenOut = realSpeakerWorld(0); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); await t.talk(true); assert.equal(await t.answer('The answer.'), false); assert.deepEqual(spokenOut, []);
  await t.done(true);
  const other = chat(); await v.start({ about: other.about, began() {}, visible: () => true, words() {} });
  assert.equal(await t.answer('The answer.'), false); assert.deepEqual(spokenOut, []);
});

test('Real Speaker: the microphone opening while voices load stops the waiting reading', async () => {
  const spokenOut = realSpeakerWorld(300); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); const reading = t.answer('The answer.');
  await new Promise(r => setTimeout(r, 50));
  await v.start({ about: {}, began() {}, visible: () => true, words() {} }); // another chat's microphone
  await reading; assert.deepEqual(spokenOut, []);
});

test('Real Speaker: Stop while voices load cancels the waiting reading', async () => {
  const spokenOut = realSpeakerWorld(300); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); const reading = t.answer('The answer.');
  await new Promise(r => setTimeout(r, 50)); t.stop(); await reading;
  assert.deepEqual(spokenOut, []);
});

test('Real Speaker: an answer never cuts off another chat\'s reading', async () => {
  const spokenOut = realSpeakerWorld(0); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); const real = withReal(v);
  const other = {}; await real.read(other, ['Other chat.'], () => true);
  t.begin(true); assert.equal(await t.answer('Mine.'), false); assert.equal(real.now, other); assert.deepEqual(spokenOut, ['Other chat.']); real.stop();
});

test('Real Speaker: with the setting off, nothing is read even if settingChanged was not called', async () => {
  const spokenOut = realSpeakerWorld(0); let enabled = true; const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => enabled); withReal(v);
  t.begin(true); enabled = false; assert.equal(await t.answer('Hi.'), false); assert.deepEqual(spokenOut, []);
  enabled = true; const r = t.answer('Later.'); await new Promise(x => setTimeout(x, 10)); enabled = false; await r; assert.deepEqual(spokenOut, [], 'setting off while voices load');
});

test('Real Speaker: a normal answer is read', async () => {
  const spokenOut = realSpeakerWorld(100); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); assert.equal(await t.answer('Bring a jacket.'), true); assert.deepEqual(spokenOut, ['Bring a jacket.']);
  t.stop();
});

test('A press on Talk after the setting went off opens no microphone and leaves other reading alone', async () => {
  let enabled = true; const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => enabled);
  t.begin(true); v.speaker.now = {}; enabled = false;
  await t.talk(true); assert.equal(v.opened, 0); assert.notEqual(v.speaker.now, undefined, 'other reading untouched'); assert.equal(t.step, 'off');
});

test('A late answer in a hidden chat reads nothing and stops nothing', async () => {
  const spokenOut = realSpeakerWorld(0); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); const real = withReal(v);
  t.begin(true); c.shown = false; assert.equal(await t.answer('Late.'), false); assert.deepEqual(spokenOut, []);
});

test('Real Speaker: an answer waiting for voices is never spoken after End and a new session', async () => {
  const spokenOut = realSpeakerWorld(200); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); const old = t.answer('Old answer.'); await new Promise(r => setTimeout(r, 30)); t.end(); t.begin(true);
  await old; await new Promise(r => setTimeout(r, 50)); assert.deepEqual(spokenOut, []);
});

test('Real Speaker: Stop after an older answer returns still stops the newer one', async () => {
  const spokenOut = realSpeakerWorld(200); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); const first = t.answer('First.'); await new Promise(r => setTimeout(r, 60)); const second = t.answer('Second.');
  await first; t.stop(); await second; assert.deepEqual(spokenOut, []);
});

test('Real Speaker: only the newest answer is spoken', async () => {
  const spokenOut = realSpeakerWorld(200); const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => true); withReal(v);
  t.begin(true); const a = t.answer('First.'); await new Promise(r => setTimeout(r, 60)); const b = t.answer('Second.');
  await a; await b; assert.deepEqual(spokenOut, ['Second.']); t.stop();
});

test('Real Speaker: Stop or End in a chat still waiting for voices never stops another chat\'s reading', async () => {
  for (const how of ['stop', 'end'] as const) {
    const spokenOut = realSpeakerWorld(300); const v = fakeVoice(), a = chat(), t = new Talk(v, a, () => true); const real = withReal(v);
    t.begin(true); const waiting = t.answer('Mine.'); await new Promise(r => setTimeout(r, 20));
    const other = {}; const theirs = real.read(other, ['Theirs.'], () => true); // a reading outside Talk takes over
    if (how === 'stop') t.stop(); else t.end();
    assert.equal(real.asked, other, how);
    await waiting; await theirs; assert.ok(!spokenOut.includes('Mine.'), how); assert.ok(spokenOut.includes('Theirs.'), how); real.stop(); spokenOut.length = 0;
  }
});

test('A late return from an older press never clears a newer press: Done and setting-off still work', async () => {
  for (const how of ['done', 'off'] as const) {
    let enabled = true; const v = fakeVoice(), c = chat(), t = new Talk(v, c, () => enabled);
    let release!: () => void; const held = new Promise<void>(r => { release = r; });
    const realStart = v.start;
    v.start = async (s: Speech) => { v.start = realStart; v.speech = s; await held; }; // the first engine check hangs
    t.begin(true); const first = t.talk(true);
    t.end(); v.speech = undefined; // End while the first press waits
    t.begin(true); await t.talk(true); assert.equal(v.step, 'listening', how);
    release(); await first; // the older press returns late
    assert.equal(t.step, 'listening', 'still shows the newer press: ' + how);
    if (how === 'done') { await t.done(true); assert.deepEqual(c.box, ['what should I pack']); }
    else { enabled = false; t.settingChanged(); assert.equal(v.step, 'idle'); assert.ok(v.cancelled >= 1); assert.deepEqual(c.box, [], 'dropped, not written down'); }
  }
});

test('Real Speaker: a reply with nothing to say asks nothing of the Speaker, so another chat can still read', async () => {
  const spokenOut = realSpeakerWorld(0); const v = fakeVoice(), a = chat(), b = chat(); const real = withReal(v);
  const ta = new Talk(v, a, () => true), tb = new Talk(v, b, () => true); ta.begin(true); tb.begin(true);
  assert.equal(await ta.answer('...'), false); assert.equal(real.asked, undefined);
  assert.equal(await real.read({}, [], () => true), true); assert.equal(real.asked, undefined, 'an empty reading clears the owner');
  assert.equal(await tb.answer('Bring water.'), true); assert.deepEqual(spokenOut, ['Bring water.']);
});
