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
