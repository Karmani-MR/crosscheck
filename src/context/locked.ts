/** What Crosscheck knows about an AI beyond its ID. `model` is the one that would get this text. */
export interface AiInfo { address?: string; model?: string; program?: boolean }

const PERPLEXITY = /perplexity|sonar|pplx|r1[-_. ]?1776/i;
/** Names that leave it to somebody else which model gets the text, or that add a web search by another company. */
const ANYONE = /^openrouter\/|(^|[/:@])(auto|router|model-router|auto-router)([/:@]|$)|@preset\/|:online/i;

/** Gateways can decode a path more than once. Refuse excessive nesting
 * instead of trusting a destination we have not finished checking. */
function lockedSpelling(text: string) {
  for (let depth = 0; ; depth++) {
    if (PERPLEXITY.test(text.replace(/[\t\r\n]/g, ''))) return true;
    if (!text.includes('%')) return false;
    if (depth === 5) return true;
    text = decodeURIComponent(text);
  }
}

/** Check both spellings: the URL parser normalises hosts and can drop path segments. */
function lockedAddress(address: string) {
  try {
    const url = new URL(address);
    return (url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname
      || lockedSpelling(address) || lockedSpelling(url.href);
  } catch {
    return true; // An unreadable destination cannot be approved.
  }
}

/**
 * AIs that get no notes and no memories in this version, whatever a setting says. One rule for both.
 * Perplexity, by ID, address or model, because it may be able to reach a connected computer.
 * Programs the user added, because Crosscheck cannot limit what they do.
 * An added AI whose address or model is not known, because it could be either of them,
 * or whose model name leaves it to somebody else who gets the text. What the service itself adds in its settings cannot be seen here.
 */
export function isLockedOff(ai: string, info: AiInfo = {}): boolean {
  const { address, model, program } = info;
  return program === true || [ai, address, model].some(it => it !== undefined && PERPLEXITY.test(it))
    || (address !== undefined && address !== '' && lockedAddress(address))
    || (/^own-/i.test(ai) && (!address?.trim() || !model?.trim() || ANYONE.test(model.trim())));
}
