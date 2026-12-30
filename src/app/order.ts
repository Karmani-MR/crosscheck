import type { ProviderView } from './store';

const works = ({ state }: ProviderView) => state === 'answered' || state === 'signed-in';
const RANK: Partial<Record<ProviderView['state'], number>> = { answered: 0, 'signed-in': 0, testing: 1, checking: 1, unknown: 2, failed: 2, missing: 4 };

/**
 * The AIs that are ready first, and those not on this computer last. Otherwise they keep their order.
 * With none ready the first one stays first, because a chat without a choice of its own starts with it.
 */
export function readyFirst(views: readonly ProviderView[]): ProviderView[] {
  const kept = views.some(works) ? [] : views.slice(0, 1);
  return [...kept, ...views.slice(kept.length).sort((a, b) => (RANK[a.state] ?? 3) - (RANK[b.state] ?? 3))];
}
