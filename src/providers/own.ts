import { isModelName, looksLikeKey, reportedModel, type Ai } from './types';
import { providers } from './index';

/** What the user typed. It stays in this computer's local storage: in a synced or shared vault it could make Crosscheck run a program. */
export type OwnSetup = { name: string } & (
  | { kind: 'program'; /** Full path. */ file: string; args: string[] }
  | { kind: 'server'; /** Without a slash at the end. */ url: string }
  | { kind: 'online'; url: string; key: KeyPlace });

/** Where the key is. The key itself is never part of what Crosscheck saves. */
export type KeyPlace = { /** Its name in Obsidian's key storage. */ secret: string } | { /** An environment variable. */ env: string };

export type OwnAi = Ai & { id: `own-${string}`; setup: OwnSetup } & (
  | { kind: 'program'; file: string; args: string[] }
  | { kind: 'server'; url: string; /** Only for a service online. */ key?: KeyPlace });

export type AnyAi = (typeof providers)[number] | OwnAi;

/** Stands for the model in a program's arguments. */
export const MODEL = '{model}';
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const LONGEST_NAME = 40;

type Checked<T> = { ok: true; value: T } | { ok: false; message: string };
const no = (message: string): { ok: false; message: string } => ({ ok: false, message });

/** Every added AI carries "(added)", which its own name cannot hold. So none can pass for a built-in one, whatever letters it uses. */
export const shownName = (name: string) => `${name} (added)`;

/** `others` are the names that cannot be used. The path of a program is checked by whoever can look at the disk. */
export function checkSetup(setup: OwnSetup, others: string[] = []): Checked<OwnSetup> {
  const fields = setup.kind === 'program' ? [setup.file, setup.args.join(' ')] : [setup.url];
  if (setup.kind === 'online') fields.push('secret' in setup.key ? setup.key.secret : setup.key.env);
  if ([setup.name, ...fields].some(value => typeof value !== 'string' || looksLikeKey(value))) return no('This looks like a key. Choose a saved key or use the name of an environment variable instead.');
  const name = setup.name.trim().replace(/ +/g, ' ');
  if (!name) return no('Give it a name.');
  if (name.length > LONGEST_NAME) return no(`Keep the name under ${LONGEST_NAME + 1} characters.`);
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .+_-]*$/u.test(name)) return no('Use only letters, numbers, spaces and . + _ - in the name, and start it with a letter or number.');
  if (others.some(other => other.toLowerCase() === name.toLowerCase())) return no('There is already an AI with that name.');
  if (setup.kind === 'program') {
    if (setup.args.some(arg => arg.includes('\0'))) return no('An argument has a character that is not allowed.');
    return { ok: true, value: { kind: 'program', name, file: setup.file, args: setup.args } };
  }
  if (setup.kind === 'server') {
    const url = checkAddress(setup.url);
    return url.ok ? { ok: true, value: { kind: 'server', name, url: url.value } } : url;
  }
  const url = checkOnline(setup.url);
  if (!url.ok) return url;
  const key = checkKeyPlace(setup.key);
  return key.ok ? { ok: true, value: { kind: 'online', name, url: url.value, key: key.value } } : key;
}

/**
 * For what is typed in the form. `before` is the one being changed. It keeps its name,
 * even when a later version of Crosscheck brings a built-in AI that is called the same.
 */
export function checkTyped(setup: OwnSetup, own: readonly OwnAi[], before?: OwnAi): Checked<OwnSetup> {
  const same = before && setup.name.trim().toLowerCase() === before.setup.name.toLowerCase();
  return checkSetup(setup, [...(same ? [] : providers.flatMap(p => [p.id, p.name])), ...own.filter(ai => ai !== before).map(ai => ai.setup.name)]);
}

/** Who a task note is for. An added AI comes first under its own name, so a built-in one that arrives later cannot take over its notes. */
export function addressed(to: string, own: readonly OwnAi[]): AnyAi | undefined {
  const name = to.trim().toLowerCase(), is = (it: string) => it.toLowerCase() === name;
  return own.find(ai => is(ai.setup.name)) ?? [...providers, ...own].find(ai => is(ai.id) || is(ai.name));
}

/** Only capitals, so that a key pasted here by mistake is refused and not saved. The message never repeats what was typed. */
function checkKeyPlace(key: KeyPlace): Checked<KeyPlace> {
  if ('secret' in key) return key.secret ? { ok: true, value: { secret: key.secret } } : no('Choose a key, or type the name of an environment variable.');
  if (/^[A-Z_][A-Z0-9_]{0,59}$/.test(key.env.trim())) return { ok: true, value: { env: key.env.trim() } };
  return no('Type the name of an environment variable, such as OPENAI_API_KEY. It has only capitals, numbers and _. Never type the key itself here.');
}

