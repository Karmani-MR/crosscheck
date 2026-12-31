// Verification & attack suite for replacement provider-lock commit 01a5d3a90442e489ad17b8a999b2ed4518bfa4f7
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const load = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);

test('1. Regression fixed: empty address does NOT over-lock built-in codex, while whitespace/malformed and own-* stay locked', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  assert.equal(isLockedOff('codex', { program: false, address: '' }), false);
  assert.equal(isLockedOff('codex', { program: false, address: undefined }), false);
  assert.equal(isLockedOff('claude', { program: false, address: '' }), false);
  assert.equal(isLockedOff('codex', { program: false, address: '   ' }), true);
  assert.equal(isLockedOff('codex', { program: false, address: 'not-a-url' }), true);
  assert.equal(isLockedOff('perplexity', { program: false, address: '' }), true);
  assert.equal(isLockedOff('codex', { program: true, address: '' }), true);
  assert.equal(isLockedOff('own-12345678', { address: '', model: 'llama3' }), true);
  assert.equal(isLockedOff('own-12345678', { address: '   ', model: 'llama3' }), true);
});

test('2. Keeps every f8ab5df9 router case (128 blocked, 6 allowed)', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const address = 'https://trips.example/v1';
  const own = 'own-12345678';
  let blockedCount = 0;
  for (const prefix of ['', 'azure/', 'boats:', 'trips@']) {
    for (const name of ['model-router', 'auto-router', 'auto', 'router']) {
      for (const suffix of ['', '/x', ':x', '@x']) {
        const m = prefix + name + suffix;
        for (const variant of [m, m.toUpperCase()]) {
          assert.equal(isLockedOff(own, { address, model: variant }), true, `expected blocked: ${variant}`);
          blockedCount++;
        }
      }
    }
  }
  assert.equal(blockedCount, 128);
  for (const allowed of ['autocoder', 'boats/autocoder', 'trips:routerboat', 'trips@my-model-router', 'auto-router-boat', 'bay:auto-1']) {
    assert.equal(isLockedOff(own, { address, model: allowed }), false, `expected allowed: ${allowed}`);
  }
});

test('3. Host obfuscations (single/double pct, IDN/fullwidth, unicode dots, UTS46, trailing dot, userinfo, mixed case) are locked', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const own = 'own-12345678';
  const blocked = [
    'https://api.%70erplexity.ai/v1',
    'https://api.%50ERPLEXITY.ai/v1',
    'https://api.%70%65%72%70%6c%65%78%69%74%79.ai/v1',
    'https://api.%2570erplexity.ai/v1',
    'https://api.ｐerplexity.ai/v1',
    'https://api.%ef%bd%90erplexity.ai/v1',
    'https://api。perplexity。ai/v1',
    'https://api．perplexity．ai/v1',
    'https://api｡perplexity｡ai/v1',
    'https://api.perplexity.ai./v1',
    'https://api.perplexity.ai.:443/v1',
    'https://user@api.%70erplexity.ai/v1',
    'https://perplexity@example.com/v1',
    'https://api.ſonar.example/v1',
    'https://api.per\u00adplexity.ai/v1',
    'https://api.per\tplexity.ai/v1',
    'https://API.PERPLEXITY.AI/v1',
    'https://example.invalid/%73onar',
    'https://example.invalid/%70erplexity/../v1',
    'https://example.invalid/perplexity/../v1',
    'https://example.invalid/%xx',
    'https://example.invalid/100%',
    'https://api.perplexity.ai\\@example.invalid/v1',
    'https://example.invalid\\@api.perplexity.ai/v1',
    'api.perplexity.ai/v1',
    'not a url',
  ];
  for (const address of blocked) {
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, `expected locked: ${address}`);
  }
});

test('4. Fixed: double/triple/deep percent-encoding in gateway/proxy path is now LOCKED', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const own = 'own-12345678';
  const gated = [
    'https://gateway.ai.cloudflare.com/v1/acct/gw/%2570erplexity-ai',
    'https://proxy.example/%2570erplexity/v1',
    'https://proxy.example/%2573onar/v1',
    'https://proxy.example/%252570plx/v1',
    'https://proxy.example/%25252570erplexity/v1',
    'https://proxy.example/%2525252570erplexity/v1',
    'https://proxy.example/%252525252570erplexity/v1',
    'https://proxy.example/%25252525252570erplexity/v1',
    'https://proxy.example/%25\t70erplexity/v1',
    'https://proxy.example/per%09plexity/v1',
    'https://proxy.example/per%2509plexity/v1',
  ];
  for (const address of gated) {
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, `expected locked: ${address}`);
  }
});

