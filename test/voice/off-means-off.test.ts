import assert from 'node:assert/strict';
import test from 'node:test';
import { Talk } from '../../src/voice/talk/talk';
import { Voice } from '../../src/voice/voice';

/** Stand-ins for the browser: a permission question that stays open, and a recorder that says when it starts. */
function world() {
  const g = globalThis as any, events: string[] = [];
  let allow!: () => void; let checkDone!: () => void;
  g.window = { setInterval, clearInterval, setTimeout, clearTimeout };
  g.speechSynthesis = { getVoices: () => [], speak() {}, cancel() {} };
  Object.defineProperty(g, 'navigator', { configurable: true, writable: true, value: { language: 'en', mediaDevices: { getUserMedia: () => new Promise(resolve => {
    allow = () => { events.push('mic on'); const track = { stop() { events.push('mic off'); }, addEventListener() {} }; resolve({ getTracks: () => [track], getAudioTracks: () => [track] }); };
  }) } } });
  g.AudioContext = class { close() {} createAnalyser() { return { fftSize: 8, getFloatTimeDomainData() {} }; } createMediaStreamSource() { return { connect() {} }; } };
  g.MediaRecorder = class { state = 'inactive'; addEventListener() {} start() { events.push('recorder start'); this.state = 'recording'; } stop() { this.state = 'inactive'; } };
  const slowCheck = { held: false };
  const engine = { check: () => slowCheck.held ? new Promise<undefined>(r => { checkDone = () => r(undefined); }) : Promise.resolve(undefined), async transcribe() { events.push('transcribe'); return { text: 'x' }; } };
  return { events, allow: () => allow(), checkDone: () => checkDone(), slowCheck, voice: new Voice(engine as any) };
}
const tick = () => new Promise(r => setTimeout(r, 5));

for (const how of ['setting off', 'end', 'chat hidden'] as const) {
  test(`Off means off: ${how} while the microphone permission is open starts no recorder and transcribes nothing`, async () => {
    const w = world(); let enabled = true, shown = true;
    const t = new Talk(w.voice as any, { about: {}, visible: () => shown, fill() {} }, () => enabled);
    t.begin(true); void t.talk(true); await tick();
    if (how === 'setting off') { enabled = false; t.settingChanged(); } else if (how === 'end') t.end(); else shown = false;
    w.allow(); await tick();
    assert.ok(!w.events.includes('recorder start'), JSON.stringify(w.events));
    assert.ok(!w.events.includes('transcribe'));
    if (w.events.includes('mic on')) assert.ok(w.events.includes('mic off'), 'the microphone is turned off at once');
    assert.equal(w.voice.step, 'idle');
  });
}

test('Off means off: switched off while the speech engine is checked, the microphone is never asked for', async () => {
  const w = world(); w.slowCheck.held = true; let enabled = true;
  const t = new Talk(w.voice as any, { about: {}, visible: () => true, fill() {} }, () => enabled);
  t.begin(true); void t.talk(true); await tick();
  enabled = false; // settingChanged() not yet called
  w.checkDone(); await tick();
  assert.deepEqual(w.events, []); assert.equal(w.voice.step, 'idle');
});

test('A wanted() check that throws still turns the microphone off at once', async () => {
  const { record } = await import('../../src/voice/recorder');
  const w = world(); const p = record(() => {}, () => { throw new Error('view failed'); }); w.allow();
  await assert.rejects(p, /view failed/);
  assert.deepEqual(w.events, ['mic on', 'mic off']);
});

for (const when of ['at the press', 'after the engine check', 'after permission returns'] as const) {
  test(`A chat whose visible() throws ${when} gets no recorder, no stuck busy state, and the mic off`, async () => {
    const w = world(); let calls = 0;
    const fail = { 'at the press': 0, 'after the engine check': 1, 'after permission returns': 2 }[when];
    const speech = { about: {}, began() {}, words() {}, visible: () => { if (calls++ >= fail) throw new Error('view failed'); return true; } };
    const started = w.voice.start(speech as any); await tick(); if (when === 'after permission returns') w.allow(); await started; await tick();
    assert.ok(!w.events.includes('recorder start'), JSON.stringify(w.events));
    if (w.events.includes('mic on')) assert.ok(w.events.includes('mic off'));
    assert.equal(w.voice.step, 'idle', 'not stuck busy');
  });
}

for (const on of ['listening', 'writing'] as const) {
  test(`A subscriber that throws on "${on}" never keeps the microphone on`, async () => {
    const w = world(); w.voice.subscribe(() => { if (w.voice.step === on) throw new Error('bad view'); });
    const speech = { about: {}, began() {}, words() {}, visible: () => true };
    const started = w.voice.start(speech as any); await tick(); w.allow(); await started; await tick();
    assert.equal(w.voice.step, 'listening'); assert.ok(w.events.includes('recorder start'));
    w.voice.cancel(); await tick();
    assert.ok(w.events.includes('mic off'), JSON.stringify(w.events)); assert.equal(w.voice.step, 'idle');
    w.voice.close();
  });
}

