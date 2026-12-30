// Checks on wording before it can become a memory. All local, fixed rules, no AI call.

/** Characters that can hide or reorder text: zero-width, bidi controls, tag characters, soft hyphen. */
const HIDDEN = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}]/u;
export const hasHiddenCharacters = (text: string) => HIDDEN.test(text);

const SECRET = [
  /\b(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/, /\bAIza[0-9A-Za-z_-]{30,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(password|passwd|passcode|api[ _-]?key|secret|token|pin)\s*(is|:|=)\s*\S+/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
];
/** Wording that looks like a key or password. It can never be approved. */
export const looksLikeSecret = (text: string) => SECRET.some(r => r.test(text));

const PERSONAL = [
  /\b\d{1,5}\s+[A-Z][a-z]+(\s[A-Z][a-z]+)*\s(St|Street|Ave|Avenue|Rd|Road|Blvd|Lane|Ln|Dr|Drive|Ct|Court|Way|Pl|Place)\b\.?/,
  /(\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/, /\b\d{3}-\d{2}-\d{4}\b/,
  /\b(?:\d[ -]?){13,19}\b/, /\b(account|acct|routing|iban)\s*(number|no\.?|#)?\s*[:#]?\s*[A-Z0-9-]{6,}/i,
];
/** Details such as an address, phone or account number. Such memories start left out. */
export const hasPersonalDetails = (text: string) => PERSONAL.some(r => r.test(text));

/** A capitalized two-word name that isn't the owner's. Shows a warning before approval. */
export function mentionsOtherPeople(text: string, ownerNames: string[]) {
  const own = new Set(ownerNames.map(n => n.toLowerCase()));
  for (const m of text.matchAll(/\b([A-Z][a-z]+)\s+([A-Z][a-z]+)\b/g)) {
    const [first, last] = [m[1]!.toLowerCase(), m[2]!.toLowerCase()];
    if (!own.has(first) && !own.has(last)) return true;
  }
  return false;
}

export type Refusal = 'empty' | 'secret' | 'hidden-characters' | 'too-long';
export const MAX_MEMORY = 1000;
export function refusal(text: string): Refusal | null {
  if (!text.trim()) return 'empty';
  if (hasHiddenCharacters(text)) return 'hidden-characters';
  if (looksLikeSecret(text)) return 'secret';
  if (text.length > MAX_MEMORY) return 'too-long';
  return null;
}
