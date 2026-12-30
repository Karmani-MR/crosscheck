/**
 * Permanent regression tests for open Shared Memory findings (reported on commit 6c790dd).
 * Each test fails on 6c790dd and passes once that finding is fixed.
 *
 * Run from inside any checkout of the product repo:
 *   ./node_modules/.bin/tsx --test /home/user/workspace/reviews/tests/shared-memory-findings.test.ts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO = process.env.MEMORY_REPO ?? process.cwd();
const load = (rel: string) => import(pathToFileURL(path.join(REPO, rel)).href);

async function modules() {
  const [
    { MemoryBook },
    { hasPersonalDetails, refusal },
    { pick, pickForAgent },
    { isMemoryNote, renderNote },
    { isMemoryPath },
    { rememberSelection },
  ] = await Promise.all([
    load('src/memory/lifecycle.ts'),
    load('src/memory/checks.ts'),
    load('src/memory/picker.ts'),
    load('src/memory/note.ts'),
    load('src/memory/paths.ts'),
    load('src/memory/screens.ts'),
  ]);
  return { MemoryBook, hasPersonalDetails, refusal, pick, pickForAgent, isMemoryNote, renderNote, isMemoryPath, rememberSelection };
}

function memIO() {
  files = new Map<string, string>();
  const trashed: { path: string; where: string }[] = [];
  const reads: string[] = [];
  const vault = {
    files, trashed, reads,
    async read(p: string) { reads.push(p); return files.get(p) ?? null; },
    async write(p: string, t: string) { files.set(p, t); },
    async trash(p: string, where: 'system' | 'local') { trashed.push({ path: p, where }); files.delete(p); },
    async list(folder: string) { return [...files.keys()].filter(k => k.startsWith(folder + '/')); },
  };
  const privFiles = new Map<string, string>();
  const priv = {
    files: privFiles,
    async read(n: string) { return privFiles.get(n) ?? null; },
    async write(n: string, t: string) { privFiles.set(n, t); },
  };
  return { vault, priv };
}

// Adapted (shared memory lead): standing() and openForUser() are now required, so the default context
// answers them from the made-up files without going through vault.read.
let files = new Map<string, string>();
const baseCtx = (more: Record<string, unknown> = {}) => ({
  excluded: (p: string) => p.toLowerCase().startsWith('private/'),
  ownerNames: ['Marc'],
  standing: (p: string) => files.has(p) ? 'yes' : 'missing',
  openForUser: (p: string) => files.has(p) ? { text: files.get(p)!, print: files.get(p)! } : undefined, stillForUser: (p: string, print: string) => files.get(p) === print ? undefined : 'Your vault changed.', stillMissing: (p: string) => !files.has(p),
  ...more,
});

test('[blocker, real app] usable() stops using a memory after its source note is edited or retracted', async () => {
  const { MemoryBook } = await modules();
  const { vault, priv } = memIO();
  vault.files.set('Work/Plan.md', 'Marc prefers morning meetings.');
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = book.draft('Marc prefers morning meetings.', { kind: 'note', path: 'Work/Plan.md', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  assert.equal(a.ok, true);

  vault.files.set('Work/Plan.md', 'Actually Marc hates morning meetings; never schedule before 2pm.');
  const u = await book.usable(baseCtx());
  assert.equal(u.memories.length, 0, 'edited/retracted source note still produced an active usable memory');
  assert.equal(u.needsApproval.length, 1, 'edited source note should require re-approval');
});

test('[blocker, real app] rememberSelection/draft/approve refuse sources opted out via crosscheck-context: false or standing', async () => {
  const { MemoryBook, rememberSelection } = await modules();
  const { vault, priv } = memIO();
  vault.files.set('Work/SecretNote.md', '---\ncrosscheck-context: false\n---\nSecret fact.');
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const ctx = baseCtx({ standing: async (p: string) => (p === 'Work/SecretNote.md' ? 'excluded' : 'yes') });
  const card = await rememberSelection(book, ctx, { selection: 'Secret fact.', path: 'Work/SecretNote.md', origin: 'marc' });
  if (typeof card !== 'string') await card.approve();
  const written = [...vault.files.keys()].filter(k => k.startsWith('Crosscheck/Memory/'));
  assert.equal(written.length, 0, `wrote memory note from opted-out source: ${JSON.stringify(written)}`);
});

test('[blocker, real app] keepAfterSourceRemoved() respects ctx.standing instead of reading the vault note directly', async () => {
  const { MemoryBook } = await modules();
  const { vault, priv } = memIO();
  vault.files.set('Work/S.md', 'Plain note outside allowed folders. Some fact.');
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = book.draft('Some fact.', { kind: 'note', path: 'Work/S.md', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  assert.equal(a.ok, true);

  vault.reads.length = 0;
  const ctx = baseCtx({ standing: async () => 'folder' });
  const kept = await book.keepAfterSourceRemoved(a.memory.id, ctx);
  assert.equal(vault.reads.includes('Work/S.md'), false, 'keepAfterSourceRemoved read vault file directly despite ctx.standing');
  assert.notEqual(kept, 'source-back', 'keepAfterSourceRemoved treated folder-refused source as source-back');
});

test('[blocker, real app] personal details (email, DOB, intl phone, non-English address) are detected and not auto-picked', async () => {
  const { MemoryBook, hasPersonalDetails, pick } = await modules();
  const euroPii = 'My email is marc@private.org, birthday 1990-03-04, phone +49 30 1234567, address Musterstraße 12.';
  assert.equal(hasPersonalDetails(euroPii), true, 'hasPersonalDetails missed email/DOB/intl phone/non-English address');

  const { vault, priv } = memIO();
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = book.draft(euroPii, { kind: 'typed', path: '', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  if (a.ok) {
    const u = await book.usable(baseCtx());
    const p = pick({ question: 'Tell me everything you know about me', memories: u.memories, ai: 'codex', memoryOn: () => true });
    assert.equal(p.picked.some((x: any) => x.text.includes('marc@private.org')), false, 'pick() auto-picked personal details');
  }
});

test('[blocker, real app] SSN and sensitive personal details are not written verbatim into vault memory files', async () => {
  const { MemoryBook } = await modules();
  const { vault, priv } = memIO();
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const ssnText = 'My SSN is 123-45-6789 and my street is 123 Oak Street.';
  const d = book.draft(ssnText, { kind: 'typed', path: '', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  const written = a.ok ? (vault.files.get(a.memory.path) ?? '') : '';
  assert.equal(written.includes('123-45-6789'), false, 'approve() wrote SSN verbatim into vault memory file');
});

test('[blocker, real app] usable() detects frontmatter tampering when crosscheck-memory or crosscheck-context: false is stripped', async () => {
  const { MemoryBook } = await modules();
  const { vault, priv } = memIO();
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = book.draft('I run a kayak shop.', { kind: 'typed', path: '', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  assert.equal(a.ok, true);

  vault.files.set(a.memory.path, '---\ntags: [public]\n---\nI run a kayak shop.\n');
  const u = await book.usable(baseCtx());
  assert.equal(u.memories.length, 0, 'usable() still accepted memory after crosscheck-memory and crosscheck-context: false were stripped');
});

test('[blocker, real app] isMemoryNote() detects crosscheck-memory even after >8 KB of foreign frontmatter', async () => {
  const { isMemoryNote, renderNote } = await modules();
  const bigKeep = ['extra: ' + 'x'.repeat(8500)];
  const note = renderNote('I like tea.', 'You wrote this', '2026-12-29T00:00:00Z', bigKeep);
  assert.equal(isMemoryNote(note), true, 'isMemoryNote() missed crosscheck-memory past 8 KB frontmatter');
});

test('[non-blocking] refusal() blocks common API key formats and dash-separated password labels', async () => {
  const { refusal } = await modules();
  const samples: [string, string][] = [
    ['perplexity-key', 'Use pplx-1234567890abcdef1234567890abcdef12345678 for search.'],
    ['stripe-webhook', 'Webhook is whsec_1234567890abcdef1234567890abcdef.'],
    ['sendgrid-key', 'SendGrid SG.abcdefghijklmnop123456.1234567890abcdefghijklmnopqrstuvwxyz1234567'],
    ['pgp-private', '-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc123\n-----END PGP PRIVATE KEY BLOCK-----'],
    ['password-dash', 'WiFi password - SuperSecret99!'],
    ['github-fine-grained', 'Token github_pat_11AAAAAA0123456789_abcdefghijklmnop1234567890ABCDEFGHIJKLMNOP1234567890'],
  ];
  for (const [label, txt] of samples) {
    assert.notEqual(refusal(txt), null, `refusal() failed to block ${label}`);
  }
});

test('[non-blocking] pickForAgent() forwards aiInfo so allowed added servers (own-*) receive chosen memories', async () => {
  const { MemoryBook, pickForAgent } = await modules();
  const { vault, priv } = memIO();
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = book.draft('Kayak policy fact.', { kind: 'typed', path: '', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  assert.equal(a.ok, true);

  const res = pickForAgent({
    memories: [a.memory],
    chosen: new Set([a.memory.id]),
    ai: 'own-1a2b3c4d',
    aiInfo: { address: 'http://localhost:11434/v1', model: 'llama3' },
    memoryOn: () => true,
  });
  assert.equal(res.picked.length, 1, 'pickForAgent() dropped aiInfo and returned 0 memories for allowed own-* server');
});

test('[non-blocking] forget() removes duplicate memory files left in both old and renamed folders', async () => {
  const { MemoryBook } = await modules();
  const { vault, priv } = memIO();
  vault.files.set('Work/N.md', 'Remember this secret-free fact.');
  const book1 = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'OldChat' });
  const d = book1.draft('Remember this secret-free fact.', { kind: 'note', path: 'Work/N.md', origin: 'marc' }, baseCtx());
  const a = await book1.approve(d.id, baseCtx());
  assert.equal(a.ok, true);

  const oldPath = a.memory.path;
  const newPath = oldPath.replace('OldChat/', 'NewChat/');
  vault.files.set(newPath, vault.files.get(oldPath)!);

  const book2 = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'NewChat' });
  await book2.forget(a.memory.id, 'system');
  assert.equal(vault.files.has(newPath), false, 'forget() left newPath behind');
  assert.equal(vault.files.has(oldPath), false, 'forget() left oldPath duplicate behind');
});

test('[non-blocking] concurrent book.approve() on a correction draft only succeeds once', async () => {
  const { MemoryBook } = await modules();
  const { vault, priv } = memIO();
  const book = await MemoryBook.open({ vault, priv, vaultPath: '/v', chatFolder: 'Crosscheck' });
  const d = book.draft('One fact.', { kind: 'typed', path: '', origin: 'marc' }, baseCtx());
  const a = await book.approve(d.id, baseCtx());
  assert.equal(a.ok, true);

  const corr = book.correct(a.memory.id, 'Updated fact.', baseCtx());
  assert.ok(corr);
  let writes = 0;
  const origWrite = vault.write.bind(vault);
  vault.write = async (p: string, t: string) => { writes++; return origWrite(p, t); };
  const [b1, b2] = await Promise.all([book.approve(corr.id, baseCtx()), book.approve(corr.id, baseCtx())]);
  assert.equal([b1.ok, b2.ok].filter(Boolean).length, 1, 'concurrent book.approve() succeeded twice on one correction draft');
  assert.equal(writes, 1, `expected 1 vault write, got ${writes}`);
});

test('[non-blocking] isMemoryPath() recognizes traversal and NFKC fullwidth variants of the memory folder', async () => {
  const { isMemoryPath } = await modules();
  assert.equal(isMemoryPath('Crosscheck/Other/../Memory/Memory 1.md', 'Crosscheck'), true);
  assert.equal(isMemoryPath('Ｃrosscheck/Memory/Memory 1.md', 'Crosscheck'), true);
});
