// The real agents page and the real drafter, with a stand-in for the AI, the microphone and the store. Shown in a headless browser by drafting.mjs.
import { notices, picker } from './obsidian';
import { AgentDrafter } from '../../../src/app/agent-drafter';
import type { Outcome } from '../../../src/providers/types';
import type { AgentDraft, Agents, AgentsView, AgentView } from '../../../src/app/agents-contract';
import { codex } from '../../../src/providers/codex';
import { claude } from '../../../src/providers/claude';
import { ownAi } from '../../../src/providers/own';
import { perplexity } from '../../../src/providers/perplexity';
import { Describe, type DraftForm } from '../../../src/ui/agents/describe';
import { CrosscheckAgentsView } from '../../../src/ui/agents/view';

const ok = <T>(value: T) => ({ ok: true as const, value }), no = (message: string) => ({ ok: false as const, message });
const heard = new Set<() => void>(), tell = () => heard.forEach(f => f());
const subscribe = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
const state = { on: true, folders: ['Bookings', 'Bookings/Archive', 'Notes', 'Trips'], agents: [] as AgentView[], runs: [] as AgentsView['runs'], holding: undefined as AbortController | undefined, working: false };
/** Every change that was asked of the engine, so a test can say that there was none. */
const calls: string[] = [];
const agents = {
  get: () => ({ on: state.on, problem: '', historyProblems: [], ais: [{ id: 'codex', name: 'Codex', adds: '', where: 'On this computer' }, { id: 'claude', name: 'Claude', adds: '', where: 'On this computer' }], seconds: 60, most: 3, agents: state.agents, runs: state.runs, handoffs: [] }) as AgentsView,
  subscribe, folders: () => [...state.folders], notes: () => [], notesOff: () => '', sentText: () => undefined, memoryNote: () => '', switchAi: () => no(''),
  turnOn(on: boolean) { calls.push(`turnOn ${on}`); state.on = on; if (!on) state.holding?.abort(); tell(); return ok(undefined); },
  saveAgent(draft: AgentDraft, id?: string) {
    calls.push('saveAgent');
    if (!draft.folders.length) return no('Choose at least one folder.');
    const old = state.agents.find(a => a.id === id), next: AgentView = { ...structuredClone(draft), ai: draft.ai ?? 'codex', id: id ?? `a${state.agents.length + 1}`, version: (old?.version ?? 0) + 1, problem: '' };
    state.agents = old ? state.agents.map(a => a === old ? next : a) : [...state.agents, next];
    tell();
    return ok(next.id);
  },
  prepare: () => no('Choose at least one note.'), run: () => { calls.push('run'); return no(''); },
  undo: async () => { calls.push('undo'); return ok(undefined); },
  holdForDraft(control: AbortController) {
    if (state.working) return no('A teammate is working. Wait for it or stop it first.');
    if (state.holding) return no('Another draft is being written. Wait for it or stop it first.');
    state.holding = control;
    return ok(() => { state.holding = undefined; });
  },
} as unknown as Agents & { holdForDraft: (c: AbortController) => ReturnType<AgentDrafter['prepare']> };

const settings = { provider: 'codex' };
const all = [
  codex, claude, perplexity, ownAi('own-00000001', { kind: 'program', name: 'My program', file: '/opt/example/ask', args: [] }), ownAi('own-00000002', { kind: 'server', name: 'My server', url: 'http://localhost:1234/v1' }),
  ownAi('own-00000003', { kind: 'online', name: 'Search', url: 'https://api.perplexity.ai', key: { env: 'KEY' } }), ownAi('own-00000004', { kind: 'online', name: 'Router', url: 'https://openrouter.ai/api/v1', key: { env: 'KEY' } }),
];
/** The model of each added AI. Without one here, it is one that may write drafts. */
const models: Record<string, string> = {};
/** The same AI at another address, as after a change in the settings. The page hears of it only by `tell`. */
const move = (id: `own-${string}`, url: string, env = 'KEY') => { all[all.findIndex(p => p.id === id)] = ownAi(id, { kind: 'online', name: 'Router', url, key: { env } }); };
const providers = all.map(p => ({ ...p, state: 'signed-in', message: '', signInCommand: 'sign in', modelUse: p.model, model: '', file: '' }));
const store = { get: () => ({ providers, settings }), subscribe, checkProvider: async () => {}, models: async () => [] };

