import { invisible, UNSEEN } from '../agent-files/markdown';
import { opening } from './gate';

/**
 * Finds what looks like a key or a personal detail. Both checks work on shapes and labels, so they can miss some, and
 * sometimes hide a word that was no key. A note can be written to slow them down, so nothing in a pattern may repeat
 * without a limit where another part could match the same characters.
 *
 * Known to be missed: a name and a password without any label ("ada / otter77Q"), "Password hunter", "Password, hunter",
 * "Password? hunter", "[Password](hunter)", "The password is only hunter", two columns of backup codes, a line end such as U+2028 inside a key, a second password
 * later in a sentence, wallet words and answers to security questions under other labels, letters of another alphabet that
 * look the same, and labels in languages that are not listed. `warnings` is the second net: whatever may hold a password
 * starts left out, so that he looks at the text first. It misses a name and a password without any label, "u: ada p: otter77Q"
 * and letters of another alphabet that look the same. No more patterns are added for these.
 */
type Range = [number, number];
export const HIDDEN = '[hidden]';

const KNOWN = [
  /-----BEGIN [A-Z0-9 ]{0,40}(?:PRIVATE KEY|MESSAGE)[A-Z ]{0,40}-----(?:(?!-----END)[^])*(?:-----END [A-Z0-9 ]{0,60}-----)?/g,
  /\b(?:sk|pk|rk|pplx|xai|gsk|whsec)[-_][A-Za-z0-9_-]{12,}/g,
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_|hf_|xox[a-z]-|xapp-|ya29\.|SG\.|AGE-SECRET-KEY-|dop_v1_|shpat_)[A-Za-z0-9._-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){0,4}/g,
  /\botpauth:\/\/\S+/gi,
  /\b[a-f0-9]{32,}\b/gi,
  // Whoever has one of these addresses can write to the channel, or to the bot behind it.
  /\bhooks\.slack(?:-gov)?\.com\/\S+/gi, /\bdiscord(?:app)?\.com\/api\/webhooks\/\S+/gi, /\b\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/g,
];
const VALUE_AFTER = [
  /\bbearer\s{1,9}([A-Za-z0-9._~+/=-]{12,})/gi, /\bbasic\s{1,9}(?=[A-Za-z+/]{0,99}[\d=+/]|[A-Za-z]{0,99}[a-z][A-Z])([A-Za-z0-9._~+/=-]{12,})/g, /\bBasic\s{1,9}(?=[A-Za-z+/]{0,99}[\d=+/]|[A-Za-z]{0,99}[a-z][A-Z])([A-Za-z0-9._~+/=-]{12,})/g,
  /\b(?:key|secret)[ \t]{1,9}(?=[A-Za-z+/_-]{0,99}\d)(?=[a-z\d+/_-]{0,99}[A-Z])(?=[A-Z\d+/_-]{0,99}[a-z])([A-Za-z0-9+/_=-]{16,})/g,
  /\b(?:key|tok)[-_](?!values?-|board-|word)([A-Za-z0-9_-]{12,})/g,
  /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,200}:(\S{1,300})(?=@)/gi,
  /[?&](?:sig|signature|x-amz-signature|x-goog-signature)=([^\s&#]{8,})/gi,
  // On a command line.
  /(?<![\w-])--?[a-z-]{0,20}(?:password|passwd|passphrase|pass|pwd|token|secret|api-?key|access-?key|private-?key)(?:=|[ \t]{1,9})(?!-)("[^"\n]{1,300}"?|'[^'\n]{1,300}'?|\S+)/gi,
  /\bcurl\b[^\n]{0,300}?[ \t](?:-u|-U|--user|--proxy-user)[ \t=]{0,3}["']?[^\s:"']{0,100}:([^\s"']+)/g, /(?<!\S)(?:-u|-U|--user|--proxy-user)[ \t=]{0,3}(?:"[^"\n:]{0,100}:([^"\n]{1,300})|'[^'\n:]{0,100}:([^'\n]{1,300}))/g,
  /(?<!\S)(?:-u|--user|--proxy-user)[ \t=]{0,3}["']?(?!\d{1,6}:\d{1,6}(?!\S))[^\s:"'/]{1,100}:([^\s"']+)/g,
  /\bsshpass[ \t]{1,3}-p[ \t]{0,3}(\S+)/g, /\b(?:mysql|mysqldump|mysqladmin|mariadb)\b[^\n]{0,200}?[ \t]-p(?!ort\b)([^\s-]\S*)/g,
  /<(?:password|passwd|passphrase|pwd|secret|token|api-?key)>\s{0,9}([^<\s][^<\n]{0,300})/gi,
];
// Whatever stands after these is a secret, also several words. A name may be part of a longer one, such as PGPASSWORD.
const PASS = '(?:pass(?:word|code|phrase)s?|passwd|pwd|(?<!\\p{L})p/?w|pa(?:ss|ß)w(?:o|ö)rt(?:er)?|kennw(?:o|ö)rt(?:er)?|contrase(?:ñ|n)as?|wachtwoord(?:en)?|mots? de passe|(?<!\\p{L})(?:(?:wi-?fi|wlan|network|secret|access|api)[ _-]?(?:key|schl(?:ü|ue)ssel)|(?:recovery|backup|wiederherstellungs|rescue)[ _-]?(?:codes?|keys?|phrases?|schl(?:ü|ue)ssel)|seed[ _-]?phrases?|private[ _-]?key))';
// These have other meanings, so what follows has to look like a secret too.
const TOKEN = '(?:(?:access|auth|refresh|bot|api|client|app|license|licence|secret|encryption|signing)?[ _-]?(?:token|secret|key|schl(?:ü|ue)ssel)s?|zugangscode)';
const PHRASE = '(?<!\\p{L})(?:mnemonic|seed)s?';
const AFTER = '(?:_[\\p{L}\\d_]{1,30}|\\d{1,3})?(?:[\'’]s(?=\\s))?(?![\\p{L}])';
const labelled = (label: string) => new RegExp(`${label}${AFTER}[*_\`"')\\]]{0,4}[ \\t]{0,9}(?:\\([^)\\n]{0,60}\\)[ \\t]{0,9}|(?:for|of|to|on|at|from|since|für|fuer|zum|zur|vom|von|ab|seit|im|beim|i|we|you|that)[ \\t][^\\n:=|]{1,40}?|(?:now|new|jetzt|neu|dell?['’]?)(?:[ \\t]{0,3}[^\\s:=|]{1,30})?)?(?::|=|->|→|⇒|\\||\\b(?:is|ist|was|war|lautet)\\b)[ \\t]{0,9}[*_\`"']{0,4}[ \\t]{0,9}`, 'giu');
const PASS_LABEL = labelled(PASS), TOKEN_LABEL = labelled(TOKEN), PHRASE_LABEL = labelled(PHRASE), SHORT_LABEL = labelled('(?<![\\p{L}]|(?:boarding|ski|bus|day|season|mountain|rail)[ -])(?:pass|pin)');
// Without a mark between them, the next word has to look like a password: "Password hunter2", but not "password reset page".
const NEXT = new RegExp(`(?:${PASS}|(?<![\\p{L}])(?:pass|pin|token))${AFTER}[*_\`"')\\]]{0,4}[ \\t]{1,9}(?:[-–—][ \\t]{1,9})?[*_\`"']{0,4}(?=[^\\s|])`, 'giu');
// "changed the password to hunter2", "password set to hunter", "Passwort geändert auf hunter2".
const MADE = '(?:chang|set|reset|updat|switch|ge(?:ä|ae)ndert|(?:ä|ae)nder|gesetzt|setz)\\p{L}{0,4}';
const CHANGED = [
  new RegExp(`(?<!\\p{L})${MADE}[ \\t][^\\n.:]{0,30}?${PASS}${AFTER}[^\\n.:]{0,30}?[ \\t](?:to|auf|zu)[ \\t]{1,9}[*_\`"']{0,4}(?=\\S)`, 'giu'),
  new RegExp(`${PASS}${AFTER}[^\\n.:]{0,30}?[ \\t]${MADE}[ \\t]{1,9}(?:to|auf|zu)[ \\t]{1,9}[*_\`"']{0,4}(?=\\S)`, 'giu'),
];
// "Password – hunter" and "Password `hunter`".
const DASHED = new RegExp(`${PASS}${AFTER}[*_"')\\]]{0,4}(?:[ \\t]{0,9}[–—]|[ \\t]{1,9}-(?=[ \\t]))[ \\t]{0,9}[*_\`"']{0,4}(?=\\S)`, 'giu');
const MARKED = new RegExp(`${PASS}${AFTER}[*_"')\\]]{0,4}[ \\t]{0,9}\`([^\`\\n]{1,200})\``, 'giu');
const PIN = /(?<![\p{L}])(?:PIN|PUK|CVV|CVC|TAN)(?![\p{L}])[^\n\d]{0,15}(\d{3,10})(?!\d)/gu;
const CODE = '(?:(?:pin|puk|cvv|cvc)(?:[ -]?(?:code|number|no\\.?|nummer))?|(?:door|gate|alarm|entry|unlock|security|verification|access|sms|login|one-time|t(?:ü|ue)r)[ -]?code|geheimzahl)';
const SAFE = /(?<!\p{L})code[ \t](?:for|of|to|für|vom|von|zum|zur)[ \t][^\n\d:]{1,30}:[ \t]{0,5}(\d{4,10})(?!\d)/giu;
const PINS = [
  new RegExp(`(?<![\\p{L}])${CODE}(?:['’]s)?[*_\`"']{0,4}[ \\t]{0,5}(?:(?::|=|->|→|\\||\\b(?:is|ist|was|war|lautet)\\b)[ \\t]{0,5}(?:now[ \\t]|jetzt[ \\t])?)[*_\`"']{0,4}(\\d(?:[ -]?\\d){2,9})(?!\\d)`, 'giu'),
  // "pin 2026 goals" is about a year.
  new RegExp(`(?<![\\p{L}])${CODE}[ \\t]{1,5}[*_\`"']{0,4}(?!(?:19|20)\\d\\d[ \\t]+\\p{L})(\\d{4,10})(?!\\d)`, 'giu'),
  /(?<!\p{L})(?:cvv|cvc)[ \t]{1,5}(\d{3,4})(?!\d)/giu,
  new RegExp(`(?<![\\p{L}])${CODE}[ \\t](?:for|of|to|on|für|zum|zur)[ \\t][^\\n\\d]{1,30}[ \\t:=](\\d{4,10})(?!\\d)`, 'giu'),
];
const PROSE = /^(?:in|on|at|the|a|an|not|no|never|only|stored|saved|kept|written|required|needed|wrong|reset|changed|shared|expired|incorrect|invalid|managed|sent|set|missing|lost|forgotten|too|very|under|with|to|of|im|in der|nicht|gespeichert|always|falsch|beim|abgelaufen|siehe|see)(?=[\s.,;!?]|$)/i;
// What stands before the words of a line: a quote, a callout, a heading or a list.
const LEAD = '[ \\t]*(?:>[ \\t]{0,4}){0,9}(?:\\[![^\\]\\n]{1,20}\\][+-]?[ \\t]*)?(?:#{1,6}[ \\t]+|[-*+][ \\t]+|\\d{1,3}[.)][ \\t]+)?(?:\\[[ x]\\][ \\t]*)?';
const LABEL_LINE = new RegExp(`^${LEAD}(?:\\*\\*)?(?:[^\\n:|]{0,40}(?:${PASS}|(?<![\\p{L}])(?:api[ _-]?keys?|tokens?))(?![\\p{L}])[^\\n:|]{0,30}|(?:pass|pin|puk)):?\\**[ \\t]*$`, 'iu');
const PHRASE_LINE = /^[ \t]*(?:#{1,6}[ \t]|[-*+][ \t]|\*\*)?[^\n:|]{0,40}\b(?:mnemonic|seed)s?\b[^\n:|]{0,30}:?\**[ \t]*$/i;
const KEY_COLUMN = new RegExp(`^[\\s*_\`>]*(?:[^|]{0,30}[ /&+,])?(?:${PASS}|${TOKEN}|PIN|pass)[\\s*_\`]*(?:\\([^)]{0,30}\\)|[/&+,][^|]{0,30})?[\\s*_\`]*$`, 'iu');
const CODE_LINE = /^[ \t]*(?:>[ \t]{0,4}){0,9}(?:[-*+]|\d+[.)])?[ \t]*(?:\[[ x]\])?[ \t]*[`"']?([A-Za-z0-9]{3,8}(?:[- ][A-Za-z0-9]{3,8}){1,7})[`"']?[ \t]*$/;
// "login: ada / hunter2" is how many people note a password.
const LOGIN = /^[ \t]*(?:[-*+>][ \t]+){0,3}[*_]{0,2}(?:log-?in|sign-?in|user(?:[ -]?name)?|account|creds?|credentials|wi-?fi|wlan|zug(?:ang(?:sdaten)?|(?:ä|ae)nge)|benutzer(?:name)?|nutzer(?:name)?|anmeldung|konto)(?![\p{L}\d])[^\n/|:=]{0,40}([:=]?)/iu;
const PAIR = /^[ \t]*(?:[-*+>][ \t]+){0,3}[*_]{0,2}(?:log-?in|creds?|credentials|wi-?fi|wlan|zug(?:ang(?:sdaten)?|(?:ä|ae)nge))(?![\p{L}\d])/iu, EMAIL = /^[^\s@]+@[^\s@]+\.\p{L}+$/u;
// "Netflix: ada@example.org / hunter".
const AFTER_EMAIL = /[^\s@:]{1,64}@[^\s@/|]{1,100}\.\p{L}{2,20}(?:[ \t]{0,5}[/|:][ \t]{0,5}|[ \t]{1,5}[-–—][ \t]{1,5}|[ \t]{1,5})(\S{1,100})[ \t]*$/u;
const mixed = (s: string) => /\d/.test(s) && /\p{L}/u.test(s);
/** Looks like a password: letters with digits, or a sign inside a word. */
const strange = (s: string) => s.length > 3 && (mixed(s) || /[\p{L}\d][@#$%^&*+=~!_][\p{L}\d]/u.test(s));
/** One word, which may end the sentence. */
const single = (s: string) => /^\S+$/.test(s.trim());

/** The words of a wallet: twelve or more, all short and in small letters. */
const phrase = (text: string) => { const all = text.replace(/\b\d{1,2}[.)]\s?|,/g, ' ').trim().split(/\s+/); return [12, 15, 18, 21, 24].includes(all.length) && all.every(w => /^[a-z]{3,8}$/.test(w)); };

/** Readable parts, as in a file name or a web address, are not a key. */
function random(run: string) {
  if (!/\d/.test(run) || !/[A-Za-z]/.test(run) || (run.length < 40 && (!/[a-z]/.test(run) || !/[A-Z]/.test(run)))) return false;
  const pieces = run.split(/[-_+=]+/).filter(Boolean), plain = pieces.filter(piece => /^(?:[A-Z]?[a-z]+|[A-Z]+|\d{1,4})$/.test(piece)).join('').length;
  return plain < run.length / 2;
}

interface Plain { text: string; /** Where a character stands in the original. */ at(i: number): number }
const SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, BLANK = /[\u115f\u1160\u2800\u3164\uffa0\ue000-\uf8ff\ufffc]/, GONE = new RegExp(`[${UNSEEN}\ue000-\uf8ff\ufffc]`, 'u'), MARK = /\p{M}/u;
const ODD = new RegExp(`(?![\\t\\n\\r])[${UNSEEN}\\ue000-\\uf8ff\\ufffc\\p{M}\\uff01-\\uff5e]`, 'u'), TWICE = new RegExp(`${BLANK.source}|\\p{M}`, 'u');

/**
 * A key with something in it that does not show, or in full-width letters, is still a key. What looks blank may stand
 * between two words or inside one, and a mark may belong to its letter or not. Then the text is read both ways.
 */
function plainly(original: string): Plain[] {
  // Other spaces and line ends work the same, and keep their place.
  const text = original.replace(SPACES, ' ').replace(/[\u2028\u2029\u0085\v\f]|\r(?!\n)/g, '\n');
  if (!ODD.test(text)) return [{ text, at: i => i }];
  return TWICE.test(text) ? [stripped(text, false), stripped(text, true)] : [stripped(text, true)];
}

function stripped(text: string, all: boolean): Plain {
  const map: number[] = [];
  const out: string[] = [];
  let i = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!, at = i;
    i += char.length;
    if (code < 127 && (code > 31 || code === 9 || code === 10 || code === 13)) { map.push(at); out.push(char); continue; }
    if (!all && BLANK.test(char)) { map.push(at); out.push(' '); continue; }
    if (MARK.test(char)) {
      const letter = !all && out.length ? (out.at(-1)! + char).normalize('NFC') : '';
      if (letter.length === 1) out[out.length - 1] = letter;
      continue;
    }
    if (GONE.test(char)) continue;
    const put = code >= 0xff01 && code <= 0xff5e ? String.fromCharCode(code - 0xfee0) : char;
    for (let k = 0; k < put.length; k++) { map.push(at + k); out.push(put[k]!); }
  }
  return { text: out.join(''), at: n => n < map.length ? map[n]! : text.length };
}

type Add = (start: number, value: string) => void;
/**
 * Looks at what stands after a label. `size` says how much of it is a secret, and sees only the start of a long line.
 * What was found is not looked at again, so many labels in one line cost no more than one.
 */
function after(text: string, label: RegExp, add: Add, size: (value: string, is: boolean, label: string, before: string) => number) {
  let covered = 0, line = -1, table = false;
  for (const m of text.matchAll(label)) {
    const start = m.index + m[0].length;
    if (start < covered || start >= text.length) continue;
    if (start > line) { line = text.indexOf('\n', start); if (line < 0) line = text.length; table = /^\s*\|/.test(text.slice(text.lastIndexOf('\n', start - 1) + 1, start).slice(0, 200)); }
    const view = text.slice(start, Math.min(line, start + 400)), bar = view.search(table ? /\|/ : /\s\|/), value = bar < 0 ? view : view.slice(0, bar);
    if (!/^\S/.test(value)) continue;
    const got = size(value, /\b(?:is|ist|was|war|lautet)[ \t]*[*_`"']*[ \t]*$/i.test(m[0]), m[0], text[m.index - 1] ?? '');
    if (!got) continue;
    let end = got < value.length ? start + got : bar < 0 ? line : start + bar;
    // A long word was only seen in part.
    if (got === 400) while (end < line && /\S/.test(text[end]!)) end++;
    add(start, text.slice(start, end));
    covered = end;
  }
}

function keyRanges(text: string) {
  const found: Range[] = [];
  const add = (start: number, value: string) => { const size = value.trimEnd().length; if (size) found.push([start, start + size]); };
  for (const shape of KNOWN) for (const m of text.matchAll(shape)) add(m.index, m[0]);
  for (const shape of VALUE_AFTER) for (const m of text.matchAll(shape)) { const value = m[1] ?? m[2]!; add(m.index + m[0].lastIndexOf(value), value); }
  after(text, PASS_LABEL, add, (value, is, label) => {
    if ((is || /^(?:see|siehe|always)\s/i.test(value)) && PROSE.test(value) && !value.split(/\s+/).some(word => word.length > 4 && mixed(word) && !/^1password/i.test(word))) return 0;
    // "Change my password for the bank on Friday: use the app".
    if (!is && /[ \t](?:for|für)[ \t]/i.test(label) && /^(?:use|ask|open|call|click)\s+(?:the|my|it)\b/i.test(value) && !value.split(/\s+/).some(strange)) return 0;
    const end = is ? value.search(/[.!?](?:\s|$)/) : -1;
    return end < 0 ? Infinity : end;
  });
  const word = (value: string) => { const first = /^\S+/.exec(value)![0]; return single(value) || strange(first) ? first.replace(/(?:[.,;:]|[*_`"']+)+$/, '').length : 0; };
  for (const shape of [...CHANGED, DASHED]) after(text, shape, add, word);
  for (const m of text.matchAll(MARKED)) add(m.index + m[0].length - 1 - m[1]!.length, m[1]!);
  after(text, TOKEN_LABEL, add, (value, is, label, before) => {
    const first = /^\S+/.exec(value)![0], size = first.length, alone = value.trim() === first;
    // "Turkey" and "monkey" end in key, "stripeKey" does too.
    const joined = /\p{L}/u.test(before) && !/^(?:Key|KEY|token|secret)/.test(label.trim()) && !/^(?:api|access|auth|secret|client)/i.test(label.trim());
    if (/^\d+[.,;]?$/.test(first)) return !joined && size >= 4 && !/s\W*$/i.test(label.replace(/(?:\b(?:is|ist|was|war|lautet)\b|[:=|]).*$/i, '')) ? size : 0;
    if (/\d/.test(first)) return size >= 4 ? size : 0;
    return size >= 6 && !joined && (/[a-z][A-Z]|[^\p{L}\d.,;:!?)]/u.test(first) || alone) ? size : 0;
  });
  after(text, PHRASE_LABEL, add, value => phrase(value.replace(/[.!?"'`*]+\s*$/, '')) ? Infinity : (first => first.length > 3 && /[\d_@#$%^&*+=~]/.test(first) ? first.length : 0)(/^\S+/.exec(value)![0]));
  // A mountain pass and a boarding pass have a colon after them too, so a plain sentence stays.
  after(text, SHORT_LABEL, add, (value, is, label) => {
    const first = /^\S+/.exec(value)![0], odd = first.length > 3 && /[\d_@#$%^&*+=~]/.test(first);
    return odd || (!is && !/\|/.test(label) && !/^pin/i.test(label) && first.length > 2 && (value.trim() === first || /\d/.test(value))) ? is ? first.length : Infinity : 0;
  });
  after(text, NEXT, add, (value, _, label) => {
    const first = /^\S+/.exec(value)![0].replace(/[.,;:!?)"'`*]+$/, ''), short = /^(?:pass|pin)\s/i.test(label);
    if (/^[\d.,]+$/.test(first)) return !short && first.length >= (/^token/i.test(label) ? 5 : 4) ? first.length : 0;
    return first.length > 4 && (short ? mixed(first) || /[_@#$%^&*+=~]/.test(first) : /[\d_@#$%^&*+=~-]|[a-z][A-Z]/.test(first)) ? /^\S+/.exec(value)![0].replace(/[.,;:]+$/, '').length : 0;
  });
  for (const shape of [PIN, SAFE, ...PINS]) for (const m of text.matchAll(shape)) add(m.index + m[0].length - m[1]!.length, m[1]!);
  for (const m of text.matchAll(/[A-Za-z0-9_+=-]{24,}/g)) if (random(m[0])) add(m.index, m[0]);
  lines(text, add);
  return found.sort((a, b) => a[0] - b[0]);
}

/** The cells of a row, with bars, bars behind a backslash or tabs between them, and where each one starts. */
function cellsOf(line: string, tab: boolean) {
  const cells: { at: number; text: string }[] = [];
  let from = 0;
  for (let i = 0; i <= line.length; i++) if (i === line.length || (tab ? line[i] === '\t' : line[i] === '|' && line[i - 1] !== '\\')) { cells.push({ at: from, text: line.slice(from, i) }); from = i + 1; }
  return cells;
}

/** Lists under a label, columns under a heading, and codes that stand in a group. */
function lines(text: string, add: Add) {
  let at = 0, under = 0, only = false, pairs = false, block = false, columns: number[] = [], tab = false, codes: [number, string][] = [], said: [number, string][] = [];
  const group = () => { if (codes.length >= 3) for (const [start, value] of codes) add(start, value); codes = []; };
  for (const row of text.split('\n')) {
    const start = at, line = row.endsWith('\r') ? row.slice(0, -1) : row;
    at += row.length + 1;
    // "password: |" in properties: the value is what stands further in below it.
    if (block) { if (/^[ \t]+\S/.test(line)) { add(start + /^[ \t]+/.exec(line)![0].length, line.trim()); continue; } if (line.trim()) block = false; }
    if (line.length < 200 && BLOCK.test(line)) { block = true; continue; }
    const login = afterLogin(line);
    if (login) add(start + line.length - login.length, login);
    const code = line.length < 120 ? CODE_LINE.exec(line) : null;
    if (code && mixed(code[1]!)) codes.push([start + line.indexOf(code[1]!), code[1]!]); else if (line.trim()) group();
    // Not every table has bars at its ends.
    const bars = /^\s*(?:>\s?){0,9}\|/.test(line) || (line.length < 2000 && line.includes('|'));
    if (columns.length ? tab ? line.includes('\t') : bars : bars || (line.length < 2000 && line.includes('\t'))) {
      const tabs: boolean = columns.length ? tab : !bars, cells = cellsOf(line, tabs);
      if (!columns.length) {
        // A table of test results has a column "Pass" too. Looked up once, because a line can have very many cells.
        const results = /\bfail/i.test(line);
        columns = cells.flatMap(({ text: cell }, i) => cell.length < 60 && KEY_COLUMN.test(cell) && !(/^\s*pass\s*$/i.test(cell) && results) ? [i] : []);
        tab = tabs;
        if (columns.length || /^\s*(?:>\s?){0,9}\|/.test(line)) continue;
      } else {
        for (const column of columns) { const cell = cells[column]; if (!cell) break; if (cell.text.trim() && !/^[\s:-]+$/.test(cell.text)) add(start + cell.at + cell.text.length - cell.text.trimStart().length, cell.text.trim()); }
        continue;
      }
    } else columns = [];
    if (line.length < 100 && LABEL_LINE.test(line)) { under = 30; only = false; said = []; pairs = /[:#]/.test(line) || line.trim().split(/\s+/).length < 4; continue; }
    if (line.length < 100 && !under && PHRASE_LINE.test(line)) { under = 4; only = true; said = []; continue; }
    if (!under || !line.trim() || line.length > 400 || /^\s*(?:```|~~~)/.test(line)) continue;
    const item = line.replace(ITEM, ''), words = item.replace(/\s\([^)]*\)\s*$/, '').trim().split(/\s+/), pair = pairs && !only ? PAIRED.exec(item) : null;
    // The words of a wallet can go on in the next line.
    if (words.every(word => /^[a-z]{3,8}$/.test(word)) && words.length > 1) { said.push([start + line.length - item.length, item]); if (phrase(said.map(([, part]) => part).join(' '))) for (const [from, part] of said) add(from, part); } else said = [];
    const value = pair && (single(pair[1]!) || pair[1]!.split(/\s+/).some(strange)) ? pair[1]! : '';
    const secret = !only && ((words.length === 1 && words[0]!.length >= 4 && !/^[\p{L}]+[.:]$/u.test(words[0]!)) || (code && /\d/.test(code[1]!)));
    if (value) { add(start + line.length - value.length, value); under--; }
    else if (secret || phrase(item)) { add(start + line.length - item.length, item); under--; }
    // One line without a password does not end a list of them.
    else if (pair || said.length) under--; else under = 0;
  }
  group();
}
const BLOCK = new RegExp(`${PASS}["']?[ \\t]{0,9}:[ \\t]{0,9}[|>][+-]?\\d?[ \\t]*$`, 'iu'), ITEM = new RegExp(`^${LEAD}`, 'u');
const PAIRED = /^[^\n:=|/]{1,60}?(?:[ \t]*[:=][ \t]*|[ \t]+[-–—/|][ \t]+)(\S.{0,200})$/u;

/** What stands after the name in a line such as "login: ada / hunter2", if it has a digit or a sign. After a clear label also a plain word. */
function afterLogin(line: string): string {
  const view = line.slice(0, 400), label = LOGIN.exec(view);
  if (!label) {
    const email = line.length < 400 && line.includes('@') ? AFTER_EMAIL.exec(line) : null;
    return email && !EMAIL.test(email[1]!) && (/[/|:][ \t]*$/.test(line.slice(0, line.lastIndexOf(email[1]!))) || strange(email[1]!)) ? email[1]! : '';
  }
  const from = label[0].length + /^[*_]{0,2}[ \t]*(?:https?:\/\/\S*)?/i.exec(view.slice(label[0].length))![0].length, sure = !!label[1] && PAIR.test(view);
  for (const { index } of view.matchAll(label[1] ? /[/|]|:(?=\S)/g : /(?<=\s)[/|](?=\s)/g)) {
    if (index < from) continue;
    const start = index + 1, rest = view.slice(start), part = rest.split(/[/|]/)[0]!;
    const secret = part.split(/\s+/).some(word => word.length > 3 && !EMAIL.test(word) && (mixed(word) || /[_@#$%^&*+=~!]./.test(word) || (!!label[1] && /\d{4}|\p{L}-\p{L}/u.test(word))));
    if (secret || (sure && line.length < 400 && single(rest) && !rest.includes('/') && rest.trim().length > 3 && !EMAIL.test(rest.trim()))) return line.slice(start).trimStart();
  }
  // Without a bar: "wifi: hunter22" and "creds: ada hunter22".
  if (sure) for (const word of view.slice(from).matchAll(/\S+/g)) if (word[0].length > 5 && mixed(word[0]) && !EMAIL.test(word[0])) return line.slice(from + word.index);
  return '';
}

/** Replaces every likely key. This is the one list of keys, for shared memory too. Nothing else in Crosscheck gets to see the text before this. */
export function hideKeys(text: string): { text: string; keys: number } {
  const ranges = plainly(text).flatMap(plain => keyRanges(plain.text).map(([a, b]): Range => [plain.at(a), plain.at(b)])).sort((a, b) => a[0] - b[0]);
  let out = '', from = 0, keys = 0;
  for (const [start, stop] of ranges) {
    if (stop <= from) continue;
    if (start > from || !keys) { out += text.slice(from, start) + HIDDEN; keys++; }
    from = stop;
  }
  return { text: out + text.slice(from), keys };
}

export type Detail = 'email address' | 'postal address' | 'phone number' | 'ID number' | 'bank details' | 'card number' | 'date of birth' | 'health details' | 'profile of a person' | 'possible password';

const digits = (s: string) => s.replace(/\D/g, '');
function luhn(s: string) {
  let sum = 0;
  [...s].reverse().forEach((d, i) => { const n = Number(d) * (i % 2 ? 2 : 1); sum += n > 9 ? n - 9 : n; });
  return sum % 10 === 0;
}
function iban(s: string) {
  const clean = s.replace(/[ -]/g, '').toUpperCase();
  if (clean.length < 15 || clean.length > 34) return false;
  let rest = 0;
  for (const char of clean.slice(4) + clean.slice(0, 4)) for (const d of String(parseInt(char, 36))) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}
const some = (text: string, shape: RegExp, ok: (m: RegExpMatchArray) => boolean = () => true) => { for (const m of text.matchAll(shape)) if (ok(m)) return true; return false; };

const DATE = '(?:\\d{1,2}[./-]\\d{1,2}[./-]?(?:\\d{2,4})?|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\.? \\p{L}{3,9}|\\p{L}{3,9} \\d{1,2})';
const BORN = new RegExp(`(?<!\\p{L})(?:date of birth|dob|birthday|birth date|born(?: on)?|geboren(?: am)?|geburtsdatum|geburtstag)(?!\\p{L})[*\\s:]{1,5}${DATE}`, 'giu');
const FIELDS = /^[ \t]{0,9}(?:[-*+][ \t]{1,4})?\*{0,2}(?:birthday|born|age|address|home|phone|mobile|email|partner|spouse|wife|husband|children|kids|family|religion|salary|nationality|geburtstag|adresse|telefon|familie|kinder)\*{0,2}[ \t]{0,3}:\*{0,2}[ \t]{0,9}\S/gimu;
const HEALTH = [
  /(?<!\p{L})diagnos(?:is|e)(?!\p{L})\*{0,2}\s{0,3}[:=]\*{0,2}\s{0,9}\S/giu, /\b(?:was|were|been|got|am|i'm|he's|she's|is) diagnosed with\b/gi, /\bprescribed\b[^.\n]{0,40}\b\d+\s?(?:mg|mcg|ml)\b/gi,
  /(?<!\p{L})(?:medications?|medikamente?|blood type|blutgruppe)\*{0,2}\s{0,3}[:=]\*{0,2}\s{0,9}\S/giu, /\b\d+(?:[.,]\d+)?\s?(?:mg|mcg|µg)\b[^.\n]{0,25}(?:daily|a day|per day|every (?:morning|evening|night)|t(?:ä|ae)glich|am tag)/gi,
  /\bblood pressure\b[^.\n]{0,20}\d{2,3}\s?\/\s?\d{2,3}/gi, /\b(?:i am|i'm|is|am) allergic to\b/gi, /(?<!\p{L})bei mir wurde\b[^.\n]{0,60}diagnostiziert/giu,
];

// Whatever contains one of these is about passwords. The others count only where they stand as a label.
const STRONG = `(?:${PASS}s?|(?<!\\p{L})(?:creds|credentials?|zugangsdaten|anmeldedaten|logindaten|geheimzahl(?:en)?|zugangscodes?|(?:door|gate|alarm|entry|unlock|security|verification|access|login|pin|t(?:ü|ue)r)[ _-]?codes?))`;
const WEAK = '(?<!\\p{L})(?:log-?ins?|pins?|puk)', TELLS = `(?:${STRONG}|${WEAK})(?![\\p{L}])`, WITH = '(?:[ \\t](?:data|details|daten|info))?';
const TELL = new RegExp(TELLS, 'giu'), IN_NAME = new RegExp(`${STRONG}(?![\\p{L}])|^(?:my |meine? )?(?:log-?ins?|pins?)${WITH}$|(?<!\\p{L})log-?ins$`, 'iu');
const OWN = '(?:(?:my|the|card|bank|sim|phone|door|meine?|die|der)[ \\t]){0,2}';
const LABELS = [
  // A heading, and a short line of its own.
  new RegExp(`^[ \\t]*(?:>[ \\t]{0,4}){0,9}(?:\\[![^\\]\\n]{1,20}\\][+-]?[ \\t]*|#{1,6}[ \\t]+)(?:[^\\n]{0,80}?${STRONG}(?![\\p{L}])|(?:[\\p{L}\\d-]{1,30}[ \\t]){0,2}${WEAK}${WITH}(?:[ \\t](?:for|für|zum|zur|of)[ \\t][^\\n]{0,60})?[\\s:*]*$)`, 'iu'),
  new RegExp(`^${LEAD}[*_]{0,3}(?!(?:change|reset|update|forg[eo]t|renew|check|need|new|rotate)[ \\t])(?:[\\p{L}\\d'’.-]{1,30}[ \\t]){0,3}${TELLS}${WITH}[*_]{0,3}[ \\t]*(?:\\([^)\\n]{0,40}\\))?[ \\t]*$`, 'iu'),
  // Before a colon or a dash.
  new RegExp(`${STRONG}(?:_[\\p{L}\\d_]{1,30}|\\d{1,3})?(?![\\p{L}])[*_\`"'”)\\]]{0,4}[ \\t]{0,5}(?:\\([^)\\n]{0,60}\\)[ \\t]{0,5}|(?:for|of|to|at|from|für|zum|zur|vom|von|ab|jetzt|now)(?![\\p{L}])[^\\n:=|]{0,40}?)?(?::|=|→|⇒|[–—]|[ \\t]-[ \\t])`, 'iu'),
  new RegExp(`^${LEAD}[*_]{0,3}(?:(?:[\\p{L}\\d'’.-]{1,30}[ \\t]){0,2}log-?ins?|${OWN}pins?|${OWN}puk)${WITH}(?![\\p{L}])[^\\n:=|]{0,30}(?::|=|→|[–—]|[ \\t]-[ \\t])`, 'iu'),
  // In bold or in quotes.
  new RegExp(`(?<![\\p{L}\\d_])[*_"'\`“„«=]{1,3}(?:[\\p{L}\\d-]{1,30}[ -]){0,2}${TELLS}:?[*_"'\`”“»=]{1,3}(?![\\p{L}\\d_])`, 'iu'),
];
const COLUMN = new RegExp(`^[\\s*_\`>]*(?:[^|\\t]{0,30}[ /&+,(])?${TELLS}[^|\\t]{0,20}$`, 'iu');
const SHOWS = /\[hidden\]/g;

// The second net only leaves a note out, so it may be wrong more often than the list of keys.
const WALLET = '(?<!\\p{L})(?:(?:seed|wallet|recovery|mnemonic|backup)[ _-]?(?:words?|phrases?)|mnemonics?|wiederherstellungsw(?:ö|oe?)rter)', ANSWER = '(?<!\\p{L})(?:(?:security|secret)[ _-]questions?|sicherheitsfragen?)';
const MORE = new RegExp(`(?:${TELLS}|${WALLET}|${ANSWER}|(?<!\\p{L})(?:wallets?|seeds?))(?![\\p{L}])`, 'giu');
const IN_NAME_TOO = new RegExp(`(?:${WALLET}|${ANSWER})(?![\\p{L}])`, 'iu');
// What a line is about, if one of these follows: "Password reset page", "Password is required".
const SUBJECT = '(?:resets?|managers?|rules?|polic(?:y|ies)|pages?|fields?|flows?|habits?|hygiene|tips|cryptography|concepts?|ideas|figures|expires?|changes?|last|richtlinien?|vergessen)(?!\\p{L})', STATE = '(?:required|needed|wrong|incorrect|expired|changed|reset|saved|stored|missing|falsch|abgelaufen|gespeichert|beim)(?!\\p{L})';
// "Password heronlake", "Password? heronlake", "[Password](heronlake)".
const STARTS = new RegExp(`^${LEAD}[*_\\["'\`“„«(]{0,4}${TELLS}(?![ _-]${SUBJECT})`, 'iu'), SHORT = 6;
// "The password for the shop is only heronlake", also in the middle of a long line.
const IS = new RegExp(`${PASS}(?![\\p{L}])[*_"'\`”)\\]]{0,4}(?:[ \\t](?:for|of|to|at|für|zum|zur|vom|von)[ \\t][^\\n.:]{1,40}?)?[ \\t]{1,9}(?:is|are|was|ist|sind|war|lautet)(?![\\p{L}])(?![ \\t]${STATE})`, 'iu');
const LOGIN_PASS = /(?<!\p{L})log-?in(?!\p{L})[^\n]{0,60}?[ \t,;/]pass[ \t]{1,9}\S{1,100}[ \t]*$/iu;
const LABEL_TOO = [
  new RegExp(`(?:${WALLET}|${ANSWER})(?![\\p{L}])[*_"'\`”)\\]]{0,4}[ \\t]{0,5}(?:\\([^)\\n]{0,40}\\)[ \\t]{0,5})?(?::|=|\\?|→|[–—]|[ \\t]-[ \\t]|$)`, 'iu'),
  new RegExp(`^[ \\t]*(?:>[ \\t]{0,4}){0,9}(?:\\[![^\\]\\n]{1,20}\\][+-]?[ \\t]*|#{1,6}[ \\t]+)[^\\n]{0,80}?(?:${WALLET}|${ANSWER})(?![\\p{L}])`, 'iu'),
  new RegExp(`^${LEAD}[*_]{0,3}(?:[\\p{L}\\d'’.-]{1,30}[ \\t]){0,2}wallets?[*_]{0,3}[ \\t]*:?[*_]{0,3}[ \\t]*$`, 'iu'),
];
// Twelve words or more, as a wallet has them. A text in small letters looks the same, so only after one of these words.
const TWELVE = /(?<!\p{L})(?:wallets?|seeds?)(?!\p{L})[^\n:=]{0,40}[:=][ \t]{0,9}(?:(?:\d{1,2}[.)][ \t]?)?[a-z]{3,8}[ \t,;]{1,3}){11}(?:\d{1,2}[.)][ \t]?)?[a-z]{3,8}(?!\p{L})/iu;
const named = (name: string) => [IN_NAME, IN_NAME_TOO].some(shape => shape.test(name.replace(/_/g, ' ')));
function mayTell(line: string) {
  const start = line.slice(0, 600);
  return (line.length < 200 && STARTS.test(line) && line.replace(ITEM, '').trim().split(/\s+/).length <= SHORT) || IS.test(line) || LOGIN_PASS.test(line) || TWELVE.test(line) || LABEL_TOO.some(label => label.test(start));
}

/** Whether a line that names a password does so as a label, or next to something with letters and digits. */
function tells(line: string) {
  const start = line.slice(0, 600);
  if (LABELS.some(label => label.test(start))) return true;
  if (line.length < 2000 && /[|\t]/.test(line) && line.split(/[|\t]/).some(cell => cell.length < 60 && COLUMN.test(cell))) return true;
  let seen = 0;
  for (const m of line.matchAll(TELL)) {
    if (m.index + m[0].length <= seen) continue;
    const from = Math.max(seen, m.index - 80), to = seen = m.index + m[0].length + 80;
    for (const { 0: word } of line.slice(from, to).matchAll(/\S+/g)) {
      const bare = word.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
      // A time, a measure and an address are not one.
      if (strange(bare) && !/^\d+[a-z]{1,3}$|^https?:|@.*\.|^1password/i.test(bare) && !new RegExp(TELLS, 'iu').test(bare)) return true;
    }
  }
  return false;
}

export interface Warnings {
  /** Why the note starts left out. Empty if nothing speaks against it. */
  details: Detail[];
  /** The whole lines of `text` that may hold a password, as for slice, in order. For the screen only, never for an AI. */
  passwordLines?: { from: number; to: number }[];
  /** The word stands in the name of the note, its folder or one of its properties. */
  passwordPlace?: true;
}

/**
 * Everything that makes a note start left out, from its path and its whole text with the keys hidden.
 * A place where a key was hidden is a sign too, because next to it there may be one that was missed.
 */
export function warnings(path: string, text: string): Warnings {
  const found = new Set<Detail>(), marked = new Map<number, number>(), name = path.split('/').at(-1)!.replace(/\.md$/i, '');
  for (const plain of plainly(`${name}\n${text}`)) for (const detail of details(plain.text)) found.add(detail);
  let place = path.replace(/\.md$/i, '').split('/').some(part => hideKeys(part).keys > 0 || part.includes(HIDDEN) || plainly(part).some(plain => named(plain.text)));
  // A text with other line ends can be one long line here, so a line is looked up only once.
  let last = -1, first = 0;
  const mark = (at: number) => { if (at >= first && at <= last) return; const from = text.lastIndexOf('\n', at - 1) + 1, end = text.indexOf('\n', at), to = end < 0 ? text.length : end; first = from; last = to; if (at >= 0) marked.set(from, text[to - 1] === '\r' && to > from ? to - 1 : to); };
  let known = -1;
  for (const m of text.matchAll(SHOWS)) if (m.index > known) { mark(m.index); known = text.indexOf('\n', m.index); if (known < 0) break; }
  for (const plain of plainly(text)) {
    let end = -1;
    for (const m of plain.text.matchAll(MORE)) {
      if (m.index < end) continue;
      const from = plain.text.lastIndexOf('\n', m.index) + 1, stop = plain.text.indexOf('\n', m.index);
      end = stop < 0 ? plain.text.length : stop;
      const line = plain.text.slice(from, end).replace(/\r$/, '');
      if (tells(line) || mayTell(line)) mark(plain.at(m.index));
    }
  }
  for (const plain of plainly(opening(text) ?? '')) for (const [, key] of plain.text.matchAll(/^[ \t]{0,9}(?:- )?["']?([^\s:"'][^:\n]{0,60}):/gm)) if (named(key!)) place = true;
  if (marked.size || place) found.add('possible password');
  return { details: [...found], ...(marked.size && { passwordLines: [...marked].sort((a, b) => a[0] - b[0]).map(([from, to]) => ({ from, to })) }), ...(place && { passwordPlace: true as const }) };
}

/** The same reasons for a text without a path, such as a name and a note together. */
/** Whether any part of a path, a folder above it too, holds a key or a personal detail. Such a name is not sent or shown to an AI. */
export const namedDetail = (path: string) => path.split('/').some(part => hideKeys(part).keys > 0 || warnings(part, '').details.length > 0);
export const personalDetails = (text: string): Detail[] => warnings('', text).details;

function details(text: string): Set<Detail> {
  const found = new Set<Detail>();
  if (some(text, /[\p{L}\d._%+-]{1,64}@[\p{L}\d-]{1,63}(?:\.[\p{L}\d-]{1,63}){0,5}\.\p{L}{2,20}/gu)) found.add('email address');
  if (some(text, /(?<![\w./:-])\+\d{1,3}(?:[ ./()-]{0,3}\d){7,13}(?![\d-])/g) || some(text, /(?<![\w.,/:+-])\(?0\d{2,5}\)?(?:[ /-]{1,3}\d{2,8}){1,5}(?![\w-])/g, m => { const n = digits(m[0]).length; return n >= 8 && n <= 13; })
    || some(text, /(?<![\w.,/:+-])(?:\(\d{3}\) ?|\d{3}[-. ])\d{3}[-. ]\d{4}(?![\w-])/g)
    || some(text, /(?<!\p{L})(?:phone|tel(?:efon)?|mobile|cell|handy|whatsapp)(?!\p{L})[.*\s:]{1,5}([\d +/()-]{6,20})/giu, m => digits(m[1]!).length >= 6)) found.add('phone number');
  if (some(text, /(?<!\p{L})\p{Lu}[\p{L}-]{0,40}(?:weg|stra(?:ß|ss)e|str\.|platz|allee|gasse|damm|ufer|ring)\s{1,3}\d{1,4}\s?[a-z]?(?![\p{L}\d])/gu) || some(text, /(?<!\p{L})\p{Lu}[\p{L}-]{1,40}\s{1,3}(?:Weg|Stra(?:ß|ss)e|Str\.|Platz|Allee|Ring)\s{1,3}\d{1,4}(?!\d)/gu)
    || some(text, /(?<![\d.,])\d{1,5}\s{1,3}(?:[NSEW]\.?\s{1,3})?(?:\p{Lu}[\p{L}'’-]{1,40}\s{1,3}){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Terrace)\b/gu)
    || some(text, /\bP\.? ?O\.? Box \d+/gi)) found.add('postal address');
  if (some(text, /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/g) || some(text, /(?<!\p{L})(?:passport|social security|ssn|id card|identity card|driver'?s licen[cs]e|national insurance|personalausweis|reisepass|steuer-?id|tax id|sozialversicherung\p{L}*|(?:health )?insurance)(?:[ -]?(?:number|no\.?|nr\.?|nummer|#))?\*{0,2}\s{0,3}[:=#]?\s{0,3}([A-Z0-9][A-Z0-9 -]{5,20})/giu, m => digits(m[1]!).length >= 5)) found.add('ID number');
  if (some(text, /(?<![A-Za-z0-9])[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]){11,30}(?![A-Za-z0-9])/g, m => iban(m[0]) || m[0].split(' ').some((_, i, all) => iban(all.slice(0, i + 1).join(''))))
    || some(text, /(?<!\p{L})(?:account|routing|konto|sort)[ -]?(?:number|no\.?|nr\.?|nummer|code)\*{0,2}\s{0,3}[:=#]?\s{0,3}([\d -]{6,24})/giu, m => digits(m[1]!).length >= 6)) found.add('bank details');
  if (some(text, /(?<![\w.,/-])[2-6]\d{3}(?:[ -]?\d){9,15}(?![\w-])/g, m => { const n = digits(m[0]); return n.length >= 13 && n.length <= 19 && luhn(n); })) found.add('card number');
  if (some(text, BORN)) found.add('date of birth');
  if (HEALTH.some(shape => some(text, shape))) found.add('health details');
  const fields = new Set([...text.matchAll(FIELDS)].map(m => m[0].split(':')[0]!.trim().toLowerCase())).size;
  if (fields >= 3 || (fields && /^(?:type|category|tags?)\s*:.*\b(?:person|people|contact|kontakt)\b/im.test(text.slice(0, 2000)))) found.add('profile of a person');
  return found;
}

/** Whether a text has characters that do not show. Scripts that need joiners to be written correctly do not count. */
export function unseen(text: string) {
  return invisible(text.replace(/[\t\r\n\u00a0\u2002-\u200a\u202f\u3000]/g, ' ').replace(/(?<=[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Gujarati}\p{M}])[\u200c\u200d]/gu, ''));
}

/** Something in what he typed that should not leave by accident. */
export const looksSecret = (text: string) => hideKeys(text).keys > 0 || warnings('', text).details.includes('possible password');
