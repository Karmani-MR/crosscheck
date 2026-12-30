import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Whether the disk of the tests takes two spellings of a name for one, as that of a Mac does. */
function takesForOne(one: string, two: string) {
  const root = mkdtempSync(join(tmpdir(), 'crosscheck-kind-'));
  try { writeFileSync(join(root, one), 'x'); return existsSync(join(root, two)); } finally { rmSync(root, { recursive: true, force: true }); }
}
export const oneCase = takesForOne('Name', 'name'), oneAccent = takesForOne('caf\u00e9', 'cafe\u0301');

/** Under a third name in between, because Linux does nothing if both are the same folder. */
export function respell(from: string, to: string) { mkdirSync(join(to, '..'), { recursive: true }); renameSync(from, `${from} between`); renameSync(`${from} between`, to); }