/** Only this computer. The address is rebuilt from its parts, so nothing else in it is kept. */
export function checkAddress(text: string): Checked<string> {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return no('Type a full address, such as http://localhost:11434/v1.'); }
  if (url.protocol !== 'http:' || !LOOPBACK.includes(url.hostname)) return no('Only a server on this computer can be used. Its address starts with http://localhost, http://127.0.0.1 or http://[::1].');
  if (hasExtras(url)) return no(EXTRAS);
  return { ok: true, value: `http://${url.host}${folder(url) || '/v1'}` };
}

/** Always encrypted, because the key and the text go over the network. */
export function checkOnline(text: string): Checked<string> {
  let url: URL;
  try { url = new URL(text.trim()); } catch { return no('Type a full address, such as https://api.openai.com/v1.'); }
  if (url.protocol !== 'https:') return no('The address of an online service must start with https://.');
  if (hasExtras(url)) return no(EXTRAS);
  return { ok: true, value: `https://${url.host}${folder(url)}` };
}

const hasExtras = (url: URL) => !!(url.username || url.password || url.search || url.hash);
const EXTRAS = 'The address cannot hold a name, a password, or anything after ? or #.';
/** Services show their full address, so its end is taken off. */
const folder = (url: URL) => url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');

export function ownAi(id: OwnAi['id'], setup: OwnSetup): OwnAi {
  const base = { id, setup, name: shownName(setup.name), runsIn: 'local', structure: 'prompt', adds: 'It may add instructions of its own.' } as const;
  if (setup.kind === 'online') return {
    ...base, kind: 'server', url: setup.url, key: setup.key, model: 'needed', where: `Online, at ${setup.url}`,
    adds: 'It may add instructions of its own. Each question may cost money.',
    limits: 'Crosscheck cannot limit what this service does with the text, or how long it keeps it.',
  };
  if (setup.kind === 'server') return {
    ...base, kind: 'server', url: setup.url, model: 'needed', where: `On this computer, at ${setup.url}`,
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
      : setup.kind === 'online' ? typeof setup.url === 'string' && typeof (setup.key?.secret ?? setup.key?.env) === 'string'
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

export interface Answer { text: string; /** The model the server says it used. */ model?: string; /** Why this is not a whole answer. */ problem?: string }
/** What an OpenAI-style server replied. An answer is whole only when the server says that it stopped by itself. */
export function readAnswer(body: string): Answer {
  let choice: any, model: string | undefined;
  try { const reply = JSON.parse(body); choice = reply?.choices?.[0]; model = reportedModel(reply?.model); } catch { /* said below */ }
  const text = typeof choice?.message?.content === 'string' ? choice.message.content : '';
  if (!choice) return { text, problem: 'It did not reply in the OpenAI chat format.' };
  if (choice.finish_reason === 'length') return { text, problem: 'The answer was cut off at the length limit set for this model.' };
  if (choice.finish_reason !== 'stop') return { text, problem: 'It did not say that its answer is complete.' };
  return { text, ...model && { model } };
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
  { label: 'OpenAI (online, needs a key)', setup: { kind: 'online', name: 'OpenAI', url: 'https://api.openai.com/v1', key: { secret: '' } } },
  { label: 'Google Gemini (online, needs a key)', setup: { kind: 'online', name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: { secret: '' } } },
  { label: 'OpenRouter (online, needs a key)', setup: { kind: 'online', name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', key: { secret: '' } } },
  { label: 'Meta (online, needs a key)', setup: { kind: 'online', name: 'Meta', url: 'https://api.meta.ai/v1', key: { secret: '' } } },
  { label: 'Mistral (online, needs a key)', setup: { kind: 'online', name: 'Mistral', url: 'https://api.mistral.ai/v1', key: { secret: '' } } },
  { label: 'Groq (online, needs a key)', setup: { kind: 'online', name: 'Groq', url: 'https://api.groq.com/openai/v1', key: { secret: '' } } },
  { label: 'DeepSeek (online, needs a key)', setup: { kind: 'online', name: 'DeepSeek', url: 'https://api.deepseek.com', key: { secret: '' } } },
  { label: 'Another server on this computer', setup: { kind: 'server', name: '', url: 'http://localhost:' } },
  { label: 'Another online service', setup: { kind: 'online', name: '', url: 'https://', key: { secret: '' } } },
  { label: 'Another program', setup: { kind: 'program', name: '', file: '', args: [] } },
];
