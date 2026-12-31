import assert from 'node:assert/strict';
import test from 'node:test';
import { claude } from '../src/providers/claude';
import { codex } from '../src/providers/codex';
import { perplexity } from '../src/providers/perplexity';
import { providers } from '../src/providers';

const read = (provider: typeof codex, lines: object[]) => { const parse = provider.parser(); return lines.flatMap(l => parse(JSON.stringify(l))); };

test('Every provider sends the prompt on standard input and has a unique id', () => {
  assert.equal(new Set(providers.map(p => p.id)).size, providers.length);
  for (const p of providers) assert.ok(p.args({ timeoutSeconds: 60, model: 'm' }).includes('m'));
});

test('Codex keeps connected services and the shell off', () => {
  const args = codex.args({ timeoutSeconds: 60 }).join(' ');
  for (const name of ['apps', 'plugins', 'shell_tool', 'unified_exec', 'view_image', 'computer_use']) assert.ok(args.includes(`features.${name}=false`), name);
  assert.ok(args.includes('permissions.crosscheck.filesystem={":workspace_roots"={"."="read"}}') && !/bypass|--sandbox/.test(args));
});

test('A signed-out Codex, as recorded from 0.170.0', () => {
  const message = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header';
  assert.deepEqual(read(codex, [{ type: 'error', message: `Reconnecting... 2/5 (${message})` }, { type: 'turn.failed', error: { message } }]).at(-1),
    { type: 'end', ok: false, reason: 'signed-out', message });
});

test('Perplexity: documented events, repeated blocks, and links that are not https', () => {
  const block = (id: string, markdown: string) => ({ type: 'item.updated', item: { id, kind: 'answer_markdown', markdown } });
  assert.deepEqual(read(perplexity, [
    { type: 'session.started', thread_id: 't', web_url: 'javascript:alert(1)' }, block('a', 'On'), block('a', 'One'), block('b', 'Two'), { type: 'turn.completed' },
  ]), [
    { type: 'session', id: 't', url: undefined }, { type: 'answer', text: 'On', part: 'a' }, { type: 'answer', text: 'One', part: 'a' }, { type: 'answer', text: 'Two', part: 'b' }, { type: 'remote-ended' }, { type: 'end', ok: true },
  ]);
  for (const web_url of ['https://', 'https://a.example/1\nFake line']) assert.equal((read(perplexity, [{ type: 'session.started', thread_id: 't', web_url }])[0] as { url?: string }).url, undefined);
  const code = (c: string) => (read(perplexity, [{ type: 'error', code: c, error: 'x' }]).at(-1) as { reason: string }).reason;
  assert.deepEqual([code('sign_in_required'), code('interaction_required'), code('other')], ['signed-out', 'needs-you', 'failed']);
});

test('Claude saying "success" while signed out is a failure, as recorded from 2.1.311', () => {
  assert.deepEqual(read(claude, [{ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }]),
    [{ type: 'end', ok: false, reason: 'signed-out', message: 'Not logged in · Please run /login' }]);
});

test('Only the tool itself is recognised, and only its own words mean signed in', () => {
  // As printed by codex 0.170.0, claude 2.1.311, perplexity 2026.12.27 and muse 1.5.5. Antigravity 1.6.5 is asked for its sign-in help.
  const versions = { codex: 'codex-cli 0.170.0', claude: '2.1.311 (Claude Code)', perplexity: 'perplexity 2026.12.27.1798391080+644baad', muse: 'Muse Code 1.5.5 (1.5.5-R11585.1)', antigravity: 'Usage: antigravity login [flags]\n\nSign in to your account' };
  for (const p of providers) for (const [id, text] of Object.entries(versions)) assert.equal(p.identity.test(`${text}\n`), p.id === id, `${p.id} ${text}`);
  for (const p of providers) assert.ok(!p.identity.test('true (GNU coreutils) 9.7'));
  assert.equal(codex.auth.read({ code: 0, stdout: '', stderr: '' }), 'unknown');
  for (const stdout of ['', 'null', '[]', '{"loggedIn":"yes"}']) assert.notEqual(claude.auth.read({ code: 0, stdout, stderr: '' }), 'signed-in');
});

