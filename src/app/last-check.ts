/** One of the checks right before a program starts. `true` lets it go. A sentence says why not. It may not wait for anything. */
export type LastCheck = () => true | string;

/**
 * Undefined only if every check says yes. Otherwise the sentence of the first one that does not.
 * One that is missing, throws or gives anything else counts as no, with `otherwise` as its sentence.
 */
export function firstRefusal(checks: readonly (LastCheck | undefined)[], otherwise: string): string | undefined {
  // Not `for ... of` on entries that exist: a gap in the list is a missing check.
  for (let i = 0; i < checks.length; i++) {
    let said: unknown;
    try { said = checks[i]!(); } catch { return otherwise; }
    if (said !== true) return typeof said === 'string' && said ? said : otherwise;
  }
  return undefined;
}
