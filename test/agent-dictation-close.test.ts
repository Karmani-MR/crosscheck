// Closing a New Agent form while it records: the sound is thrown away. The real agents page, form, microphone and Voice, on a stand-in page.
// Only the device microphone, the recorder, the speech engine and the engines behind the page are made up.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
// @ts-expect-error The stand-in page is plain JavaScript.
import { installPage } from './fixtures/fake-page.mjs';

const root = path.resolve(import.meta.dirname, '..');
/** Its own temporary folder, so that every sound file of this test can be seen, and no other one is touched. */
const temp = mkdtempSync(path.join(tmpdir(), 'crosscheck-dictation-test-')), codeDir = mkdtempSync(path.join(tmpdir(), 'crosscheck-dictation-code-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = temp;
test.after(() => { for (const made of [temp, codeDir]) rmSync(made, { recursive: true, force: true }); });
const soundFiles = () => readdirSync(temp).flatMap(folder => readdirSync(path.join(temp, folder)));

const g = globalThis as any;
installPage();
const mic = { on: 0, asked: 0, allow: undefined as (() => void) | undefined, hold: false };
Object.defineProperty(g, 'navigator', { configurable: true, writable: true, value: { language: 'en', mediaDevices: { getUserMedia: () => new Promise(resolve => {
  mic.asked++;
  const allow = () => { mic.on++; const track = { stop() { mic.on--; }, addEventListener() {} }; resolve({ getTracks: () => [track], getAudioTracks: () => [track] }); };
  if (mic.hold) mic.allow = allow; else allow();
}) } } });
g.AudioContext = class { close() {} createAnalyser() { return { fftSize: 8, getFloatTimeDomainData() {} }; } createMediaStreamSource() { return { connect() {} }; } };
g.MediaRecorder = class {
  state = 'inactive'; private heard: Record<string, ((e?: unknown) => void)[]> = {};
  addEventListener(type: string, run: () => void) { (this.heard[type] ??= []).push(run); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; for (const run of this.heard.dataavailable ?? []) run({ data: new Blob(['made up']) }); for (const run of this.heard.stop ?? []) run(); }
};
g.OfflineAudioContext = class { async decodeAudioData() { return { getChannelData: () => new Float32Array([0.5]) }; } };

/** The real code, with the window tests' stand-in for Obsidian. */
const bundle = await build({
  stdin: { contents: "export { CrosscheckAgentsView } from './src/ui/agents/view'; export { Voice } from './src/voice/voice';", resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, alias: { obsidian: path.join(root, 'test/ui/stand-in/obsidian.ts') },
});
// From a file, so that an error names a line and not the whole bundle.
const built = path.join(codeDir, 'code.mjs');
writeFileSync(built, bundle.outputFiles[0]!.text);
const { CrosscheckAgentsView, Voice } = await import(pathToFileURL(built).href);

const wait = () => new Promise(done => setTimeout(done, 10));
async function until(what: () => boolean) { for (let i = 0; i < 200 && !what(); i++) await wait(); assert.ok(what()); }

/** Everything a test opened, so that one that fails leaves no timer running. */
const opened: (() => void)[] = [];
test.afterEach(() => { for (const end of opened.splice(0).reverse()) end(); });

/** One Voice and one set of closed forms, as in the plugin, and as many agents tabs as are opened. */
function page() {
  const transcribed: string[] = [];
  let answer: ((text: string) => void) | undefined;
  const engine = { check: async () => undefined, transcribe: (file: string) => new Promise(done => {
    transcribed.push(readFileSync(file).subarray(0, 4).toString());
    answer = text => done({ text });
  }) };
  const voice = new Voice(engine), drafts = { tasks: new Map(), forms: new Map(), wishes: new Map() };
  const agents = { get: () => ({ on: true, problem: '', historyProblems: [], ais: [{ id: 'codex', name: 'Codex', adds: '', where: '' }], seconds: 60, agents: [], runs: [], handoffs: [] }), subscribe: () => () => {}, folders: () => [], notes: () => [] };
  const help = { voice, store: { get: () => ({ providers: [], settings: { provider: 'codex' } }), subscribe: () => () => {}, checkProvider: async () => {}, models: async () => [] },
    drafter: { noDrafts: () => '', prepare: () => ({ ok: false, message: 'No AI here.' }), write: async () => ({ ok: false, message: 'No AI here.' }) } };
  const app = { workspace: { on() {}, iterateAllLeaves() {}, getActiveViewOfType: () => null, getActiveFile: () => null }, vault: { on() {} } };
  opened.push(() => voice.close());
  async function open() {
    const view = new CrosscheckAgentsView({ app }, agents, drafts, async () => [], () => {}, help);
    const leaf = document.body.createDiv({ cls: 'workspace-leaf' });
    leaf.append(view.containerEl);
    view.load();
    await view.onOpen();
    opened.push(() => view.unload());
    view.go({ kind: 'new', id: '' });
    const found = (selector: string) => view.containerEl.querySelector(selector) as HTMLElement & { value: string };
    assert.ok(found('.crosscheck-agent-form'), 'this is the New Teammate form');
    return {
      press: () => found('[data-cc="mic"]').click(),
      words: () => found('[data-field="wish"]').value,
      type(field: string, value: string) { const el = found(`[data-field="${field}"]`); el.value = value; for (const l of (el as any).listeners) if (l.type === 'input') l.run({ target: el }); },
      close() { view.unload(); leaf.remove(); },
    };
  }
  return { voice, transcribed, open, say: (text: string) => answer!(text) };
}
type Page = ReturnType<typeof page>;
const nothingWritten = (p: Page) => {
  assert.equal(p.voice.step, 'idle');
  assert.equal(p.voice.speech, undefined);
  assert.equal(mic.on, 0, 'the microphone is off');
  assert.deepEqual(p.transcribed, []);
  assert.deepEqual(readdirSync(temp), [], 'no sound file, and no folder for one');
};

test('New Agent form: Stop writes the words down, through one sound file that is then removed', async () => {
  const p = page(), form = await p.open();
  form.press();
  await until(() => p.voice.step === 'listening');
  form.press();
  await until(() => p.transcribed.length === 1);
  assert.deepEqual(soundFiles(), ['speech.wav']);
  assert.deepEqual(p.transcribed, ['RIFF']);
  p.say('Sort my trips');
  await until(() => p.voice.step === 'idle');
  assert.equal(form.words(), 'Sort my trips');
  assert.deepEqual(readdirSync(temp), []);
  form.close();
});

test('New Agent form: closing it while listening cancels, with nothing transcribed and no sound file', async () => {
  const p = page(), form = await p.open();
  form.press();
  await until(() => p.voice.step === 'listening' && mic.on === 1);
  form.close();
  await wait();
  nothingWritten(p);
});

test('New Agent form: closing it while the microphone is starting cancels, also when permission comes later', async () => {
  const p = page(), form = await p.open(), asked = mic.asked;
  mic.hold = true;
  try {
    form.press();
    await until(() => mic.asked === asked + 1);
    assert.equal(p.voice.step, 'starting');
    form.close();
    assert.equal(p.voice.step, 'idle');
    mic.allow!();
    await wait();
    nothingWritten(p);
  } finally { mic.hold = false; }
});

test('Two New Agent forms: each is its own owner of the microphone, and a reopened one can record again', async () => {
  const p = page(), first = await p.open(), second = await p.open();
  first.type('name', 'First'); first.type('wish', 'typed first');
  second.press();
  await until(() => p.voice.step === 'listening');
  // Closing the form that does not record changes nothing for the one that does.
  first.close();
  await wait();
  assert.equal(p.voice.step, 'listening');
  assert.equal(mic.on, 1);
  const again = await p.open();
  assert.equal(again.words(), 'typed first', 'the first form, opened again');
  // Closing the one that records cancels, although another New Agent form is open.
  second.close();
  await wait();
  nothingWritten(p);
  again.press();
  await until(() => p.voice.step === 'listening');
  again.close();
  await wait();
  nothingWritten(p);
});
