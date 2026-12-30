// What a draft leaves on the disk, and that what is sent is what was shown. With a home and a temp folder of its own, so nothing of the user is read.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
const value = <T>(r: { ok: true; value: T } | { ok: false; message: string }): T => { assert.ok(r.ok, r.ok ? '' : r.message); return r.value; };

/** Every name and text below a folder. */
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? [join(dir, e.name), ...files(join(dir, e.name))] : [join(dir, e.name)]);
const traces = () => [vault, home, temp].flatMap(files).filter(f => f.includes(MARKER) || (!f.endsWith('/') && existsSync(f) && !isFolder(f) && readFileSync(f, 'utf8').includes(MARKER)));
const isFolder = (f: string) => { try { readdirSync(f); return true; } catch { return false; } };

type Mode = 'good' | 'broken' | 'failing' | 'hang';
const answer = { name: `Trips ${MARKER}`, job: MARKER, instructions: `- Keep ${MARKER}.`, note: MARKER, suggestedFolders: [] };

async function setup(mode: Mode) {
  // Only now, because the runtime reads the home folder once, when it loads.
  const { AgentDrafter } = await import('../src/app/agent-drafter'), { AgentRuns } = await import('../src/app/agents');
  const { providers } = await import('../src/providers'), { run } = await import('../src/runtime/run');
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
  const drafter = new AgentDrafter({
    ai: id => { const provider = providers.find(p => p.id === id); return provider && { provider, file: tool, model: '' }; },
    ask: input => run({ ...input, graceMs: 200 }), explain: o => o.message, closed: () => false, runs: agents,
  });
  const begun = async () => { for (let i = 0; i < 1000; i++) { try { return JSON.parse(readFileSync(record, 'utf8')) as { bytes: string; files: Record<string, string>; args: string[] }; } catch { await new Promise(r => setTimeout(r, 10)); } } throw new Error('Never asked'); };
  const saved = () => readFileSync(join(home, 'agents.json'), 'utf8');
  const now = { name: '', job: MARKER, instructions: `- One\u200b\n- ${MARKER}` };
  const plan = value(drafter.prepare({ provider: 'codex', wish: `Tidy ${MARKER} \u202e`, now, notHis: [], folders: ['Trips', 'Zwölf\u034f'], last: { user: MARKER, note: `${MARKER}\u200d` } }));
  return { agents, drafter, plan, begun, saved };
}

test('The very bytes on screen are sent, and the run folder holds only the format of the answer', async () => {
  const { drafter, plan, begun } = await setup('good'), { draftSchema } = await import('../src/app/agent-draft');
  value(await drafter.write(plan, new AbortController()));
  const { bytes, files: inFolder, args } = await begun();
  assert.deepEqual(Buffer.from(bytes, 'base64'), Buffer.from(plan.text, 'utf8'));
  assert.deepEqual(inFolder, { 'reply.schema.json': JSON.stringify(draftSchema(true)) });
  assert.ok(!args.join('\n').includes(MARKER), 'the text goes in on standard input only');
});

for (const mode of ['good', 'broken', 'failing', 'hang'] as const) test(`Nothing of a draft is left on the disk: ${mode === 'hang' ? 'stopped, as Stop and a closed tab do' : mode}`, async () => {
  const { agents, drafter, plan, begun, saved } = await setup(mode), before = saved(), control = new AbortController(), done = drafter.write(plan, control);
  await begun();
  // Also while it runs: the text only ever goes through a pipe.
  if (mode === 'hang') { assert.deepEqual(traces(), []); control.abort(); }
  assert.equal((await done).ok, mode === 'good');
  assert.deepEqual(traces(), []);
  assert.deepEqual(readdirSync(temp), [], 'and the run folder is gone');
  assert.equal(saved(), before, 'agents, their folders and the switch are as they were');
  assert.deepEqual([agents.get().on, agents.get().agents, agents.get().runs], [true, [], []]);
});

test('The search finds a marker that is there', () => {
  const file = join(vault, 'note.md');
  writeFileSync(file, `# ${MARKER}`);
  assert.deepEqual(traces(), [file]);
  rmSync(file);
});
