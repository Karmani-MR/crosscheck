import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { diskHoldsOnly } from '../../src/context/raw';

// One disk cannot always hold both spellings, so the listing is made up.
test('a new folder holds only the run\'s own notes: one entry for each, in either spelling of its name', t => {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'only-'));
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); fs.rmSync(root, { recursive: true, force: true }); });
  fs.mkdirSync(path.join(root, 'Fresh'));
  const composed = 'Caf\u00e9.md', decomposed = 'Cafe\u0301.md';
  let entries: string[] = [];
  const real = fs.opendirSync;
  t.mock.method(fs, 'opendirSync', ((at: string) => {
    if (!at.endsWith('Fresh')) return real(at);
    const rest = [...entries];
    return { readSync: () => { const name = rest.shift(); return name === undefined ? null : { name, isFile: () => true, isDirectory: () => false }; }, closeSync: () => {} };
  }) as unknown as typeof fs.opendirSync);
  syncBuiltinESMExports();
  const holds = (listed: string[], names = [composed]) => { entries = listed; return diskHoldsOnly(root)('Fresh', names); };
  assert.equal(holds([composed]), true);
  assert.equal(holds([decomposed]), true);
  assert.equal(holds([composed, decomposed]), false);
  assert.equal(holds([composed], [composed, decomposed]), false);
  assert.equal(holds([]), false);
});
