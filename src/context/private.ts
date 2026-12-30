import { invisible } from '../agent-files/markdown';

/**
 * Finds what looks like a key or a personal detail. Both checks work on shapes and labels, so they can miss some, and
 * sometimes hide a word that was no key. A note can be written to slow them down, so nothing in a pattern may repeat
 * without a limit where another part could match the same characters.
 */
type Range = [number, number];
export const HIDDEN = '[hidden]';

const KNOWN = [
  /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|MESSAGE)[A-Z ]*-----(?:(?!-----END)[^])*(?:-----END [A-Z0-9 ]*-----)?/g,
  /\b(?:sk|pk|rk|pplx|xai|gsk|key|tok|whsec)[-_][A-Za-z0-9_-]{12,}/g,
  /\b(?:gh[pousr]_|github_pat_|glpat-|npm_|hf_|xox[a-z]-|ya29\.|SG\.|AGE-SECRET-KEY-|dop_v1_|shpat_)[A-Za-z0-9._-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){1,4}/g,
  /\botpauth:\/\/\S+/gi,
  /\b[a-f0-9]{32,}\b/gi,
];
const VALUE_AFTER = [/\b(?:bearer|basic)\s+([A-Za-z0-9._~+/=-]{12,})/gi, /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]{0,200}:([^\s/@]{1,300})@/gi];
// Whatever stands after these is a secret, also several words.
const PASS = '(?:pass(?:word|code|phrase)s?|pwd|passw(?:o|ö)rt(?:er)?|kennw(?:o|ö)rt(?:er)?|(?:wi-?fi|wlan)[ -]?(?:key|schl(?:ü|ue)ssel)|(?:recovery|backup|wiederherstellungs|rescue)[ -]?(?:codes?|keys?|phrases?|schl(?:ü|ue)ssel)|seed(?: phrase)?s?|mnemonic|private[ _-]?key)';
// These words have other meanings, so what follows has to look like a secret too.
const TOKEN = '(?:(?:access|auth|refresh|bot|api|client|app|license|licence|secret|encryption|signing)?[ _-]?(?:token|secret|key|schl(?:ü|ue)ssel)s?|zugangscode)';
const labelled = (label: string) => new RegExp(`(?<![\\p{L}])${label}(?![\\p{L}])[*_\`"')\\]]{0,4}[ \\t]{0,9}(?:\\([^)\\n]{0,60}\\)[ \\t]{0,9})?(?::|=|->|→|\\||\\bis\\b|\\bist\\b|\\blautet\\b)[ \\t]{0,9}[*_\`"']{0,4}[ \\t]{0,9}([^\\n|]+)`, 'giu');
const PASS_VALUE = labelled(PASS), TOKEN_VALUE = labelled(`[\\p{L}_-]{0,40}${TOKEN}`);
const PIN = /(?<![\p{L}])(?:PIN|PUK|CVV|CVC|TAN)(?![\p{L}])[^\n\d]{0,15}(\d{3,10})(?!\d)/gu;
const PROSE = /^(?:in|on|at|the|a|an|not|no|never|only|stored|saved|kept|written|required|needed|wrong|reset|changed|shared|too|very|under|with|to|of|im|in der|nicht|gespeichert)\s/i;
const LABEL_LINE = new RegExp(`^[ \\t]*(?:#{1,6}[ \\t]|[-*+][ \\t]|\\*\\*)?[^\\n:|]{0,40}(?<![\\p{L}])(?:${PASS}|api[ _-]?keys?|tokens?)(?![\\p{L}])[^\\n:|]{0,30}:?\\**[ \\t]*$`, 'iu');
const KEY_COLUMN = new RegExp(`^[\\s*]*(?:${PASS}|${TOKEN}|PIN)[\\s*]*$`, 'iu');
const CODE_LINE = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*(?:\[[ x]\])?[ \t]*[`"']?([A-Za-z0-9]{3,8}(?:[- ][A-Za-z0-9]{3,8}){1,7})[`"']?[ \t]*$/;
const mixed = (s: string) => /\d/.test(s) && /\p{L}/u.test(s);

/** Readable parts, as in a file name or a web address, are not a key. */
function random(run: string) {
  if (!/\d/.test(run) || !/[a-z]/.test(run) || !/[A-Z]/.test(run)) return false;
  const pieces = run.split(/[-_+=]+/).filter(Boolean), plain = pieces.filter(piece => /^(?:[A-Z]?[a-z]+|[A-Z]+|\d{1,4})$/.test(piece)).join('').length;
  return plain < run.length / 2;
}

/** A key with a zero-width space in it, or in full-width letters, is still a key. */
function plainly(text: string): { text: string; at(i: number): number } {
  if (!/[\p{Default_Ignorable_Code_Point}\p{Cf}\uff01-\uff5e]/u.test(text)) return { text, at: i => i };
  const map: number[] = [];
  let out = '', i = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!, wide = code >= 0xff01 && code <= 0xff5e;
    if (wide || !/[\p{Default_Ignorable_Code_Point}\p{Cf}]/u.test(char)) {
      for (let k = 0; k < char.length; k++) map.push(i + k);
      out += wide ? String.fromCharCode(code - 0xfee0) : char;
    }
    i += char.length;
  }
  return { text: out, at: n => n < map.length ? map[n]! : text.length };
}

