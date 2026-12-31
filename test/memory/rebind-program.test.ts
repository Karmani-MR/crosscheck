// Candidate 2, Privacy's design (Dec 30): a changed program pauses his memory and asks once; one click allows that AI only, for exactly the program shown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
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
    // Windows has no owner-only file modes.
    if (process.platform !== 'win32') assert.equal(statSync(f).mode & 0o777, 0o600);
    assert.ok(!path.relative(vault, f).match(/^[^.]/), 'outside the vault');
    writeFileSync(f, 'not json'); assert.equal(memoryPrograms(vault).was('codex'), undefined, 'unreadable: unknown');
    rmSync(f); writeFileSync(path.join(box, 'elsewhere.json'), JSON.stringify({ codex: '/evil' })); symlinkSync(path.join(box, 'elsewhere.json'), f);
    assert.equal(memoryPrograms(vault).was('codex'), undefined, 'a link is not read');
    memoryPrograms(vault).remember('codex', '/x'); assert.equal(readFileSync(path.join(box, 'elsewhere.json'), 'utf8'), JSON.stringify({ codex: '/evil' }), 'nor written through');
  } finally { if (old === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = old; rmSync(box, { recursive: true, force: true }); }
});

test('split read: shown program and the fingerprint come from one snapshot; Allow for A never accepts an unseen B; stale click and post-save change', async () => {
  let reads = 0; const A = { provider: 'codex', file: '/demo/A', resolvedFile: '/demo/A', moved: 1 }, B = { ...A, file: '/demo/B', resolvedFile: '/demo/B', moved: 2 };
  let flip = true;
  const recipientNow = () => (flip && reads++ === 0) ? A : (flip ? B : A);
  const b = memoryBinding({} as never, recipientNow, () => ({ address: 'https://x.invalid/v1' }));
  const shown = b.program('codex');
  assert.equal(shown.now, '/demo/A');
  const fa = memoryBinding({} as never, () => A, () => ({ address: 'https://x.invalid/v1' })).print('codex');
  assert.equal(shown.print, fa, 'print is of the shown A');
  let file: string | null = JSON.stringify({ version: 2, memoryOn: { codex: true }, bound: { codex: 'a'.repeat(64) }, absent: 'off' });
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, b.print);
  // Now B is what the queue reads: the click for A is refused, nothing saved.
  const before = file;
  await assert.rejects(saver.rebind('codex', shown.print), /changed again/); assert.equal(file, before);
  // Stale click: B was shown, then A came back.
  flip = false; const nowA = b.program('codex'); flip = true; reads = 1;
  await assert.rejects(saver.rebind('codex', nowA.print)); assert.equal(file, before);
  // Allowed for B, then the program changes right after: changed again, not on.
  const sB = memoryBinding({} as never, () => B, () => ({ address: 'https://x.invalid/v1' }));
  const s2 = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, sB.print);
  await s2.rebind('codex', sB.program('codex').print);
  assert.equal(memoryState(s2.get(), () => ({ address: 'https://x.invalid/v1' }), undefined, undefined, undefined, sB)('codex'), 'on');
  const sC = memoryBinding({} as never, () => ({ ...B, moved: 3 }), () => ({ address: 'https://x.invalid/v1' }));
  assert.equal(memoryState(s2.get(), () => ({ address: 'https://x.invalid/v1' }), undefined, undefined, undefined, sC)('codex'), 'changed');
});

test('a Turn on grant with another program set: no Allow offered (default rules), Off still there', async () => {
  const { drawSwitches } = load('src/ui/memory/switches.ts');
  assert.equal(typeof drawSwitches, 'function');
  // The rule itself: default-marked + defaultOk false never becomes on by rebind.
  const p = 'c'.repeat(64);
  const s = normalSettings({ version: 2, memoryOn: { codex: true }, bound: { codex: DEFAULT_MARK + 'a'.repeat(64) }, absent: 'off' });
  let file: string | null = JSON.stringify(s);
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, () => p);
  await saver.rebind('codex', p);
  assert.equal(memoryState(saver.get(), undefined, undefined, undefined, undefined, { print: () => p, defaultOk: () => false })('codex'), 'changed', 'so the screen must not offer it');
});

