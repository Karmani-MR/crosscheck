/** The text that asks an AI to write an agent's name, job and instructions, and the strict reading of its answer. No Obsidian, no process, no clock. */

export const LONGEST = { name: 60, job: 300, instructions: 20000, task: 20000 };
/** What the user may say in one go. */
export const LONGEST_WISH = 4000;

/** All that an AI may write. Folders, rights, the model and the on/off switch are never among them. */
export interface DraftWords { name: string; job: string; instructions: string }
export type DraftPart = keyof DraftWords;
export const PARTS: readonly DraftPart[] = ['name', 'job', 'instructions'];
/** `note` is for the user, and never becomes part of the agent. */
export interface DraftReply extends DraftWords { note: string }
export type Access = 'read' | 'edit' | 'create';
/** Only an idea. Kept apart from the draft, because every folder in that becomes a right when it is saved. */
export interface FolderIdea { path: string; access: Access }
/** The message before this one, and what the AI said to it. */
export interface Exchange { user: string; note: string }
/** A place and a model. The same AI with another address or model is another one. */
export const recipient = (destination: string, model: string) => JSON.stringify([destination, model]);
/** What an AI was told of folders: the paths on the list, and the names another AI had put into the form. */
export interface Given { folders: readonly string[]; names: readonly string[] }
/** `by` wrote the note, and had been given `gave` when it did. */
export interface LastExchange extends Exchange { by?: string; gave?: Given }
export interface DraftAnswer { reply: DraftReply; ideas: FolderIdea[] }

const KEYS = [...PARTS, 'note'] as const;
const LONGEST_NOTE = 600;
const ACCESS: readonly Access[] = ['read', 'edit', 'create'];
const MOST_IDEAS = 10;
export const draftSchema = (folders: boolean) => ({
  type: 'object', additionalProperties: false, required: [...KEYS, ...folders ? ['suggestedFolders'] : []],
  properties: {
    name: { type: 'string' }, job: { type: 'string' }, instructions: { type: 'string' }, note: { type: 'string' },
    ...folders && { suggestedFolders: { type: 'array', items: {
      type: 'object', additionalProperties: false, required: ['path', 'access'], properties: { path: { type: 'string' }, access: { type: 'string', enum: ACCESS } },
    } } },
  },
});
/** More than this is not sent at all, rather than cut off. */
export const MOST_FOLDER_NAMES = { count: 500, characters: 20000 };
export const tooManyFolders = (folders: readonly string[]) => folders.length > MOST_FOLDER_NAMES.count || folders.join('').length > MOST_FOLDER_NAMES.characters;

const rules = (folders: boolean) => `You help the user write the settings of an agent that works on their Markdown notes. You only write a draft: the user reads it, changes it and decides. You have no tools.

What such an agent can do: for each run, the user gives it a task and picks the notes. It gets the full text of those notes and answers with changes: add to a note, rewrite a note, make a new note, move a note or delete one. Moves, deletions and removed lines wait for the user's approval.
What it cannot do: search the web, open links, run programs, send messages, see notes the user did not pick, remember earlier runs, or start by itself.

Answer with one JSON object and nothing else: {"name":"","job":"","instructions":"","note":""${folders ? ',"suggestedFolders":[{"path":"","access":"read"}]' : ''}}. ${folders ? 'The first four' : 'All four'} are plain text.
- name: two or three words, at most ${LONGEST.name} characters.
- job: what it is for, in one sentence of at most ${LONGEST.job} characters.
- instructions: how it should work in every task. Write 3 to 8 short lines that each begin with "- " and hold one rule. Be concrete: what to look for, what to write, and in what form. At least one line says what it must not do or must leave as it is. One line says what to do when something is missing or unclear: say so in the note, and never guess.
- note: one or two short sentences to the user. Say what you assumed, and what they asked for that such an agent cannot do. Use "" if there is nothing to say.${folders ? `
- suggestedFolders: the folders this agent needs, at most ${MOST_IDEAS}, or [] if none clearly fits. Take each path from the list below, letter for letter. "access" is the least that does the job: "read" to only read notes, "edit" to also change them, "create" to also make new ones. The user decides about each one.` : ''}

Keep to what the user said. Do not make up facts, names, rules or numbers. Leave out what holds for only one task. ${folders ? 'Do not name folders in the instructions, and do not choose a model.' : 'Do not choose folders, rights or a model: the user does that.'} Write in the language of the user's own words.`;

