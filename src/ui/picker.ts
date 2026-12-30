import type { ProviderView, Recipient, Store } from '../app/store';
import { looksLikeKey } from '../providers/types';

/** A test uses the saved preferences, not a model typed in a chat. Read those
 * directly as well as the displayed row: store notifications are batched. */
export function providerApproval(store: Pick<Store, 'recipient'>, p: ProviderView, run: () => void) {
  const { id, model, name, where, file } = p, memory = !!p.memory?.used, own = JSON.stringify(p.own);
  const read = () => store.recipient({ provider: id, model });
  const matches = (to: Recipient | undefined) => to && to.provider === id &&
    to.name === name && to.where === where && to.set === model &&
    to.file === file && to.memory === memory && JSON.stringify(to.own) === own;
  const original = read();
  if (!original || !matches(original) || p.state === 'testing') return;
  let used = false;
  return () => {
    if (used) return false;
    used = true;
    const now = read();
    if (!now || now.ai !== original.ai || !matches(now)) return false;
    run();
    return true;
  };
}

/** Legacy settings may predate validation. Never display program arguments,
 * filesystem paths, key references or query strings in a test. */
export function destination(p: ProviderView) {
  if (p.own && p.own.kind !== 'program') {
    try {
      const { origin, protocol } = new URL(p.own.url);
      if (['http:', 'https:'].includes(protocol) && !looksLikeKey(origin)) return `Destination: ${origin}`;
    } catch { /* The user can repair the address under Edit. */ }
    return 'Check the address under Edit.';
  }
  return looksLikeKey(p.where) ? 'Check the destination in settings.' : p.where;
}

export function unsafeTest(p: ProviderView) {
  const target = p.own?.kind === 'program' ? [p.own.file, ...p.own.args].join(' ') : p.own?.url ?? p.file;
  return [target, p.name, p.model, p.where, p.adds, p.limits].some(looksLikeKey);
}

export function testDetails(p: ProviderView) {
  if (unsafeTest(p)) return ['Check this AI’s settings before testing.'];
  return [
    `Model: ${p.model || 'provider default'}`,
    destination(p),
    p.adds, p.limits,
    'Crosscheck sends only this question, without notes or chat history. This may use your plan or cost money.',
  ].filter(Boolean);
}