test('5. Fixed: WHATWG tab/LF/CR inside unnormalized path is now LOCKED', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const own = 'own-12345678';
  for (const address of [
    'https://proxy.example/per\tplexity/v1',
    'https://proxy.example/so\nnar/v1',
    'https://proxy.example/pp\rlx/v1',
    'https://proxy.example/r1\t1776/v1',
  ]) {
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, `expected locked: ${address}`);
  }
});

test('6. Fixed: malformed scheme-less host:port/path and non-HTTP(S) schemes now FAIL CLOSED', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const own = 'own-12345678';
  for (const address of [
    'example.com:8080/v1',
    'localhost:11434/v1',
    '//example.invalid/v1',
    'file:///etc/passwd',
    'ftp://example.com/v1',
    'ws://example.com/v1',
    'wss://example.com/v1',
    'data:text/plain,x',
    'javascript:alert(1)',
    'foo:bar',
    'https://',
    'http://',
  ]) {
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, `expected fail-closed: ${address}`);
  }
});

test('7. Depth-5 decode boundary: <=5 normal decodes allowed, >=6 decodes (excessive nesting) refused', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const own = 'own-12345678';
  // Encoded space %20 nested k times:
  // k=1: %20 -> ' ' (depth 1, allowed)
  // k=2: %2520 -> %20 -> ' ' (depth 2, allowed)
  // k=3: %252520 (depth 3, allowed)
  // k=4: %25252520 (depth 4, allowed)
  // k=5: %2525252520 (depth 5 -> after 5 decodes no '%' remains, allowed)
  // k=6: %252525252520 (still has '%' at depth 5 -> refused!)
  let enc = ' ';
  for (let k = 1; k <= 5; k++) {
    enc = encodeURIComponent(enc);
    assert.equal(isLockedOff(own, { address: `https://example.invalid/a${enc}b`, model: 'llama3' }), false, `depth ${k} benign encoding should be allowed`);
  }
  enc = encodeURIComponent(enc); // k=6
  assert.equal(isLockedOff(own, { address: `https://example.invalid/a${enc}b`, model: 'llama3' }), true, 'depth 6 excessive nesting must be refused');

  // Even a benign 6x-encoded token is refused (fail closed on excessive nesting)
  assert.equal(isLockedOff(own, { address: 'https://example.invalid/%25252525252561', model: 'llama3' }), true);
  // And a 5x-encoded Perplexity token IS decoded and caught!
  assert.equal(isLockedOff(own, { address: 'https://example.invalid/%2525252570erplexity', model: 'llama3' }), true);
});

test('8. Ordinary services (localhost/Ollama with port, loopback IP forms, pinned OpenRouter models, benign encoded paths) are NOT over-locked', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const own = 'own-12345678';
  const allowed: [string, string][] = [
    ['http://localhost:11434/v1', 'llama3'],
    ['http://localhost:11434/v1', 'qwen2.5:7b'],
    ['http://127.0.0.1:1234/v1', 'mistral'],
    ['http://[::1]:8080/v1', 'llama3'],
    ['http://2130706433:11434/v1', 'llama3'],
    ['http://0x7f000001:11434/v1', 'llama3'],
    ['https://openrouter.ai/api/v1', 'anthropic/claude-sonnet-4'],
    ['https://openrouter.ai/api/v1', 'openai/gpt-4o'],
    ['https://openrouter.ai/api/v1', 'google/gemini-2.5-pro'],
    ['https://openrouter.ai/api/v1', 'deepseek/deepseek-r1'],
    ['https://openrouter.ai/api/v1', 'example/autocoder'],
    ['https://api.openai.com/v1', 'gpt-4o'],
    ['https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash'],
    ['https://example.invalid/a%20b', 'llama3'],
    ['https://example.invalid/a%2520b', 'llama3'],
    ['https://example.invalid/v1?org=team%20one', 'llama3'],
    ['https://example.invalid.:8443/v1', 'llama3'],
    ['HTTPS://EXAMPLE.INVALID:443/v1', 'llama3'],
  ];
  for (const [address, model] of allowed) {
    assert.equal(isLockedOff(own, { address, model }), false, `over-locked: ${address} (${model})`);
  }
});

test('9. Defense-in-depth note: encoded model names still bypass isLockedOff directly, but are rejected by isModelName before send', async () => {
  const { isLockedOff } = await load('src/context/locked.ts');
  const { isModelName } = await load('src/providers/types.ts');
  const own = 'own-12345678';
  const address = 'https://openrouter.ai/api/v1';
  for (const model of ['%73onar', '%70erplexity/llama-3', 'openrouter%2Fauto', 'openai/gpt-4%3Aonline', 'openai/gpt-4%40preset/x', 'azure%2Fmodel-router', 'ａｕｔｏ', 'r1\t1776']) {
    assert.equal(isLockedOff(own, { address, model }), false);
    assert.equal(isModelName(model), false);
  }
});