test('the local programs file: a bad existing file is kept, never replaced; "..notes" in the vault counts as inside', () => {
  const box = mkdtempSync(path.join(tmpdir(), 'cc-programs2-')), vault = path.join(box, 'Vault'); mkdirSync(vault);
  const old = process.env.XDG_STATE_HOME; process.env.XDG_STATE_HOME = path.join(box, 'state');
  try {
    const { privateFolder } = load('src/app/agent-log.ts');
    const f = path.join(privateFolder(vault, true), 'memory-programs.json');
    writeFileSync(f, '{bad');
    memoryPrograms(vault).remember('codex', '/x');
    assert.equal(readFileSync(f, 'utf8'), '{bad', 'kept');
    writeFileSync(f, '[1]'); memoryPrograms(vault).remember('codex', '/x'); assert.equal(readFileSync(f, 'utf8'), '[1]');
  } finally { if (old === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = old; rmSync(box, { recursive: true, force: true }); }
  // A state folder at <vault>/..notes/… is inside the vault: nothing is made or read.
  const box2 = mkdtempSync(path.join(tmpdir(), 'cc-programs3-')), v2 = path.join(box2, 'Vault'); mkdirSync(v2);
  const old2 = process.env.XDG_STATE_HOME; process.env.XDG_STATE_HOME = path.join(v2, '..notes');
  try {
    if (process.platform !== 'darwin') {
      memoryPrograms(v2).remember('codex', '/x');
      assert.equal(memoryPrograms(v2).was('codex'), undefined);
      assert.ok(!existsSync(path.join(v2, '..notes')), 'nothing made before the check');
    }
  } finally { if (old2 === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = old2; rmSync(box2, { recursive: true, force: true }); }
});

test('the local programs file: a state folder that leads into the vault by another name makes nothing there', { skip: process.platform === 'win32' && 'needs a POSIX system' }, () => {
  const box = mkdtempSync(path.join(tmpdir(), 'cc-programs4-')), vault = path.join(box, 'Vault'); mkdirSync(path.join(vault, 'in'), { recursive: true });
  symlinkSync(path.join(vault, 'in'), path.join(box, 'way'));
  // The Mac takes the folder from HOME, Linux from XDG_STATE_HOME.
  const old = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
  process.env.HOME = process.env.XDG_STATE_HOME = path.join(box, 'way');
  try {
    memoryPrograms(vault).remember('codex', '/x');
    assert.equal(memoryPrograms(vault).was('codex'), undefined);
    assert.deepEqual(readdirSync(path.join(vault, 'in')), [], 'nothing made in the vault');
  } finally {
    for (const [name, value] of Object.entries(old)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    rmSync(box, { recursive: true, force: true });
  }
});

test('a paused row (his on, AI changed) has no toggle and no follow-notes: only guarded Allow and Turn off, which saves false', async () => {
  // Mock Obsidian Setting, enough for drawSwitches.
  const made: { name: string; toggle?: unknown; extra?: boolean; buttons: { text: string; disabled?: boolean; click: () => Promise<void> }[]; el: { dataset: Record<string, string> } }[] = [];
  const el = () => ({ empty() {}, createDiv() { return el(); }, dataset: {} as Record<string, string> });
  class Setting { r: typeof made[number]; settingEl = el(); descEl = el();
    constructor() { this.r = { name: '', buttons: [], el: this.settingEl }; made.push(this.r); }
    setName(n: string) { this.r.name = n; return this; } setDesc() { return this; }
    addToggle() { this.r.toggle = true; return this; } addExtraButton() { this.r.extra = true; return this; }
    addButton(f: (b: unknown) => void) { const b = { text: '', disabled: false, click: async () => {}, setButtonText(t: string) { this.text = t; return this; }, onClick(c: () => Promise<void>) { this.click = c; return this; }, setDisabled(d: boolean) { this.disabled = d; return this; } }; f(b); this.r.buttons.push(b); return this; } }
  const code = buildSync({ entryPoints: ['src/ui/memory/switches.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['obsidian', 'electron'] }).outputFiles[0]!.text;
  const { drawSwitches } = new Function('require', 'module', code + '\nreturn module.exports;')((n: string) => n === 'obsidian' ? { Setting, Modal: class {}, Notice: class {}, ButtonComponent: class {} } : node(n), {});
  let rec = { provider: 'own-1', file: '/demo/A', resolvedFile: '/demo/A', moved: 0 };
  const about = () => ({ address: 'https://x.invalid/v1' });
  const b = memoryBinding({} as never, () => rec, about);
  let file: string | null = JSON.stringify({ version: 2, memoryOn: {}, absent: 'off' });
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, b.print);
  await saver.set('own-1', true);
  b.allow = (ai: string, shown: { now: string; print: string }) => saver.rebind(ai, shown.print);
  rec = { ...rec, file: '/demo/B', resolvedFile: '/demo/B', moved: 1 };
  const saved: unknown[] = [];
  const store = { get: () => ({ providers: [{ id: 'own-1', name: 'Mine' }] }), noteChoices: { about } };
  const redraw = drawSwitches({}, el(), store, saver.get, async (ai: string, v: unknown) => { saved.push(v); await saver.set(ai, v as never); }, () => false, undefined, undefined, b);
  const row = made.find(r => r.el.dataset.memoryAi === 'own-1')!;
  assert.equal(row.toggle, undefined, 'no toggle'); assert.equal(row.extra, undefined, 'no follow-notes');
  assert.deepEqual(row.buttons.map(x => x.text), ['Allow this program', 'Turn off']);
  // The program becomes C before a click: Allow (shown B) is refused; Turn off saves false.
  rec = { ...rec, file: '/demo/C', resolvedFile: '/demo/C', moved: 2 };
  await row.buttons[0]!.click();
  assert.equal(memoryState(saver.get(), about, undefined, undefined, undefined, b)('own-1'), 'changed', 'never on for unseen C');
  // The refusal redrew the row (Now: C). A second Allow right after, on the redrawn row or the old one, is quiet: C is never allowed.
  const redrawn = made.filter(r => r.el.dataset.memoryAi === 'own-1').at(-1)!;
  const again = redrawn.buttons.find(x => x.text === 'Allow this program')!;
  await again.click(); await row.buttons[0]!.click();
  assert.equal(memoryState(saver.get(), about, undefined, undefined, undefined, b)('own-1'), 'changed', 'second Allow 0 ms later: still not on for C');
  assert.equal(again.disabled, false, 'a quiet click does not grey the button out');
  // After the moment, a deliberate Allow on the row showing C works (C is what he was shown now).
  await new Promise(r => setTimeout(r, 900));
  await again.click();
  assert.equal(memoryState(saver.get(), about, undefined, undefined, undefined, b)('own-1'), 'on', 'deliberate Allow later works');
  // Back to paused for the rest: another program.
  rec = { ...rec, file: '/demo/D', resolvedFile: '/demo/D', moved: 3 };
  await new Promise(r => setTimeout(r, 900)); redraw();
  const latest = () => made.filter(r => r.el.dataset.memoryAi === 'own-1').at(-1)!;
  const off = latest().buttons.find(x => x.text === 'Turn off')!;
  await off.click(); assert.deepEqual(saved, [false]);
  // A quick second Turn off is quiet, and leaves no button greyed out for good.
  await off.click(); assert.deepEqual(saved, [false]); assert.equal(saver.get().memoryOn['own-1'], false);
  // A Turn on grant with another program: only Turn off, no Allow, no toggle.
  made.length = 0;
  file = JSON.stringify({ version: 2, memoryOn: { 'own-1': true }, bound: { 'own-1': DEFAULT_MARK + 'a'.repeat(64) }, absent: 'off' });
  drawSwitches({}, el(), store, saver.get, async () => { throw new Error('must not save'); }, () => false, undefined, undefined, b);
  const r2 = made.find(r => r.el.dataset.memoryAi === 'own-1')!;
  assert.deepEqual(r2.buttons.map(x => x.text), ['Turn off']); assert.equal(r2.toggle, undefined); assert.equal(r2.extra, undefined);
});

test('right after Turn off, the redrawn switch ignores input for a moment: a double click saves false once, never true', async () => {
  const made: { toggle?: { disabled: boolean; change: (v: boolean) => Promise<void> }; buttons: { text: string; click: () => Promise<void> }[]; el: { dataset: Record<string, string> } }[] = [];
  const el = () => ({ empty() { made.length = 0; }, createDiv() { return el(); }, dataset: {} as Record<string, string> });
  class Setting { r: typeof made[number]; settingEl = el(); descEl = el();
    constructor() { this.r = { buttons: [], el: this.settingEl }; made.push(this.r); }
    setName() { return this; } setDesc() { return this; } addExtraButton() { return this; }
    addToggle(f: (t: unknown) => void) { const r = this.r; const t = { disabled: false, change: async (_: boolean) => {}, setValue() { return t; }, setDisabled(d: boolean) { t.disabled = d; return t; }, onChange(c: (v: boolean) => Promise<void>) { t.change = c; return t; } }; f(t); r.toggle = t; return this; }
    addButton(f: (b: unknown) => void) { const b = { text: '', click: async () => {}, setButtonText(x: string) { this.text = x; return this; }, onClick(c: () => Promise<void>) { this.click = c; return this; }, setDisabled() { return this; } }; f(b); this.r.buttons.push(b); return this; } }
  const code = buildSync({ entryPoints: ['src/ui/memory/switches.ts'], bundle: true, write: false, platform: 'node', format: 'cjs', external: ['obsidian', 'electron'] }).outputFiles[0]!.text;
  const { drawSwitches } = new Function('require', 'module', code + '\nreturn module.exports;')((n: string) => n === 'obsidian' ? { Setting, Modal: class {}, Notice: class {}, ButtonComponent: class {} } : node(n), {});
  let rec = { provider: 'own-1', file: '/demo/A', resolvedFile: '/demo/A', moved: 0 };
  const about = () => ({ address: 'https://x.invalid/v1' });
  const b = memoryBinding({} as never, () => rec, about);
  let file: string | null = JSON.stringify({ version: 2, memoryOn: {}, absent: 'off' });
  const saver = switchSaver(async t => { file = t; }, () => settingsNow(() => file, false), undefined, b.print);
  await saver.set('own-1', true);
  rec = { ...rec, file: '/demo/B', resolvedFile: '/demo/B', moved: 1 };
  const saved: unknown[] = [];
  const root = el();
  drawSwitches({}, root, { get: () => ({ providers: [{ id: 'own-1', name: 'Mine' }, { id: 'gemini', name: 'Gemini' }] }), noteChoices: { about } }, saver.get, async (ai: string, v: unknown) => { saved.push(v); await saver.set(ai, v as never); }, () => false, undefined, undefined, b);
  await made[0]!.buttons.find(x => x.text === 'Turn off')!.click();
  const t = made[0]!.toggle!, other = made[1]!.toggle!;
  assert.equal(t.disabled, true, 'the new switch starts disabled');
  await t.change(true); // the second click, forwarded anyway
  // The paused row got shorter, so another AI's switch may be under the pointer now: it is quiet too.
  assert.equal(other.disabled, true); await other.change(true);
  assert.deepEqual(saved, [false]); assert.equal(saver.get().memoryOn['own-1'], false); assert.equal(saver.get().memoryOn.gemini, undefined);
  await new Promise(r => setTimeout(r, 900));
  assert.equal(t.disabled, false, 'usable again after the moment');
  await t.change(true); assert.deepEqual(saved, [false, true], 'a later, separate click works');
  await new Promise(r => setTimeout(r, 900));
  await made[1]!.toggle!.change(true); assert.deepEqual(saved, [false, true, true], 'a deliberate click on another AI later works');
});
