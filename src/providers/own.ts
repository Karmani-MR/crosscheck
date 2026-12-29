import { isModelName, type Ai } from './types';
import { providers } from './index';

/** What the user typed. It stays in this computer's local storage: in a synced or shared vault it could make Crosscheck run a program. */
export type OwnSetup = { name: string } & (
  | { kind: 'program'; /** Full path. */ file: string; args: string[] }
  | { kind: 'server'; /** Without a slash at the end. */ url: string });

export type OwnAi = Ai & { id: `own-${string}`; setup: OwnSetup } & (
  | { kind: 'program'; file: string; args: string[] }
  | { kind: 'server'; url: string });

export type AnyAi = (typeof providers)[number] | OwnAi;

/** Stands for the model in a program's arguments. */
export const MODEL = '{model}';
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const LONGEST_NAME = 40;

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** Every added AI carries "(added)", which its own name cannot hold. So none can pass for a built-in one, whatever letters it uses. */
export const shownName = (name: string) => `${name} (added)`;

/** `others` are the names already in use. The path of a program is checked by whoever can look at the disk. */
export function checkSetup(setup: OwnSetup, others: string[] = []): Checked<OwnSetup> {
  const name = setup.name.trim().replace(/ +/g, ' ');
  if (!name) return no('Give it a name.');
  if (name.length > LONGEST_NAME) return no(`Keep the name under ${LONGEST_NAME + 1} characters.`);
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .+_-]*$/u.test(name)) return no('Use only letters, numbers, spaces and . + _ - in the name, and start it with a letter or number.');
  if ([...providers.map(p => p.name), ...others].some(other => other.toLowerCase() === name.toLowerCase())) return no('There is already an AI with that name.');
  if (setup.kind === 'program') {
    if (setup.args.some(arg => arg.includes('\0'))) return no('An argument has a character that is not allowed.');
    return { ok: true, value: { kind: 'program', name, file: setup.file, args: setup.args } };
  }
  const url = checkAddress(setup.url);
  return url.ok ? { ok: true, value: { kind: 'server', name, url: url.value } } : url;
}

/** Only this computer. The address is rebuilt from its parts, so nothing else in it is kept. */
export function checkAddress(text: string): Checked<string> {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return no('Type a full address, such as http://localhost:11434/v1.'); }
  if (url.protocol !== 'http:' || !LOOPBACK.includes(url.hostname)) return no('Only a server on this computer can be used. Its address starts with http://localhost, http://127.0.0.1 or http://[::1].');
  if (url.username || url.password || url.search || url.hash) return no('The address cannot hold a name, a password, or anything after ? or #.');
  return { ok: true, value: `http://${url.host}${url.pathname.replace(/\/+$/, '') || '/v1'}` };
}

export function ownAi(id: OwnAi['id'], setup: OwnSetup): OwnAi {
  const base = { id, setup, name: shownName(setup.name), runsIn: 'local', structure: 'prompt', adds: 'It may add instructions of its own.' } as const;
  if (setup.kind === 'server') return {
    ...base, kind: 'server', url: setup.url, model: 'needed', where: `On this computer, at ${new URL(setup.url).host}`,
    limits: 'Crosscheck cannot limit what this server does with the text. Some servers pass it on to a model online.',
  };
  return {
    ...base, kind: 'program', file: setup.file, args: setup.args, model: setup.args.some(arg => arg.includes(MODEL)) ? 'needed' : 'none',
    where: 'On this computer. Where it sends the text is up to the program',
    limits: 'Crosscheck cannot limit this program. It can read, change and send whatever you can.',
  };
}

/** What local storage holds, or nothing where it is not what was saved. */
export function readOwn(saved: unknown): OwnAi[] {
  const found: OwnAi[] = [];
  for (const it of Array.isArray(saved) ? saved : []) {
    const { id, setup } = it ?? {};
    if (!/^own-[0-9a-f]{8}$/.test(id) || found.some(ai => ai.id === id) || typeof setup?.name !== 'string') continue;
    const whole = setup.kind === 'server' ? typeof setup.url === 'string'
      : setup.kind === 'program' && typeof setup.file === 'string' && Array.isArray(setup.args) && setup.args.every((arg: unknown) => typeof arg === 'string');
    const checked = whole && checkSetup(setup, found.map(ai => ai.setup.name));
    if (checked && checked.ok) found.push(ownAi(id, checked.value));
  }
  return found;
}

/** The program's arguments for one run. A model name fills its place and cannot add an argument. */
export const fillModel = (args: string[], model: string) => args.map(arg => arg.split(MODEL).join(model));

/** Text from a program made for people: without colours, window titles and other terminal codes. */
export const plain = (text: string) => text
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n');

export interface Answer { text: string; /** Why this is not a whole answer. */ problem?: string }
/** What an OpenAI-style server replied. An answer is whole only when the server says that it stopped by itself. */
export function readAnswer(body: string): Answer {
  let choice: any;
  try { choice = JSON.parse(body)?.choices?.[0]; } catch { /* said below */ }
  const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  if (!choice) return { text, problem: 'It did not reply in the OpenAI chat format.' };
  if (choice.finish_reason === 'length') return { text, problem: 'The answer was cut off at the length limit set for this model.' };
  if (choice.finish_reason !== 'stop') return { text, problem: 'It did not say that its answer is complete.' };
  return { text };
}

/** Names that could not be used later are left out. */
export function readModels(body: string): { id: string; name: string }[] | undefined {
  try {
    const { data } = JSON.parse(body);
    if (!Array.isArray(data)) return;
    return data.map(m => m?.id).filter((id): id is string => typeof id === 'string' && isModelName(id)).map(id => ({ id, name: id }));
  } catch { return; }
}

export interface Starter { label: string; setup: OwnSetup }
/** Checked against each tool's own documentation. The links are in docs/ADDING_A_PROVIDER.md. */
export const starters: Starter[] = [
  { label: 'Ollama', setup: { kind: 'server', name: 'Ollama', url: 'http://localhost:11434/v1' } },
  { label: 'LM Studio', setup: { kind: 'server', name: 'LM Studio', url: 'http://localhost:1234/v1' } },
  { label: 'llm (command line)', setup: { kind: 'program', name: 'llm', file: 'llm', args: ['prompt', '--no-stream', '--no-log', '--model', MODEL] } },
  { label: 'Another server on this computer', setup: { kind: 'server', name: '', url: 'http://localhost:' } },
  { label: 'Another program', setup: { kind: 'program', name: '', file: '', args: [] } },
];
