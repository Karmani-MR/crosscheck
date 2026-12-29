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
    { type: 'session', id: 't', url: undefined }, { type: 'answer', text: 'On' }, { type: 'answer', text: 'One' }, { type: 'answer', text: 'One\n\nTwo' }, { type: 'end', ok: true },
  ]);
  const code = (c: string) => (read(perplexity, [{ type: 'error', code: c, error: 'x' }])[0] as { reason: string }).reason;
  assert.deepEqual([code('sign_in_required'), code('interaction_required'), code('other')], ['signed-out', 'needs-you', 'failed']);
});

test('Claude saying "success" while signed out is a failure, as recorded from 2.1.311', () => {
  assert.deepEqual(read(claude, [{ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }]),
    [{ type: 'end', ok: false, reason: 'signed-out', message: 'Not logged in · Please run /login' }]);
});

test('Codex lists only the models it shows to users', () => {
  const models = codex.models as { read(r: { code: number; stdout: string; stderr: string }): { id: string; name: string }[] };
  const stdout = JSON.stringify({ models: [{ slug: 'a', display_name: 'A', visibility: 'list' }, { slug: 'b', visibility: 'hide' }, null] });
  assert.deepEqual(models.read({ code: 0, stdout, stderr: '' }), [{ id: 'a', name: 'A' }]);
  assert.deepEqual(models.read({ code: 1, stdout: 'nope', stderr: '' }), []);
});