test('A 200 ms visibility poll that throws drops the sound and turns the microphone off', async () => {
  const w = world(); let fail = false;
  const speech = { about: {}, began() {}, words() {}, visible: () => { if (fail) throw new Error('bad view'); return true; } };
  const started = w.voice.start(speech as any); await tick(); w.allow(); await started; await tick();
  fail = true; await new Promise(r => setTimeout(r, 260));
  assert.ok(w.events.includes('mic off'), JSON.stringify(w.events)); assert.ok(!w.events.includes('transcribe'));
  assert.equal(w.voice.step, 'idle'); w.voice.close();
});

test('A subscriber that throws on "writing" cannot stop finish() from turning the microphone off', async () => {
  const w = world(); w.voice.subscribe(() => { if (w.voice.step === 'writing') throw new Error('bad view'); });
  const speech = { about: {}, began() {}, words() {}, visible: () => true };
  const started = w.voice.start(speech as any); await tick(); w.allow(); await started; await tick();
  await w.voice.finish().catch(() => {}); await tick();
  assert.ok(w.events.includes('mic off'), JSON.stringify(w.events)); w.voice.close();
});

test('An engine check that fails leaves voice idle with a problem, not stuck starting, and never asks for the mic', async () => {
  const w = world(); (w.voice as any).engine.check = () => Promise.reject(new Error('engine gone'));
  await w.voice.start({ about: {}, began() {}, words() {}, visible: () => true } as any);
  assert.equal(w.voice.step, 'idle'); assert.ok(w.voice.problem); assert.deepEqual(w.events, []);
});

test('A failing listener is reported without its error text', async () => {
  const w = world(); const logged: unknown[][] = []; const orig = console.error; console.error = (...a: unknown[]) => { logged.push(a); };
  try { w.voice.subscribe(() => { throw new Error('secret note text'); }); w.voice.cancel(); }
  finally { console.error = orig; }
  assert.ok(logged.length >= 1); assert.ok(!JSON.stringify(logged.map(a => a.map(String))).includes('secret'));
});

test('A recording cancelled while "listening" is announced installs no timer, and a newer recording is never finished by it', async () => {
  const w = world(); let shownA = true;
  const a = { about: { id: 'A' }, began() {}, words() { w.events.push('A words'); }, visible: () => shownA };
  const b = { about: { id: 'B' }, began() {}, words() { w.events.push('B words'); }, visible: () => true };
  const off = w.voice.subscribe(() => { if (w.voice.step === 'listening' && w.voice.speech === a) { shownA = false; w.voice.cancel(); } });
  const sa = w.voice.start(a as any); await tick(); w.allow(); await sa; await tick();
  off(); assert.equal(w.voice.step, 'idle');
  const sb = w.voice.start(b as any); await tick(); w.allow(); await sb; await tick();
  assert.equal(w.voice.step, 'listening');
  await new Promise(r => setTimeout(r, 450));
  assert.equal(w.voice.step, 'listening', 'B is not finished without Done'); assert.ok(!w.events.includes('transcribe'));
  assert.ok(!w.events.includes('B words')); w.voice.close();
});

for (const on of ['starting', 'listening'] as const) {
  test(`Fail closed: if the recording chat's own screen fails on "${on}", the microphone is turned off and the chat is told`, async () => {
    const w = world(); let told = 0;
    const a = { about: { id: 'A' }, began() {}, words() {}, visible: () => true, unseen() { told++; } };
    w.voice.subscribe(() => { if (w.voice.step === on) throw new Error('draw failed'); }, a.about);
    const s = w.voice.start(a as any); await tick(); if (on === 'listening') w.allow(); await s; await tick();
    assert.equal(w.voice.step, 'idle');
    if (on === 'starting') assert.deepEqual(w.events, [], 'the microphone is never asked for'); else assert.ok(w.events.includes('mic off'), JSON.stringify(w.events));
    assert.equal(told, 1); w.voice.close();
  });
}

test('An unrelated subscriber failing leaves the recording alone', async () => {
  const w = world();
  const a = { about: { id: 'A' }, began() {}, words() {}, visible: () => true };
  w.voice.subscribe(() => { throw new Error('other view'); }, { id: 'B' });
  w.voice.subscribe(() => { throw new Error('no owner'); });
  const s = w.voice.start(a as any); await tick(); w.allow(); await s; await tick();
  assert.equal(w.voice.step, 'listening'); w.voice.cancel(); w.voice.close();
});
