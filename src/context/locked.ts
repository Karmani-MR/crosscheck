/** What Crosscheck knows about an AI beyond its ID. `model` is the one that would get this text. */
export interface AiInfo { address?: string; model?: string; program?: boolean }

export const PERPLEXITY_CAUTION = 'Perplexity can use services connected to your account. If automatic device switching is on, Perplexity can run tools on a connected computer without asking you first. Crosscheck cannot prevent either. Review Settings → Devices in Perplexity before continuing.';

const PERPLEXITY = /perplexity|sonar|pplx|r1[-_. ]?1776/i;
/** Names that leave it to somebody else which model gets the text, or that add a web search by another company. */
const ANYONE = /^openrouter\/|(^|[/:@])(auto|router|model-router|auto-router)([/:@]|$)|@preset\/|:online/i;

/** The shortcut is limited to direct built-in models, including the tool's
 * own default. Check the actual question too, not only the saved choice. */
export function setupModel(model: unknown) {
  return model === undefined || model === '' || (typeof model === 'string' && /^\w[\w.-]*$/.test(model)
    && !/muse|antigravity|router|^auto(?:$|[-_.])/i.test(model) && !PERPLEXITY.test(model));
}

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
 * Default deny list. Only isContextLockedOff can make a scoped exception.
 * Perplexity, by ID, address or model, because it may be able to reach a connected computer.
 * Programs the user added, because Crosscheck cannot limit what they do.
 * An added AI whose address or model is not known, because it could be either of them,
 * or whose model name leaves it to somebody else who gets the text. What the service itself adds in its settings cannot be seen here.
 */
export function isLockedOff(ai: string, info: AiInfo = {}): boolean {
  const { address, model, program } = info;
  return /^(muse|antigravity)$/i.test(ai) || program === true || [ai, address, model].some(it => it !== undefined && PERPLEXITY.test(it))
    || (address !== undefined && address !== '' && lockedAddress(address))
    || (/^own-/i.test(ai) && (!address?.trim() || !model?.trim() || ANYONE.test(model.trim())));
}

/** Only the two named consumers may supply a fresh grant for their own scope.
 * No URL, added program, alias or routing model inherits a built-in grant. */
export function isContextLockedOff(ai: string, info: AiInfo, scope: 'chat-notes' | 'shared-memory', optedIn: boolean): boolean {
  if (ai !== 'perplexity' || optedIn !== true || (scope !== 'chat-notes' && scope !== 'shared-memory')) return isLockedOff(ai, info);
  const { model } = info;
  return info.address !== undefined || (info.program !== undefined && info.program !== false)
    || (model !== undefined && model !== '' && (typeof model !== 'string' || !/^\w[\w.-]*$/.test(model)
      || /muse|antigravity|router|^auto$/i.test(model) || PERPLEXITY.test(model)));
}
