// An agent with the whole vault is narrowed by his note settings and nothing else. Only the exact field `whole: true` says so.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { NotesConnector } from '../../src/context/connector';
import type { Who } from '../../src/context/contract';
import { diskLook, diskReader } from '../../src/context/disk';
import { Finder, type Bounds } from '../../src/context/index';
import { diskEmpty, diskStamp, withRaw } from '../../src/context/raw';

const PLAIN = 'A plain note about a kayak tour.', NEVER = `---\ncrosscheck-context: false\n---\n${PLAIN}`;
const WHOLE: Who = { kind: 'agent', ai: 'codex', whole: true, folders: [] };
const NOTES: Record<string, string> = { 'Top.md': PLAIN, 'Work/Plan.md': PLAIN, 'Later/New.md': PLAIN, 'Private/Secret.md': PLAIN, 'Never.md': NEVER };
const roots: string[] = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

async function vault(given: Partial<Bounds> = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'whole-'));
  roots.push(root);
  for (const [name, text] of Object.entries(NOTES)) { fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true }); fs.writeFileSync(path.join(root, name), text); }
  fs.mkdirSync(path.join(root, 'Empty'));
  const bounds: Bounds = { whole: true, folders: [], excluded: ['Private'], fixed: [], missing: [], chats: false, ...given };
  const shelf = withRaw({ notes: () => Object.keys(NOTES), folders: () => ['Work', 'Later', 'Private', 'Empty'], links: () => ({}), version: () => 1, gone: diskLook(root), stamp: diskStamp(root), empty: diskEmpty(root), read: diskReader(root) });
  const finder = new Finder(shelf, { pause: async () => {}, patience: 5 }), connector = new NotesConnector(finder, shelf, { bounds: () => bounds, about: () => ({}), allowed: () => true, always: () => [], version: () => 1 });
  connector.refresh();
  await finder.ready();
  const reads = (who: Who) => Object.keys(NOTES).filter(name => connector.mayRead(name, who).use === 'yes').sort();
  return { connector, reads };
}

test('the whole vault reaches top-level notes and every folder his settings allow', async () => {
  const v = await vault();
  // A note he marked to stay out passes the name check and is stopped by the check of its text, as for every agent.
  assert.deepEqual(v.reads(WHOLE), ['Later/New.md', 'Never.md', 'Top.md', 'Work/Plan.md']);
  assert.notEqual(v.connector.mayUse('Never.md', NEVER, WHOLE).use, 'yes');
  assert.equal(v.connector.mayUse('Top.md', PLAIN, WHOLE).use, 'yes');
  assert.equal(v.connector.mayName('.', WHOLE).use, 'yes');
});

test('his note settings still narrow the whole vault', async () => {
  const v = await vault({ whole: false, folders: ['Work'] });
  assert.deepEqual(v.reads(WHOLE), ['Work/Plan.md']);
});

test('nothing but the exact field means the whole vault', async () => {
  const v = await vault();
  const not = [undefined, false, 1, 'true', 'vault', {}] as unknown[];
  for (const whole of not) {
    for (const folders of [undefined, [], [''], ['.'], ['/'], ['*']]) {
      const who = { kind: 'agent', ai: 'codex', whole, folders } as Who;
      assert.deepEqual(v.reads(who), [], `${String(whole)} ${JSON.stringify(folders)}`);
      assert.notEqual(v.connector.mayName('.', who).use, 'yes');
    }
  }
  // Only for agents: a chat that brings the field is narrowed by its folders as before.
  assert.deepEqual(v.reads({ kind: 'chat', ai: 'codex', whole: true, folders: ['Work'] }), ['Work/Plan.md']);
  assert.notEqual(v.connector.mayName('.', { kind: 'chat', ai: 'codex', whole: true }).use, 'yes');
});

test('an excluded folder cannot be named for a whole-vault agent', async () => {
  const v = await vault();
  assert.notEqual(v.connector.mayName('Private', WHOLE).use, 'yes');
});