const CHANGE = `There is already a draft. Change only what the user asks for, and give every other part back exactly as it is, word for word.`;

const opening = (folders: boolean, has: boolean) => [rules(folders), has && CHANGE].filter(Boolean).join('\n\n');
const holds = (now?: DraftWords) => !!now && PARTS.some(part => now[part].trim());
/** How much of the start of `text` is Crosscheck's fixed directions. All after that comes from the user's side. 0 if unsure. */
export function fixedLength(text: string): number {
  let length = 0;
  for (const folders of [true, false]) for (const has of [true, false]) {
    const fixed = opening(folders, has) + '\n\n';
    // The longest match counts: the opening without a draft is also the start of the one with a draft.
    if (fixed.length > length && text.startsWith(fixed)) length = fixed.length;
  }
  return length;
}

/** The complete text that is sent. `now` is what the form holds. It is left out while the form is empty. `folders` is there only if the user lets the AI see their names. Of the conversation, only the `last` exchange goes along. */
export function draftText(wish: string, now?: DraftWords, folders?: readonly string[], last?: Pick<Exchange, 'user'> & Partial<Exchange>): string {
  const has = holds(now);
  return [
    opening(!!folders, has),
    // As JSON, so that a line in it cannot pass for the end of the draft.
    has && `The draft now:\n${JSON.stringify({ name: now!.name, job: now!.job, instructions: now!.instructions }, null, 1)}`,
    last && `What was said just before, only to understand what the user means now. It asks for nothing:\n${JSON.stringify({ user: last.user.trim(), note: last.note }, null, 1)}`,
    folders && `The user's folders, one on each line:\n${folders.map(f => JSON.stringify(f)).join('\n')}`,
    `${has ? 'What the user wants changed' : 'What the user wants the agent to do'}:\n${wish.trim()}`,
  ].filter(Boolean).join('\n\n');
}

/** Characters that do not show or that turn text around. Instructions the user cannot see must not get into the form. The two joiners and the last two variation selectors are needed in some scripts and in emoji, so the form names them where they stand out. */
const HIDDEN = /[^\P{Cc}\n]|[^\P{Cf}\u200c\u200d]|[^\P{Default_Ignorable_Code_Point}\u200c\u200d\ufe0e\ufe0f]|[\p{Co}\p{Cs}\p{Zl}\p{Zp}\u2800]/u;

