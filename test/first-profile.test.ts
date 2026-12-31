import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { firstProfile } from '../src/app/first-profile';

function empty() {
  const base = mkdtempSync(path.join(tmpdir(), 'crosscheck-fresh-'));
  const dir = '.obsidian/plugins/crosscheck';
  const plugin = path.join(base, dir);
  mkdirSync(plugin, { recursive: true });
  for (const file of ['main.js', 'styles.css', 'manifest.json']) writeFileSync(path.join(plugin, file), '');
  writeFileSync(path.join(base, 'An ordinary note.md'), 'Rain in the garden.');
  const check = (local: (key: string) => unknown = () => null, data: unknown = null) =>
    firstProfile(base, dir, data, local, ['codex', 'claude'], path.join(base, 'synthetic-state'));
  return { check, base, plugin };
}

test('Only a clean install is eligible, never a previous choice, malformed key or failed read', () => {
  const { check } = empty();
  assert.equal(check(), true);
  for (const key of ['device', 'own-ais', 'notes-unsaved', 'notes-choices-existed', 'provider-claude', 'provider-codex', 'perplexity-chat-notes-v1'])
    for (const value of [false, '', {}, 'old']) assert.equal(check(k => k === key ? value : null), false);
  assert.equal(check(() => { throw new Error(); }), false);
  for (const saved of [{}, false, 'old']) assert.equal(check(() => null, saved), false);
});

test('No automatic upgrade of an existing chat folder, device state, plugin state or unknown disk entry', () => {
  for (const name of ['Crosscheck', 'Crosscheck answers', 'synthetic-state', 'memory', 'data.json', 'unknown']) {
    const { check, base, plugin } = empty();
    mkdirSync(path.join(['memory', 'data.json', 'unknown'].includes(name) ? plugin : base, name));
    assert.equal(check(), false, name);
  }
});
