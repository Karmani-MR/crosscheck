// Checks on wording before it can become a memory. All local, fixed rules, no AI call.
import { hideKeys, personalDetails } from '../context/private';

/** Characters that can hide or reorder text: zero-width, bidi controls, tag characters, soft hyphen. */
const HIDDEN = /[\u0085\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
/** Line breaks and control characters other than an ordinary newline or tab. */
const CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
const crlf = (t: string) => t.replace(/\r\n?/g, '\n');
export const hasHiddenCharacters = (text: string) => HIDDEN.test(crlf(text)) || CONTROL.test(crlf(text));
/** Second line of defence when text is placed in the sent block. */
export const flatten = (text: string) => text.replace(new RegExp(HIDDEN.source, 'gu'), '').replace(/[\u0000-\u001F\u007F-\u009F]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Shared with vault context: either list finding a key refuses the memory. */
export const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{30,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(password|passwd|passphrase|passcode|pwd|api[ _-]?key|secret|token|pin)('s|s)?\s*(is\b|:|=)\s*\S{4,}/i,
  /\b(password|passwd|passphrase|passcode|pwd|api[ _-]?key|token|pin)('s|s)?\s+(?!manager\b)(?=[^\s.,;:!?]*[\d_@#$%^&*+=~-])[^\s.,;:!?]{5,}/i,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{12,}/i, /\b[0-9a-f]{32,}\b/i,
  /(?<![A-Za-z0-9+_])(?=[A-Za-z0-9+_]*\d)(?=[A-Za-z0-9+_]*[A-Za-z])[A-Za-z0-9+_]{40,}={0,2}(?![A-Za-z0-9+_])/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
  /\b(passwort|kennwort|contrase\u00f1a|mot de passe|wifi key|wi-fi key|wlan key|network key|pw|recovery phrase|seed phrase|recovery code|backup code|private key|secret key|access key)\s*(is\b|:|=)\s*\S{3,}/i,
  /\b(pass|mnemonic)\s*(is\b|:|=)\s*(?=\S*[\d\W_])\S{4,}/i,
  /\b(password|passwd|passphrase|pwd|passwort)\s*[-\u2013\u2014]\s*\S{4,}/i,
  /\b(key|password|token|secret|passphrase)\b[^.\n]{0,40}\b(is|:|=)\s+(?=\S*\d)\S{8,}/i,
  /\bpin\s*(is\b|:|=)?\s*(?!(19|20)\d\d\b)\d{4,8}\b/i,
  /\b[A-Z][A-Z0-9_]*(KEY|SECRET|TOKEN|PASSWORD|PASS)[A-Z0-9_]*\s*[=:]\s*\S{6,}/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@]+@/i,
  /\b(hf_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|xai-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16})/,
];
/** Wording that looks like a key or password. It can never be approved. */
/** Accents and other combining marks don't hide a key from either list. */
const bare = (t: string) => t.normalize('NFD').replace(/\p{M}+/gu, '');
export const looksLikeSecret = (text: string) => [text, bare(text)].some(t => SECRET_PATTERNS.some(r => r.test(t)) || hideKeys(t).keys > 0);

const PERSONAL = [
  /\b\d{1,5}\s+[A-Z][a-z]+(\s[A-Z][a-z]+)*\s(St|Street|Ave|Avenue|Rd|Road|Blvd|Lane|Ln|Dr|Drive|Ct|Court|Way|Pl|Place)\b\.?/,
  /(\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/, /\b\d{3}-\d{2}-\d{4}\b/,
  /\b(?:\d[ -]?){13,19}\b/, /\b(account|acct|routing|iban)\s*(number|no\.?|#)?\s*[:#]?\s*[A-Z0-9-]{6,}/i,
];
/** Details such as an address, phone or account number. Such memories start left out. */
export const hasPersonalDetails = (text: string) => PERSONAL.some(r => r.test(text)) || personalDetails(text).length > 0;

/** A capitalized two-word name that isn't the owner's. Shows a warning before approval. */
export function mentionsOtherPeople(text: string, ownerNames: string[]) {
  const own = new Set(ownerNames.map(n => n.toLowerCase()));
  for (const m of text.matchAll(/\b([A-Z][a-z]+)\s+([A-Z][a-z]+)\b/g)) {
    const [first, last] = [m[1]!.toLowerCase(), m[2]!.toLowerCase()];
    if (!own.has(first) && !own.has(last)) return true;
  }
  return false;
}

export type Refusal = 'empty' | 'secret' | 'hidden-characters' | 'too-long' | 'id-number';
export const MAX_MEMORY = 1000;
export function refusal(raw: string): Refusal | null {
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text.trim()) return 'empty';
  if (hasHiddenCharacters(text)) return 'hidden-characters';
  if (looksLikeSecret(text)) return 'secret';
  // ID, card and account numbers are never saved as memories, not even held back.
  if (personalDetails(text).some(d => d === 'ID number' || d === 'card number' || d === 'bank details') || /\b\d{3}-\d{2}-\d{4}\b/.test(text)) return 'id-number';
  if (text.length > MAX_MEMORY) return 'too-long';
  return null;
}

/** For Marc's own screens: every line kept, hidden and direction-changing characters taken out, so nothing can look reversed or hide words. */
export const shownPlain = (text: string) => text.replace(/\r\n?/g, '\n').split('\n').map(flatten).join('\n');
