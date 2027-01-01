// What a draft leaves on the disk, and that what is sent is what was shown. With a home and a temp folder of its own, so nothing of the user is read.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import base, { type TestContext } from 'node:test';

const MARKER = 'marker-7f3a', box = mkdtempSync(join(tmpdir(), 'traces-'));
const at = (name: string) => { const dir = join(box, name); mkdirSync(dir, { recursive: true }); return dir; };
// The tool and what it saw are kept outside the three folders that are searched.
const vault = at('vault'), home = at('home'), temp = at('temp'), seen = at('seen');
const kept = { ...process.env };
Object.assign(process.env, { HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp, SHELL: '/bin/sh' });
base.after(() => {
  for (const name of ['HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'SHELL']) if (kept[name] === undefined) delete process.env[name]; else process.env[name] = kept[name];
  rmSync(box, { recursive: true, force: true });
});
const test = (name: string, work: (t: TestContext) => unknown) => base(name, { timeout: 60000 }, async t => { await work(t); });
/** For what has to start the stand-in AI. It is a script, and Windows starts only a real program there. */
const noScript = process.platform === 'win32' && 'the stand-in AI is a script';
const starts = (name: string, work: (t: TestContext) => unknown) => base(name, { timeout: 60000, skip: noScript }, async t => { await work(t); });
const value = <T>(r: { ok: true; value: T } | { ok: false; message: string }): T => { assert.ok(r.ok, r.ok ? '' : r.message); return r.value; };

/** Every name and text below a folder. */
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? [join(dir, e.name), ...files(join(dir, e.name))] : [join(dir, e.name)]);
const traces = () => [vault, home, temp].flatMap(files).filter(f => f.includes(MARKER) || (!f.endsWith('/') && existsSync(f) && !isFolder(f) && readFileSync(f, 'utf8').includes(MARKER)));
const isFolder = (f: string) => { try { readdirSync(f); return true; } catch { return false; } };

type Mode = 'good' | 'broken' | 'failing' | 'hang';
const answer = { name: `Trips ${MARKER}`, job: MARKER, instructions: `- Keep ${MARKER}.`, note: MARKER, suggestedFolders: [] };

/** What holds the text while a run is under way: one private folder, on record. */
function tracked(record: string) {
  const [folder, ...others] = readdirSync(temp).filter(name => name.startsWith('crosscheck-run-'));
  assert.ok(folder && !others.length);
  const dir = join(temp, folder);
  if (process.platform !== 'win32') assert.deepEqual([statSync(dir).mode & 0o77, statSync(join(dir, 'question')).mode & 0o77], [0, 0]);
  assert.ok((JSON.parse(readFileSync(record, 'utf8')) as { folder?: string }[]).some(e => e.folder === dir), 'on record');
  assert.deepEqual(traces().filter(f => !f.startsWith(dir)), [], 'and the text is nowhere else');
  return dir;
}

async function setup(mode: Mode, watch?: () => void) {
  // Only now, because the runtime reads the home folder once, when it loads.
  const { AgentDrafter } = await import('../src/app/agent-drafter'), { AgentRuns } = await import('../src/app/agents');
  const { providers } = await import('../src/providers'), { run } = await import('../src/runtime/run');
  const { crashFile } = await import('../src/app/crash-file'), { Leftovers } = await import('../src/runtime/leftovers');
  const leftovers = new Leftovers(crashFile('crosscheck', vault));
  const listed = join(temp, crashFile('crosscheck', vault).name!);
  const tool = join(seen, `tool-${mode}`), record = join(seen, `${mode}.json`);
  rmSync(record, { force: true });
  writeFileSync(tool, `#!${process.execPath}
const { writeFileSync, readdirSync, readFileSync } = require('node:fs'), print = v => console.log(JSON.stringify(v));
if (process.argv[2] === 'login') { console.log('Logged in'); process.exit(0); }
const all = []; process.stdin.on('data', c => all.push(c)).on('end', () => {
  const files = Object.fromEntries(readdirSync('.').map(f => [f, readFileSync(f, 'utf8')]));
  writeFileSync(${JSON.stringify(record)}, JSON.stringify({ bytes: Buffer.concat(all).toString('base64'), files, args: process.argv.slice(2) }));
  const mode = ${JSON.stringify(mode)};
  if (mode === 'hang') return setInterval(() => {}, 1000);
  if (mode === 'failing') { console.error('It broke'); process.exit(3); }
  print({ type: 'item.completed', item: { type: 'agent_message', text: mode === 'good' ? ${JSON.stringify(JSON.stringify(answer))} : 'No. ${MARKER}' } }); print({ type: 'turn.completed' });
});`);
  chmodSync(tool, 0o755);
  const agents = new AgentRuns({ folder: () => home, gate: () => ({ history: () => [], historyProblems: [] }) as never, tool: () => '', ask: run, tree: () => ({ folders: ['Trips'], notes: [] }), closed: () => false });
  value(agents.turnOn(true));
  const drafter = new AgentDrafter({ mayName: () => true, watchNames: () => () => true,
    ai: id => { const provider = providers.find(p => p.id === id); return provider && { provider, file: tool, model: '' }; },
    ask: input => run({ ...input, graceMs: 200, leftovers, stillAllowed: () => { watch?.(); return input.stillAllowed?.(); } }), explain: o => o.message, closed: () => false, runs: agents,
  });
  const begun = async () => { for (let i = 0; i < 1000; i++) { try { return JSON.parse(readFileSync(record, 'utf8')) as { bytes: string; files: Record<string, string>; args: string[] }; } catch { await new Promise(r => setTimeout(r, 10)); } } throw new Error('Never asked'); };
  const saved = () => readFileSync(join(home, 'agents.json'), 'utf8');
  const now = { name: '', job: MARKER, instructions: `- One\u200b\n- ${MARKER}` };
  const plan = value(drafter.prepare({ provider: 'codex', wish: `Tidy ${MARKER} \u202e`, now, folders: ['Trips', 'Zwölf\u034f'], last: { user: MARKER, note: `${MARKER}\u200d` } }));
  return { agents, drafter, plan, begun, saved, leftovers, listed, tool, record };
}

starts('The very bytes on screen are sent, and the run folder holds only the format of the answer', async () => {
  const { drafter, plan, begun } = await setup('good'), { draftSchema } = await import('../src/app/agent-draft');
  value(await drafter.write(plan, new AbortController()));
  const { bytes, files: inFolder, args } = await begun();
  assert.deepEqual(Buffer.from(bytes, 'base64'), Buffer.from(plan.text, 'utf8'));
  assert.deepEqual(inFolder, { 'reply.schema.json': JSON.stringify(draftSchema(true)) });
  assert.ok(!args.join('\n').includes(MARKER), 'the text goes in on standard input only');
});

for (const mode of ['good', 'broken', 'failing', 'hang'] as const) starts(`Nothing of a draft is left on the disk: ${mode === 'hang' ? 'stopped, as Stop and a closed tab do' : mode}`, async () => {
  const { agents, drafter, plan, begun, saved } = await setup(mode), before = saved(), control = new AbortController(), done = drafter.write(plan, control);
  await begun();
  if (mode === 'hang') control.abort();
  assert.equal((await done).ok, mode === 'good');
  assert.deepEqual(traces(), []);
  assert.deepEqual(readdirSync(temp), [], 'and the run folder is gone');
  assert.equal(saved(), before, 'teammates, their folders and the switch are as they were');
  assert.deepEqual([agents.get().on, agents.get().agents, agents.get().runs], [true, [], []]);
});

// The question is on the disk while the program runs. Whatever ends the run, or the app, it has to go.
for (const end of ['Success', 'Error', 'Stop', 'Closed tab', 'Turning agents off', 'Unload'] as const) starts(`${end}: the question is tracked while it runs, and gone afterwards`, async t => {
  // Unload is for good in a process, so it gets one of its own, below.
  if (end === 'Unload') return lifecycle('unload', t);
  let while_ = '';
  let listed = '';
  const made = await setup(end === 'Success' ? 'good' : end === 'Error' ? 'failing' : 'hang', () => { while_ = tracked(listed); });
  listed = made.listed;
  const { agents, drafter, plan, begun } = made, control = new AbortController(), done = drafter.write(plan, control);
  await begun();
  // A closed tab aborts the same way Stop does.
  if (end === 'Stop' || end === 'Closed tab') control.abort();
  if (end === 'Turning agents off') agents.turnOn(false);
  assert.equal((await done).ok, end === 'Success');
  assert.ok(while_, 'it was looked at while it was there');
  assert.deepEqual([traces(), readdirSync(temp)], [[], []], 'neither folder nor record is left');
});

starts('Hard kill: the question stays private and on record, and the next start removes it', t => lifecycle('kill', t));

/**
 * The drafter's own run in another process, which ends the hard way with the question written. Self-contained: it writes its own tool,
 * and ends only once that tool is running and has read the question, so a live child is stopped (Unload) or left behind (Hard kill).
 * Changed by the build lead's reviewer (review of ea180b10): before, Unload passed only after an earlier test made the tool, and both ended before any child started.
 */
async function lifecycle(how: 'unload' | 'kill', _: TestContext) {
  const { crashFile } = await import('../src/app/crash-file'), { Leftovers } = await import('../src/runtime/leftovers');
  const { spawnSync } = await import('node:child_process');
  const store = crashFile('crosscheck', vault), script = join(seen, `${how}.mts`), tool = join(seen, `tool-life-${how}`), started = join(seen, `started-${how}`);
  rmSync(started, { force: true });
  writeFileSync(tool, `#!${process.execPath}
const { writeFileSync } = require('node:fs');
if (process.argv[2] === 'login') { console.log('Logged in'); process.exit(0); }
process.stdin.on('data', () => {}).on('end', () => { writeFileSync(${JSON.stringify(started)}, String(process.pid)); setInterval(() => {}, 1000); });`);
  chmodSync(tool, 0o755);
  const load = (name: string) => JSON.stringify(join(process.cwd(), name));
  writeFileSync(script, `
import { existsSync } from 'node:fs';
import { run } from ${load('src/runtime/run.ts')};
import { stopAllNow } from ${load('src/runtime/process.ts')};
import { crashFile } from ${load('src/app/crash-file.ts')};
import { Leftovers } from ${load('src/runtime/leftovers.ts')};
import { providers } from ${load('src/providers/index.ts')};
// The loader keeps files of its own in the temp folder it starts with. The run gets the one that is searched.
Object.assign(process.env, { TMPDIR: ${JSON.stringify(temp)}, TMP: ${JSON.stringify(temp)}, TEMP: ${JSON.stringify(temp)} });
const end = () => { if (${JSON.stringify(how)} === 'kill') process.kill(process.pid, 'SIGKILL'); else { stopAllNow(); process.exit(0); } };
const wait = setInterval(() => { if (existsSync(${JSON.stringify(started)})) { clearInterval(wait); end(); } }, 20);
void run({ provider: providers.find(p => p.id === 'codex')!, file: ${JSON.stringify(tool)}, prompt: ${JSON.stringify(MARKER)}, timeoutSeconds: 30,
  leftovers: new Leftovers(crashFile('crosscheck', ${JSON.stringify(vault)})), stillAllowed: () => undefined });
`);
  const done = spawnSync(process.execPath, ['--import', 'tsx', script], { timeout: 30000, stdio: 'ignore', env: { ...process.env, TMPDIR: seen, TMP: seen, TEMP: seen } });
  assert.ok(existsSync(started), 'the tool was really running with the question');
  const pid = Number(readFileSync(started, 'utf8'));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  if (how === 'unload') {
    assert.equal(done.status, 0);
    for (let i = 0; i < 100 && alive(); i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(alive(), false, 'unloading stopped the running tool');
    assert.deepEqual([traces(), readdirSync(temp)], [[], []]);
    return;
  }
  assert.equal(done.signal, 'SIGKILL');
  const left = tracked(join(temp, store.name!));
  assert.equal(readFileSync(join(left, 'question'), 'utf8'), MARKER);
  await new Leftovers(store).clean();
  for (let i = 0; i < 100 && alive(); i++) await new Promise(r => setTimeout(r, 20));
  if (alive()) process.kill(pid, 'SIGKILL');
  assert.deepEqual([traces(), readdirSync(temp)], [[], []]);
}

base('A file that cannot be removed stays on record until a later start can remove it', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  let listed = '', folder = '';
  const made = await setup('hang', () => { folder = tracked(listed); });
  listed = made.listed;
  const control = new AbortController(), done = made.drafter.write(made.plan, control);
  await made.begun();
  chmodSync(folder, 0o500);
  try {
    control.abort();
    assert.equal((await done).ok, false);
    for (let start = 0; start < 2; start++) {
      assert.equal(readFileSync(join(folder, 'question'), 'utf8'), made.plan.text);
      assert.deepEqual((JSON.parse(readFileSync(listed, 'utf8')) as { folder: string }[]).map(e => e.folder), [folder]);
      await made.leftovers.clean();
    }
  } finally { chmodSync(folder, 0o700); }
  await made.leftovers.clean();
  assert.deepEqual([traces(), readdirSync(temp)], [[], []]);
});

for (const how of ['a folder is in its place', 'it is damaged', 'it cannot be written'] as const) base(`No record, no question: ${how}`, { skip: noScript || (how === 'it cannot be written' && process.getuid?.() === 0) }, async () => {
  const { drafter, plan, listed, record } = await setup('good');
  if (how === 'a folder is in its place') mkdirSync(listed);
  if (how === 'it is damaged') writeFileSync(listed, '[{"pid":0,', { mode: 0o600 });
  if (how === 'it cannot be written') chmodSync(temp, 0o500);
  try {
    const refused = await drafter.write(plan, new AbortController());
    assert.ok(!refused.ok && /could not make a note of its temporary file, so it wrote and sent nothing/.test(refused.message), refused.ok ? 'sent' : refused.message);
    assert.ok(!existsSync(record), 'the program never got it');
    assert.deepEqual(traces(), []);
    assert.deepEqual(readdirSync(temp).filter(name => name.startsWith('crosscheck-run-')), []);
    // What is there may name other runs' folders, so it is left exactly as it is.
    if (how === 'it is damaged') assert.equal(readFileSync(listed, 'utf8'), '[{"pid":0,');
  } finally { chmodSync(temp, 0o700); rmSync(listed, { recursive: true, force: true }); }
});

test('An unreadable record does not cost other runs their entries', async () => {
  const { crashFile } = await import('../src/app/crash-file'), { Leftovers } = await import('../src/runtime/leftovers');
  const store = crashFile('crosscheck', vault), listed = join(temp, store.name!), leftovers = new Leftovers(store);
  const [one, two, three] = ['one', 'two', 'three'].map(name => join(temp, `crosscheck-run-${name}`)) as [string, string, string];
  const folders = () => store.load().map(e => e.folder);
  for (const folder of [one, two]) { mkdirSync(folder); assert.ok(leftovers.add(0, folder)); }
  const whole = readFileSync(listed, 'utf8');
  for (const damaged of ['{', '{}', '[null]']) {
    writeFileSync(listed, damaged);
    assert.equal(leftovers.add(0, three), false);
    leftovers.remove(one);
    assert.equal(await leftovers.clean(), 0);
    assert.equal(readFileSync(listed, 'utf8'), damaged);
    assert.deepEqual([existsSync(one), existsSync(two)], [true, true]);
  }
  writeFileSync(listed, whole);
  // A run that starts while the cleanup is asking about processes stays on record. The number is one of a program that has ended.
  const { spawnSync } = await import('node:child_process');
  assert.ok(leftovers.add(spawnSync(process.execPath, ['-e', '']).pid, one));
  const cleaning = leftovers.clean();
  mkdirSync(three);
  assert.ok(leftovers.add(0, three));
  await cleaning;
  if (process.platform !== 'win32') assert.deepEqual(folders(), [three]);
  await leftovers.clean();
  assert.deepEqual([traces(), readdirSync(temp)], [[], []]);
});

test('The address path is shown but not copied to a prompt, failed chat, record or log', async () => {
  const { AgentDrafter } = await import('../src/app/agent-drafter'), { AgentLog } = await import('../src/app/agent-log');
  const { ownAi } = await import('../src/providers/own'), { run } = await import('../src/runtime/run'), { memory } = await import('./page/memory');
  // @ts-expect-error The server shared with Obsidian tests is plain JavaScript.
  const { fakeServer } = await import('./fixtures/fake-server.mjs');
  const it = await fakeServer(), url = it.url + '/' + MARKER;
  await it.close(); // A refused connection puts the address in an outcome that can be saved.
  const provider = ownAi('own-00000002', { kind: 'server', name: 'Harbor', url }), model = 'kayak-red';
  const { agents } = await setup('good'), log = new AgentLog(home), before = log.load();
  let prompt = '';
  const drafter = new AgentDrafter({ mayName: () => true, watchNames: () => () => true,
    ai: () => ({ provider, model }), explain: o => o.message, closed: () => false, runs: agents,
    ask: input => { prompt = input.prompt; return run(input); },
  });
  const plan = value(drafter.prepare({ provider: provider.id, now: { name: '', job: '', instructions: '' }, wish: 'Sort trips' }));
  assert.ok(plan.where.includes(url) && plan.destination.includes(MARKER));
  const reply = await drafter.write(plan, new AbortController());
  assert.ok(!reply.ok);
  assert.ok(reply.message.includes('did not answer at ' + new URL(url).host + '.'));
  assert.equal(prompt, plan.text);
  const chat = memory(), turn = { at: '2026-12-29 09:14', by: provider.name, question: 'Check the dates' };
  const start = chat.begin(chat.create({ title: 'Trips', goal: 'Check dates', date: '2026-12-29' }), turn, { device: 'dock', until: '2026-12-29T10:14:00Z' });
  assert.ok(start.ok);
  const failure = await run({ provider, model, prompt: turn.question, timeoutSeconds: 10 });
  assert.ok(failure.status === 'missing');
  const saved = chat.finish(start.text, start.value, turn, { state: 'failed', message: failure.message, partial: '' });
  assert.ok(saved.ok);
  const reopened = chat.parse(saved.text);
  assert.ok(reopened.ok);
  assert.equal(reopened.page.turns[0]?.message, failure.message);
  assert.ok(failure.message.includes('did not answer at ' + new URL(url).host + '.'));
  assert.deepEqual(log.load(), before);
  assert.equal(JSON.stringify([prompt, reply, failure, saved.text, ...chat.files, agents.get().runs, log.load()]).includes(MARKER), false);
  assert.deepEqual(traces(), []);
});

test('The search finds a marker that is there', () => {
  const file = join(vault, 'note.md');
  writeFileSync(file, `# ${MARKER}`);
  assert.deepEqual(traces(), [file]);
  rmSync(file);
});
