/** What Crosscheck knows about an AI beyond its ID. `model` is the one that would get this text. */
export interface AiInfo { address?: string; model?: string; program?: boolean }

const PERPLEXITY = /perplexity|sonar|pplx/i;

/**
 * AIs that get no notes and no memories in this version, whatever a setting says. One rule for both.
 * Perplexity, by ID, address or model, because it may be able to reach a connected computer.
 * Programs the user added, because Crosscheck cannot limit what they do.
 * An added AI whose address or model is not known, because it could be either of them.
 */
export function isLockedOff(ai: string, info: AiInfo = {}): boolean {
  const { address, model, program } = info;
  return program === true || [ai, address, model].some(it => it !== undefined && PERPLEXITY.test(it))
    || (/^own-/.test(ai) && (address === undefined || model === undefined));
}