test('Claude is started without tools, connected servers or skills', () => {
  const args = claude.args({ timeoutSeconds: 60 });
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'mcp__*');
  for (const flag of ['--safe-mode', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
});

test('Perplexity lists its modes and its models, each speed once, and nothing that could be an argument', () => {
  const models = perplexity.models as { read(r: { code: number; stdout: string; stderr: string }): object[] };
  const read = (it: unknown) => models.read({ code: 0, stdout: `${JSON.stringify(it)}\n`, stderr: '' });
  assert.deepEqual(read({
    modes: [{ mode: 'high', label: 'High', description: 'Model A · Deep thinking. · More usage' }, { mode: 'plain' }],
    models: [{ model: 'a_1', label: 'Model A', speeds: [{ model: 'a_1', label: 'Normal' }, { model: 'a_1_fast', label: 'Fast' }] }, { model: 'b', label: 'Model B' }, { model: '--flag', label: 'Bad' }, null],
  }), [
    { id: 'high', name: 'High (Model A, more usage)', group: 'Modes', called: 'High: Model A' }, { id: 'plain', name: 'plain', group: 'Modes', called: 'plain' },
    { id: 'a_1', name: 'Model A', group: 'Models', called: 'Model A' }, { id: 'a_1_fast', name: 'Model A (fast)', group: 'Models', called: 'Model A (fast)' }, { id: 'b', name: 'Model B', group: 'Models', called: 'Model B' },
  ]);
  for (const odd of [{}, { modes: 'x', models: 3 }, []]) assert.deepEqual(read(odd), []);
  assert.deepEqual(models.read({ code: 1, stdout: 'not signed in', stderr: '' }), []);
});

test('Perplexity keeps model, mode and speed labels short and readable, or uses the ID', () => {
  const list = perplexity.models!;
  assert.ok('read' in list);
  for (const label of [undefined, '', '   ', '\u200b', 'two\nlines', {}, ['item'], 3, false, 'x'.repeat(200_000), 'y'.repeat(1_100_000)]) {
    const stdout = JSON.stringify({
      modes: [{ mode: 'breeze', label, description: label }],
      models: [{ model: 'river', label, speeds: [{ model: 'river_quick', label }] }],
    });
    const found = list.read({ code: 0, stdout, stderr: '' });
    assert.deepEqual(found.map(m => [m.name, m.called]), [['breeze', 'breeze'], ['river', 'river'], ['river_quick', 'river_quick']]);
  }
  const stdout = JSON.stringify({
    modes: [{ mode: 'quiet', label: ' Quiet ', description: { model: 'Forest' } }],
    models: [{ model: 'river', label: 'r'.repeat(254), speeds: [{ model: 'quick', label: 'Fast' }] },
      { model: 'z'.repeat(257), label: 'Long ID' }],
  });
  assert.deepEqual(list.read({ code: 0, stdout, stderr: '' }).map(m => m.called), ['Quiet', 'r'.repeat(254), 'quick']);
  assert.deepEqual(list.read({ code: 1, stdout, stderr: '' }), []);
});

test('Codex lists only the models it shows to users', () => {
  const models = codex.models as { read(r: { code: number; stdout: string; stderr: string }): { id: string; name: string }[] };
  const stdout = JSON.stringify({ models: [{ slug: 'a', display_name: 'A', visibility: 'list' }, { slug: 'b', visibility: 'hide' }, null] });
  assert.deepEqual(models.read({ code: 0, stdout, stderr: '' }), [{ id: 'a', name: 'A' }]);
  assert.deepEqual(models.read({ code: 1, stdout: 'nope', stderr: '' }), []);
});

test("A tool's own memory is off unless it is turned on", () => {
  const codexArgs = (memory?: boolean) => codex.args({ timeoutSeconds: 60, memory });
  for (const memory of [undefined, false]) {
    for (const name of ['features.memories', 'memories.use_memories', 'memories.generate_memories']) assert.ok(codexArgs(memory).includes(`${name}=false`), name);
    assert.ok(perplexity.args({ timeoutSeconds: 60, memory }).includes('--incognito'));
  }
  assert.ok(['features.memories=true', 'memories.use_memories=true', 'memories.generate_memories=false'].every(it => codexArgs(true).includes(it)));
  assert.ok(!perplexity.args({ timeoutSeconds: 60, memory: true }).includes('--incognito'));
  // Claude has no switch that leaves its other limits in place, so none is offered.
  assert.equal(claude.memory.on, undefined);
  assert.deepEqual(claude.args({ timeoutSeconds: 60, memory: true }), claude.args({ timeoutSeconds: 60 }));
});
