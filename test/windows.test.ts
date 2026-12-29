import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import test from 'node:test';
// @ts-expect-error The stand-in is plain JavaScript, shared with the Obsidian tests.
import { fakeServer } from './fixtures/fake-server.mjs';
import { ownAi } from '../src/providers/own';
import { askServer, reachServer } from '../src/runtime/server';
import { watchWindows } from '../src/runtime/windows';

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
test('A window that closed is noticed: just before, during, just after, or when Obsidian does not tell', async () => {
  let open: number[] | undefined = [1];
  const watch = () => watchWindows(() => open), arriving = () => { const w = watch(); w.arriving(); return w; };
  assert.equal(await arriving().closed(), false);
  const more = arriving(); open = [2, 1];
  assert.equal(await more.closed(), false);
  const less = arriving(); open = [1];
  assert.equal(await less.closed(), true);
  const brief = arriving(); open = [3, 1]; await wait(250); open = [1];
  assert.equal(await brief.closed(), true);
  open = [4, 1];
  const late = arriving().closed(); await wait(50); open = [1];
  assert.equal(await late, true);
  open = [5, 1];
  const before = watch(); open = [1]; await wait(250); before.arriving();
  assert.equal(await before.closed(), true);
  open = [6, 1];
  const long = watch(); open = [1]; await wait(2500); long.arriving();
  assert.equal(await long.closed(), false, 'closed long before the reply, it can have done nothing to it');
  open = undefined;
  assert.equal(await arriving().closed(), true);
});

test('Looking at the windows never costs an answer that is all here, and a list of models does not wait for it', async t => {
  // What Obsidian gives a plugin, with two windows open.
  const obsidian = { window: globalThis, require: () => ({ remote: { BrowserWindow: { getAllWindows: () => [{ id: 1 }, { id: 2 }] } } }) };
  Object.assign(globalThis, obsidian);
  const fake = await fakeServer();
  t.after(async () => { for (const name of Object.keys(obsidian)) Reflect.deleteProperty(globalThis, name); await fake.close(); });
  const own = ownAi('own-00000009', { kind: 'server', name: 'Local', url: fake.url }) as Parameters<typeof askServer>[0];
  let sent = 0;
  const reply = (delay: number) => (response: ServerResponse) => { setTimeout(() => { response.writeHead(200); response.write('{'); response.end('"choices":[{"message":{"content":"Whole."},"finish_reason":"stop"}]}'); sent = performance.now(); }, delay); };
  fake.next = reply(850);
  assert.equal((await askServer(own, 'x', 'stand-in:small', 1)).status, 'answered', 'the time limit passes during the look');
  const control = new AbortController();
  fake.next = reply(20);
  sent = 0;
  const asked = askServer(own, 'x', 'stand-in:small', 5, undefined, control.signal);
  while (!sent) await wait(5);
  await wait(100);
  control.abort();
  assert.equal((await asked).status, 'answered', 'Stop during the look');
  assert.ok(performance.now() - sent > 250, 'it did look');
  const start = performance.now();
  await reachServer(own);
  assert.ok(performance.now() - start < 250);
});
