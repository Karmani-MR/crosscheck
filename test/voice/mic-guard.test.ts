import assert from 'node:assert/strict';
import test from 'node:test';
import { RECORDING_OFF, SCREEN_FAILED, guard } from '../../src/ui/mic-guard';

function rig(fails: number, recording = false) {
  const log: string[] = []; let left = fails; const timers: (() => void)[] = [];
  const run = guard({
    draw: () => { if (left > 0) { left--; throw new Error('secret note text'); } log.push('drawn'); },
    recording: () => recording, notice: t => log.push('notice:' + t), fallback: () => log.push('fallback'), later: f => { timers.push(f); },
  });
  return { log, run, flush: () => { for (const f of timers.splice(0)) f(); } };
}

test('Idle: a failed draw shows one generic notice, redraws once, and ends drawn', () => {
  const r = rig(1); r.run(); r.flush();
  assert.deepEqual(r.log, ['notice:' + SCREEN_FAILED, 'drawn']);
});

test('Idle: a draw that keeps failing gets one notice, one retry, then the plain fallback, with no loop', () => {
  const r = rig(99); r.run(); r.flush(); r.run(); r.run(); r.flush();
  assert.deepEqual(r.log.filter(x => x.startsWith('notice')), ['notice:' + SCREEN_FAILED]);
  assert.ok(r.log.includes('fallback')); assert.ok(!JSON.stringify(r.log).includes('secret'));
});

test('Recording: a failed draw says the microphone was turned off and lets Voice cancel', () => {
  const r = rig(1, true); assert.throws(() => r.run()); r.flush();
  assert.deepEqual(r.log, ['notice:' + RECORDING_OFF, 'drawn']);
});

test('Normal drawing shows no notice', () => { const r = rig(0); r.run(); r.run(); assert.deepEqual(r.log, ['drawn', 'drawn']); });

test('A chat that is not recording never claims the microphone was turned off', () => {
  const r = rig(1, false); r.run(); r.flush();
  assert.ok(!r.log.some(x => /off|Voice is/i.test(x)), JSON.stringify(r.log));
});