function keyRanges(text: string) {
  const found: Range[] = [];
  const add = (start: number, value: string) => { const size = value.trimEnd().length; if (size) found.push([start, start + size]); };
  for (const shape of KNOWN) for (const m of text.matchAll(shape)) add(m.index, m[0]);
  for (const shape of VALUE_AFTER) for (const m of text.matchAll(shape)) add(m.index + m[0].lastIndexOf(m[1]!), m[1]!);
  for (const m of text.matchAll(PASS_VALUE)) {
    const value = m[1]!, is = /\b(?:is|ist)[ \t]*[*_`"']*[ \t]*$/i.test(m[0].slice(0, -value.length));
    if (is && PROSE.test(value)) continue;
    add(m.index + m[0].length - value.length, is ? value.replace(/[.!?](?:\s[^]*)?$/, '') : value);
  }
  for (const m of text.matchAll(TOKEN_VALUE)) {
    const rest = m[1]!, first = /^\S+/.exec(rest)?.[0] ?? '', secret = first.length >= 6 && (/\d/.test(first) || /[a-z][A-Z]|[^\p{L}\d.,;:!?)]/u.test(first) || rest.trim() === first);
    if (secret) add(m.index + m[0].length - rest.length, first);
  }
  for (const m of text.matchAll(PIN)) add(m.index + m[0].length - m[1]!.length, m[1]!);
  for (const m of text.matchAll(/[A-Za-z0-9_+=-]{24,}/g)) if (random(m[0])) add(m.index, m[0]);
  lines(text, add);
  return found.sort((a, b) => a[0] - b[0]);
}

/** Lists under a label, columns under a heading, and codes that stand in a group. */
function lines(text: string, add: (start: number, value: string) => void) {
  let at = 0, under = 0, column = -1, codes: [number, string][] = [];
  const group = () => { if (codes.length >= 3) for (const [start, value] of codes) add(start, value); codes = []; };
  for (const line of text.split('\n')) {
    const start = at;
    at += line.length + 1;
    const code = line.length < 120 ? CODE_LINE.exec(line) : null;
    if (code && mixed(code[1]!)) codes.push([start + line.indexOf(code[1]!), code[1]!]); else if (line.trim()) group();
    if (/^\s*\|/.test(line)) {
      const cells = line.split('|');
      if (column < 0) column = cells.findIndex(cell => cell.length < 60 && KEY_COLUMN.test(cell));
      else if (cells[column]?.trim() && !/^[\s:-]+$/.test(cells[column]!)) {
        const before = cells.slice(0, column).join('|').length + 1, cell = cells[column]!;
        add(start + before + cell.length - cell.trimStart().length, cell.trim());
      }
      continue;
    }
    column = -1;
    if (line.length < 100 && LABEL_LINE.test(line)) { under = 30; continue; }
    if (!under || !line.trim() || line.length > 400 || /^\s*(?:```|~~~)/.test(line)) continue;
    const item = line.replace(/^\s*(?:[-*+]|\d+[.)])?\s*(?:\[[ x]\])?\s*/, ''), words = item.trim().split(/\s+/);
    const secret = (words.length === 1 && words[0]!.length >= 4 && !/^[\p{L}]+[.:]$/u.test(words[0]!)) || (code && /\d/.test(code[1]!)) || ([12, 15, 18, 21, 24].includes(words.length) && words.every(w => /^[a-z]{3,8}$/.test(w)));
    if (secret) { add(start + line.length - item.length, item); under--; } else under = 0;
  }
  group();
}

/** Replaces every likely key. Nothing else in Crosscheck gets to see the text before this. */
export function hideKeys(text: string): { text: string; keys: number } {
  const plain = plainly(text);
  let out = '', from = 0, keys = 0, end = -1;
  for (const [a, b] of keyRanges(plain.text)) {
    if (b <= end) continue;
    const start = plain.at(Math.max(a, end)), stop = plain.at(b - 1) + 1;
    if (a > end) { out += text.slice(from, start) + HIDDEN; keys++; }
    from = stop;
    end = b;
  }
  return { text: out + text.slice(from), keys };
}

export type Detail = 'email address' | 'postal address' | 'phone number' | 'ID number' | 'bank details' | 'card number' | 'date of birth' | 'health details' | 'profile of a person';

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

/** Real details, by their shape. A name, or an amount of money, is not one. */
export function personalDetails(original: string): Detail[] {
  const { text } = plainly(original), found = new Set<Detail>();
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
  return [...found];
}

/** Whether a text has characters that do not show. Scripts that need joiners to be written correctly do not count. */
export function unseen(text: string) {
  return invisible(text.replace(/[\t\r\n\u00a0\u2002-\u200a\u202f\u3000]/g, ' ').replace(/(?<=[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Gujarati}\p{M}])[\u200c\u200d]/gu, ''));
}