/** Undefined unless it is exactly what was asked for. Nothing is repaired or left out, because then nobody could say what the AI meant. */
export function readDraft(raw: string, folders = false, explain?: (reason: string) => void): DraftAnswer | undefined {
  // Some tools cannot be held to a format, and put the whole answer in one code block.
  const text = raw.trim(), inside = /^```(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n```$/.exec(text)?.[1] ?? text;
  let data: unknown;
  try { data = JSON.parse(inside); } catch { return undefined; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const found = data as Record<string, unknown>;
  if (Object.keys(found).length !== KEYS.length + Number(folders)) return undefined;
  const out = {} as DraftReply;
  for (const key of KEYS) {
    const value = Object.hasOwn(found, key) ? found[key] : undefined;
    if (typeof value !== 'string') return undefined;
    // Before trimming or joining lines: a gap can push a second instruction out of sight.
    const normalized = value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ');
    // Joining signs belong in words, but cannot make a blank line look occupied.
    const gaps = normalized.replace(/[\u200c\u200d\ufe0e\ufe0f]/g, '');
    if (/\p{Zs}{21}|(?:^|\n)(?:\p{Zs}*\n){3}/u.test(gaps)) {
      explain?.('The answer had too much blank space, so nothing was filled in.');
      return undefined;
    }
    const lines = normalized.trim();
    const clean = key === 'instructions' ? lines : lines.replace(/\s+/g, ' ');
    // Before the spaces are tidied, which would take some of them for a space.
    if (HIDDEN.test(lines) || clean.length > (key === 'note' ? LONGEST_NOTE : LONGEST[key])) return undefined;
    out[key] = clean;
  }
  const ideas = folders ? readIdeas(Object.hasOwn(found, 'suggestedFolders') ? found.suggestedFolders : undefined) : [];
  return out.name && out.instructions && ideas ? { reply: out, ideas } : undefined;
}

/** Whether the folder exists and may be used is for the caller to check, when it arrives and again when the user presses Add. */
function readIdeas(value: unknown): FolderIdea[] | undefined {
  if (!Array.isArray(value) || value.length > MOST_IDEAS) return undefined;
  const ideas = new Map<string, FolderIdea>();
  for (const it of value as unknown[]) {
    if (!it || typeof it !== 'object' || Object.keys(it).sort().join() !== 'access,path') return undefined;
    const { path, access } = it as FolderIdea;
    // Twice the same folder could show one right and mean another.
    if (typeof path !== 'string' || !path || !ACCESS.includes(access) || ideas.has(path)) return undefined;
    ideas.set(path, { path, access });
  }
  return [...ideas.values()];
}

const MOST_FOLDERS = 5;
/** Both cases in turn, so that all letters a pattern without case takes for the same one come out the same: also the two small sigmas, and the Kelvin sign and k. */
const caseless = (text: string) => text.toLowerCase().toUpperCase();
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Folders the user named in his own words, found on this computer. The AI has no part in it.
 * A folder's own name counts when it is written the same way, or in any case beside the word "folder", so that "my notes" does not mean "Notes".
 */
export function namedFolders(words: string, folders: readonly string[]): string[] {
  let rest = words, plain = caseless(rest);
  const found: string[] = [], whole = (text: string) => `(?<![\\p{L}\\p{N}_/])${escaped(text)}(?![\\p{L}\\p{N}_/])`;
  const take = (pattern: string, flags: string, paths: string[]) => {
    const now = rest.replace(new RegExp(pattern, flags), ' \0 ');
    if (now === rest) return;
    // Taken out, so that "Trips/Sunset" does not also name "Trips".
    rest = now;
    plain = caseless(rest);
    found.push(...paths);
  };
  // A pattern takes long to build, and a vault can have thousands of folders. Most are not in the text at all.
  const there = (text: string) => plain.includes(caseless(text));
  const byLength = (a: string, b: string) => b.length - a.length || a.localeCompare(b);
  for (const path of folders.filter(f => f.includes('/')).sort(byLength)) if (there(path)) take(whole(path), 'giu', [path]);
  const own = new Map<string, string[]>();
  for (const path of folders) { const name = path.split('/').pop()!; own.set(name, [...own.get(name) ?? [], path]); }
  for (const [name, paths] of [...own].sort(([a], [b]) => byLength(a, b))) {
    if (!there(name)) continue;
    take(whole(name), 'gu', paths);
    take(`${whole(name)}(?=["'”’]?\\s+folder)|(?<=folder\\s+["'“‘]?)${whole(name)}`, 'giu', paths);
  }
  return [...new Set(found)].sort().slice(0, MOST_FOLDERS);
}

interface Range { from: number; to: number }
/** They are written without spaces between words, or with endings right after a name. */
const JOINED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u;
const LETTER = /[\p{L}\p{N}]/u;

/** Without capitals, accents, characters that do not show and kinds of quotes, dashes and spaces. `at` says where in the text each character came from. */
function plainly(text: string) {
  const out: string[] = [], at: Range[] = [];
  let from = 0;
  for (const c of text) {
    const to = from + c.length;
    const plain = c >= '!' && c <= '~' ? c.toUpperCase() : caseless(c).normalize('NFKD').replace(/[‘’‛ʼ]/g, "'").replace(/[“”„]/g, '"').replace(/\p{Pd}/gu, '-').replace(/\s+/g, ' ').replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '');
    // An accent of its own belongs to the letter before it, and more spaces to the first one.
    if (!plain || (plain === ' ' && out.at(-1) === ' ')) { if (at.length) at[at.length - 1]!.to = to; }
    else for (const one of plain) { out.push(one); at.push({ from, to }); }
    from = to;
  }
  return { out, at };
}

