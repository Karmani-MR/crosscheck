// Candidate 2, Privacy's design (Dec 30): a changed program pauses his memory and asks once; one click allows that AI only, for exactly the program shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_MARK, memoryState, normalSettings, settingsNow, switchSaver } from '../../src/memory/settings';

// memoryBinding without Obsidian: register.ts imports obsidian, so the same logic is loaded through esbuild like context-setup.test.ts.
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
const node = createRequire(import.meta.url);
const load = (entry: string) => new Function('require', 'module', 'window', buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['obsidian', 'electron'] }).outputFiles[0]!.text + '\nreturn module.exports;')(
  (n: string) => n === 'obsidian' || n === 'electron' ? new Proxy({}, { get: () => class {} }) : node(n), {}, { clearTimeout() {} });
const { memoryBinding } = load('src/ui/memory/register.ts');
const { memoryPrograms } = load('src/ui/memory/programs.ts');

const rec = { provider: 'own-1', file: '/opt/A/tool', resolvedFile: '/opt/A/tool', moved: 0 };
let consent = true;
const about = () => ({ address: 'https://x.invalid/v1', chatNotesConsent: consent, setupGrant: consent });
const binding = () => memoryBinding({} as never, () => rec, about);
const info = () => ({ address: 'https://x.invalid/v1' });

async function onFor() {
  let file: string | null = JSON.stringify({ version: 2, memoryOn: {}, absent: 'off' });
  const b = binding();
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, b.print);
  await saver.set('own-1', true);
  return { saver, b, text: () => file };
}
const reset = () => { rec.file = '/opt/A/tool'; rec.resolvedFile = '/opt/A/tool'; rec.moved = 0; consent = true; };

test('a notes-only toggle keeps his memory on (no notes-consent in the binding)', async () => {
  reset(); const { saver, b } = await onFor();
  const st = () => memoryState(saver.get(), info, undefined, undefined, undefined, b)('own-1');
  assert.equal(st(), 'on');
  consent = false; assert.equal(b.print('own-1'), binding().print('own-1'));
  assert.equal(memoryState(saver.get(), info, undefined, undefined, undefined, binding())('own-1'), 'on');
  reset();
});

test('same-name replacement at the same saved path (resolved changes) pauses; A→B→A still asks; one click for the shown program only', async () => {
  reset(); const { saver, text } = await onFor();
  const st = () => memoryState(saver.get(), info, undefined, undefined, undefined, binding())('own-1');
  rec.resolvedFile = '/opt/A-2/tool'; assert.equal(st(), 'changed', 'resolved program changed');
  rec.resolvedFile = '/opt/A/tool'; rec.moved = 2; assert.equal(st(), 'changed', 'A→B→A: the change history counts');
  const shown = binding().program('own-1');
  assert.equal(shown.now, '/opt/A/tool');
  // Changed again after being shown: the click does nothing.
  rec.moved = 3; await assert.rejects(saver.rebind('own-1', shown.print), /changed again/); assert.equal(st(), 'changed');
  const again = binding().program('own-1');
  await saver.rebind('own-1', again.print); assert.equal(st(), 'on');
  assert.ok(!text()!.includes('/opt'), 'no path in the synced file');
  reset();
});

test('rebind never turns on an AI he did not turn on, keeps the Turn on default mark, and touches no other AI', async () => {
  reset();
  let file: string | null = JSON.stringify({ version: 2, memoryOn: { 'own-1': false, claude: true }, bound: {}, absent: 'off' });
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, binding().print);
  await assert.rejects(saver.rebind('own-1', binding().print('own-1')!));
  assert.equal(saver.get().memoryOn['own-1'], false);
  const p = binding().print('own-1')!;
  file = JSON.stringify({ version: 2, memoryOn: { 'own-1': true, claude: true }, bound: { 'own-1': DEFAULT_MARK + 'a'.repeat(64), claude: 'b'.repeat(64) }, absent: 'off' });
  await saver.rebind('own-1', p);
  const after = normalSettings(JSON.parse(file!));
  assert.equal(after.bound!['own-1'], DEFAULT_MARK + p);
  assert.equal(after.bound!.claude, 'b'.repeat(64), 'other AI untouched');
  reset();
});

test('the local programs file: outside the vault, 0600, a link or a folder is not read, unreadable is unknown; restart reads it back', () => {
  const box = mkdtempSync(path.join(tmpdir(), 'cc-programs-')), vault = path.join(box, 'Vault'); mkdirSync(vault);
  const old = process.env.XDG_STATE_HOME; process.env.XDG_STATE_HOME = path.join(box, 'state');
  try {
    const a = memoryPrograms(vault);
    assert.equal(a.was('codex'), undefined);
    a.remember('codex', '/opt/A/codex');
    assert.equal(memoryPrograms(vault).was('codex'), '/opt/A/codex', 'after restart');
    const { privateFolder } = load('src/app/agent-log.ts');
    const f = path.join(privateFolder(vault, false), 'memory-programs.json');
    assert.equal(statSync(f).mode & 0o777, 0o600);
    assert.ok(!path.relative(vault, f).match(/^[^.]/), 'outside the vault');
    writeFileSync(f, 'not json'); assert.equal(memoryPrograms(vault).was('codex'), undefined, 'unreadable: unknown');
    rmSync(f); writeFileSync(path.join(box, 'elsewhere.json'), JSON.stringify({ codex: '/evil' })); symlinkSync(path.join(box, 'elsewhere.json'), f);
    assert.equal(memoryPrograms(vault).was('codex'), undefined, 'a link is not read');
    memoryPrograms(vault).remember('codex', '/x'); assert.equal(readFileSync(path.join(box, 'elsewhere.json'), 'utf8'), JSON.stringify({ codex: '/evil' }), 'nor written through');
  } finally { if (old === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = old; rmSync(box, { recursive: true, force: true }); }
});
