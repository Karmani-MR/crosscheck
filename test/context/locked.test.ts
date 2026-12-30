import assert from 'node:assert/strict';
import test from 'node:test';
import { isLockedOff } from '../../src/context/locked';

const own = 'own-12345678';
const server = 'https://example.invalid/v1';

test('an empty address is normal for a built-in AI but cannot identify an added server', () => {
  for (const address of [undefined, '']) {
    assert.equal(isLockedOff('codex', { program: false, address }), false);
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true);
  }
  assert.equal(isLockedOff('codex', { address: '   ' }), true);
  assert.equal(isLockedOff('perplexity', { address: '' }), true);
  assert.equal(isLockedOff('codex', { address: '', program: true }), true);
});

test('a gateway path is checked through repeated decoding, including the normalised URL', () => {
  for (const path of ['%2570erplexity', '%2573onar', '%252570plx', 'per\tplexity',
    'so\nnar', 'pp\rlx', '%25\t70erplexity', 'per%2509plexity', '%25252525252570erplexity']) {
    const address = 'https://proxy.example/' + path + '/v1';
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, path);
  }
  assert.equal(isLockedOff(own, { address: server + '/a%2520b', model: 'llama3' }), false);
});

test('an address must name an HTTP or HTTPS server', () => {
  for (const address of ['example.com:8080/v1', 'localhost:11434/v1', '//example.invalid/v1',
    'file:///example', 'ftp://example.invalid/v1', 'data:text/plain,x', 'foo:bar', 'https://']) {
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, address);
  }
  for (const address of ['http://[::1]:8080/v1', 'HTTPS://EXAMPLE.INVALID:443/v1'])
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), false, address);
});

test('check both the supplied address and the destination understood by the URL parser', () => {
  for (const address of [
    'https://api.%70erplexity.ai/v1', 'https://api.%50ERPLEXITY.ai/v1',
    'https://api.ｐerplexity.ai/v1', 'https://example.invalid/%73onar',
    'https://example.invalid/perplexity/../v1', 'https://example.invalid/%xx',
  ]) assert.equal(isLockedOff(own, { address, model: 'llama3' }), true, address);
  for (const address of [server, 'http://localhost:11434/v1', 'https://example.invalid/a%20b'])
    assert.equal(isLockedOff(own, { address, model: 'llama3' }), false, address);
});

test('whole router names are blocked at every position in an added model path', () => {
  const address = 'https://trips.example/v1';
  for (const prefix of ['', 'azure/', 'boats:', 'trips@']) {
    for (const name of ['model-router', 'auto-router', 'auto', 'router']) {
      for (const suffix of ['', '/x', ':x', '@x']) {
        const path = prefix + name + suffix;
        for (const model of [path, path.toUpperCase()])
          assert.equal(isLockedOff(own, { address, model }), true, model);
      }
    }
  }
  for (const model of ['autocoder', 'boats/autocoder', 'trips:routerboat',
    'trips@my-model-router', 'auto-router-boat', 'bay:auto-1'])
    assert.equal(isLockedOff(own, { address, model }), false, model);
});