/** What the stand-in was asked, and how it answers: at once, or when the test calls `answer`. */
const asked: { provider: string; prompt: string; memory?: boolean; signal?: AbortSignal }[] = [];
const ai = { next: undefined as string | undefined, cloud: false, broken: '', answer: (_: string) => {}, wait: false, start: () => {}, refusal: undefined as Outcome | undefined };
const drafter = new AgentDrafter({ mayName: () => true, watchNames: () => () => true,
  ai: id => { const provider = all.find(p => p.id === id); return provider && { provider, model: provider.model === 'needed' ? models[id] ?? 'example' : '' }; },
  ask: async input => {
    if (ai.refusal) return ai.refusal;
    if (ai.wait) await new Promise<void>(resolve => { ai.start = resolve; });
    if (input.signal?.aborted) return { status: 'stopped', message: 'Stopped.', partial: '', mayStillBeRunning: false };
    const message = input.stillAllowed?.();
    if (message) return { status: 'failed', message, notSent: true, partial: '', mayStillBeRunning: false };
    return new Promise<Outcome>((resolve, reject) => {
      asked.push({ provider: input.provider.id, prompt: input.prompt, memory: input.memory });
      if (ai.broken) reject(new Error(ai.broken));
      const answer = (text: string) => resolve({ status: 'answered', text });
      ai.answer = answer;
      input.signal?.addEventListener('abort', () => resolve({ status: 'stopped', message: 'You stopped it.', partial: '', mayStillBeRunning: ai.cloud }));
      if (ai.next !== undefined) { answer(ai.next); ai.next = undefined; }
    });
  },
  explain: o => o.mayStillBeRunning ? `${o.message} It may still be working in the cloud. Check there before asking again.` : o.message,
  closed: () => false, runs: agents as never,
});

const voice = {
  step: 'idle', since: 0, level: 0.4, speech: undefined as { about: object; words(t: string): void } | undefined, problem: undefined, again: false, speaker: { stop() {} }, cancelled: 0, subscribe,
  async start(speech: never) { voice.speech = speech; voice.since = Date.now(); voice.step = 'listening'; tell(); },
  async finish() { voice.step = 'writing'; tell(); },
  cancel() { voice.cancelled++; voice.step = 'idle'; voice.speech = undefined; tell(); },
  hear(text: string) { voice.step = 'idle'; tell(); voice.speech?.words(text); },
};

const help = { store: store as never, voice: voice as never, drafter }, drafts = { tasks: new Map(), forms: new Map(), wishes: new Map() }, app = { workspace: { on() {}, iterateAllLeaves() {}, getActiveViewOfType: () => null, getActiveFile: () => null }, vault: { on() {} } }, views: CrosscheckAgentsView[] = [];
async function open() {
  const view = new CrosscheckAgentsView({ app } as never, agents, drafts, async () => [], () => {}, help);
  const leaf = document.body.createDiv({ cls: 'workspace-leaf mod-active' });
  leaf.append(view.containerEl);
  view.load();
  await view.onOpen();
  views.push(view);
  return views.length - 1;
}
/** The conversation alone, on a form that is nothing but its interface. */
function bare(key = 'new:') {
  const it = { draft: { name: '', job: '', instructions: '', model: 'kept', folders: [], enabled: true } as AgentDraft, fills: [] as object[], inUse: false, over: false, said: [] as string[] };
  const form: DraftForm = {
    key, draft: () => it.draft, inUse: () => it.inUse, over: () => it.over,
    fill(change) { it.fills.push(change); it.draft = { ...it.draft, ...structuredClone(change) }; talk.changed(); },
  };
  const talk = new Describe({ app, agents, drafts, help, say: (m: string) => { it.said.push(m); } } as never, help, form);
  const pane = document.body.createDiv({ cls: 'workspace-leaf mod-active' }).createDiv({ cls: 'crosscheck-view crosscheck-clean' }).createDiv({ cls: 'crosscheck-pane' });
  pane.append(talk.el);
  talk.load();
  return Object.assign(window, { bare: Object.assign(it, { talk, close() { talk.unload(); pane.parentElement!.parentElement!.remove(); } }) }) && undefined;
}
const close = (i: number) => { views[i]!.unload(); views[i]!.containerEl.parentElement!.remove(); };
Object.assign(window, { t: { bare, drafts, state, calls, asked, ai, voice, agents, notices, picker, providers, views, open, close, tell, settings, models, move, drafter } });