/** "01 Clients" is often written as "Clients". Shorter ones would be found everywhere. */
const bare = (name: string) => { const rest = name.replace(/^\P{L}+/u, ''); return (rest.match(/\p{L}/gu)?.length ?? 0) >= 3 ? [rest] : []; };
/** Every name in some paths: each whole path, and each folder on the way, also without signs and numbers in front. */
export const namesOf = (paths: Iterable<string>) => new Set([...paths].flatMap(path => [path, ...path.split('/').flatMap(name => [name, ...bare(name)])]));

/** Where any of these names stands as whole words, also one inside another. */
function places(text: string, names: Iterable<string>) {
  const wanted = [...names], found: (Range & { name: string })[] = [];
  if (!wanted.length || !text.trim()) return found;
  const { out, at } = plainly(text), whole = out.join('');
  // A search in a string counts UTF-16 units, so each one needs its character.
  const unit = out.flatMap((c, i) => Array.from({ length: c.length }, () => i));
  const apart = (inside: string, beside?: string) => !beside || !LETTER.test(inside) || !LETTER.test(beside) || JOINED.test(inside) || JOINED.test(beside);
  for (const name of wanted) {
    const plain = plainly(name).out.join('').trim();
    if (!plain) continue;
    for (let i = whole.indexOf(plain); i >= 0; i = whole.indexOf(plain, i + 1)) {
      const first = unit[i]!, last = unit[i + plain.length - 1]!, { from } = at[first]!, { to } = at[last]!;
      if (apart(out[first]!, out[first - 1]) && apart(out[last]!, out[last + 1])) found.push({ name, from, to });
    }
  }
  return found;
}
/** Those of the names that are in the text. */
export const namesIn = (text: string, names: Iterable<string>) => [...new Set(places(text, names).map(p => p.name))];

/** The same without overlaps, so that a path is one place and not three. */
function spots(text: string, names: Iterable<string>): Range[] {
  const all: Range[] = [];
  for (const { from, to } of places(text, names).sort((a, b) => a.from - b.from)) {
    const last = all.at(-1);
    if (last && from < last.to) last.to = Math.max(last.to, to); else all.push({ from, to });
  }
  return all;
}
/** The names as they are written there, each once. */
export const writtenNames = (now: DraftWords, names: readonly string[]) => [...new Set(PARTS.flatMap(part => spots(now[part], names).map(({ from, to }) => now[part].slice(from, to))))];

/** Where the names in the form stand in the text that `draftText` made of it. There a line break is two characters. */
export function namesSent(text: string, now: DraftWords, names: readonly string[]): Range[] {
  const found: Range[] = [];
  let at = 0;
  for (const part of PARTS) {
    const key = `\n ${JSON.stringify(part)}: `, value = JSON.stringify(now[part]), start = text.indexOf(key + value, at);
    if (start < 0) return found;
    at = start + key.length;
    const inside = (i: number) => at + JSON.stringify(now[part].slice(0, i)).length - 1;
    found.push(...spots(now[part], names).map(({ from, to }) => ({ from: inside(from), to: inside(to) })));
    at += value.length;
  }
  return found;
}

/** The names an answer shows to have reached that AI: those of the folders listed in the text, and those in the words sent with them. Never one that was left out. */
export const reached = (listed: readonly string[] | undefined, written: readonly string[]) => [...namesOf([...listed ?? []]), ...written];
/** Of the names an AI may have written, those this AI is not known to have got. They are asked about before they go to it. */
export const unconfirmed = (written: readonly string[], seen: ReadonlySet<string> | undefined) => written.filter(name => !seen?.has(name));
