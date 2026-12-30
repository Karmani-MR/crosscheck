// Memory as one group of the vault-context list and one part of what is sent (src/context/contract.ts, 42c66c7).
import type { ContextPart, ListGroup, ListRow } from '../context/contract';
import { memoryBlock, memoryLine } from './block';
import { looksLikeSecret } from './checks';
import { sourceOptedOut } from './lifecycle';
import type { PickResult } from './picker';
export type SentPart = ContextPart & { name: 'memory' };

const WHY: Record<string, string> = { 'too-long': 'Left out: no room in the memory share', 'personal-details': 'Left out: has personal details. Open it to add it' };

/** The Memory group above Send: picked memories included, left-out ones named with the reason. */
export function memoryGroup(r: PickResult, act: { open(path: string): void; remove(id: string): void; add(id: string): void }, firstLine = (t: string) => t.slice(0, 80)): ListGroup {
  const rows: ListRow[] = [
    ...r.picked.map(p => ({ key: `memory:${p.id}`, name: firstLine(p.text), reason: `${p.reason}. ${p.sourceLabel}${p.untrusted ? ' (untrusted)' : ''}`, size: memoryLine(p).length + 1, state: 'included' as const, open: () => act.open(p.path), remove: () => act.remove(p.id) })),
    ...r.leftOut.map(l => ({ key: `memory:${l.id}`, name: l.path.split('/').pop()!.replace(/\.md$/, ''), reason: WHY[l.why] ?? `Left out: ${l.why}`, size: 0, state: 'left-out' as const, say: WHY[l.why] ?? `Left out: ${l.why}`, open: () => act.open(l.path), add: () => act.add(l.id) })),
  ];
  const n = r.picked.length, left = r.leftOut.length;
  return { id: 'memory', label: 'Memory', rows, say: `${n} ${n === 1 ? 'memory' : 'memories'} included${left ? `, ${left} left out` : ''}` };
}

/** The named part of the sent text. Empty when nothing is picked, so there is no Memory part at all. */
export function memoryPart(r: PickResult): SentPart | null {
  const block = memoryBlock(r.picked);
  return block ? { name: 'memory', block } : null;
}

export { WITH_MEMORIES, WITHOUT_MEMORIES } from './block';

/**
 * Remember this on a note. The caller first opens the note through the connector (Connector.open), which
 * gives undefined for a note that may not be used, and its text with keys hidden. Memory never asks mayUse itself.
 */
export function mayRemember(opened: { text: string } | undefined, note: string, selection: string, parseYaml?: (t: string) => unknown): { ok: true } | { ok: false; why: 'excluded-source' | 'secret' } {
  if (!opened || sourceOptedOut(note, parseYaml)) return { ok: false, why: 'excluded-source' };
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  // The connector hides keys in the whole note; a selection that isn't in that text held one.
  if (!flat(opened.text).includes(flat(selection))) return { ok: false, why: 'secret' };
  if (looksLikeSecret(selection)) return { ok: false, why: 'secret' };
  return { ok: true };
}
