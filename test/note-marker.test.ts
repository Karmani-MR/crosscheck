import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { NoteRules, recoveryMarker, UNSAVED } from '../src/app/note-rules';

test('every recovery marker write contains only the expected recipient fingerprints or lock state', t => {
  const folder = mkdtempSync(path.join(tmpdir(), 'marker-privacy-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const own = 'own-synthetic', url = 'https://marker.invalid/v1', name = 'Demo recipient';
  const model = 'synthetic-model', program = '/synthetic/tools/example', excluded = 'Fixture/Private.md';
  // A synthetic credential reference, never a real key or a lookup in the OS key store.
  const reference = 'fixture-credential-reference';
  const target = JSON.stringify({ kind: 'online', name, url, key: { secret: reference } });
  const binding = JSON.stringify([model, '']), builtin = JSON.stringify(['default-model', program]);
  const pin = (id: string, destination: string, identity: string) =>
    createHash('sha256').update(JSON.stringify([id, destination, identity])).digest('hex');
  const kept = pin('codex', 'codex', builtin), added = pin(own, target, binding);
  const writes: unknown[] = [];
  let broken = false, changed = false;
  const rules = new NoteRules({
    changed() {},
    folder(make) { if (make && broken) throw new Error('full'); return folder; },
    target: id => id === own ? target : id,
    pendingIdentity: id => id === own ? changed ? undefined : binding : builtin,
    unsaved: recoveryMarker(() => writes.at(-1) ?? null, value => { writes.push(structuredClone(value)); }),
  });
  rules.load();
  rules.choose({ scope: 'whole', excluded: [excluded] });
  rules.allow('codex', true);
  assert.deepEqual(writes, []);
  broken = true;
  assert.throws(() => rules.allow(own, true), { message: UNSAVED });
  assert.throws(() => rules.saveAgain(), { message: UNSAVED });
  broken = false;
  rules.choose({ leftOut: true });
  changed = true;
  rules.checkPending();
  rules.saveAgain(['codex']);
  assert.equal(rules.allowed('codex'), true);
  assert.equal(rules.allowed(own), false);
  const serialized = JSON.stringify(writes);
  for (const raw of [own, 'codex', url, name, model, 'default-model', program, folder, excluded, reference, 'secret']) {
    assert.ok(!serialized.includes(raw), 'raw input appeared in a recovery marker');
  }
  // Check intermediate writes, not just the cleared value or the shape of a hash.
  assert.deepEqual(writes, [[kept, added], [], [kept, added], [kept, added], [kept], [], null]);
});

test('a failed fingerprint write falls back to a boolean lock without including the error', () => {
  const writes: unknown[] = [];
  const marker = recoveryMarker(() => writes.at(-1), value => {
    writes.push(value);
    if (Array.isArray(value)) throw new Error('/synthetic/unavailable');
  });
  const pin = createHash('sha256').update('synthetic recipient').digest('hex');
  assert.throws(() => marker.set(true, [pin]), /could not verify the recovery lock/);
  assert.deepEqual(writes, [[pin], true]);
  assert.deepEqual(marker.get(), []);
});
