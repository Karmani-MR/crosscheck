import assert from 'node:assert/strict';
import test from 'node:test';
import { watchWindows } from '../src/runtime/windows';

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
test('A window that closed is noticed: before, during, just after, or when Obsidian does not tell', async () => {
  let open: number[] | undefined = [1];
  const watch = () => watchWindows(() => open);
  assert.equal(await watch().closed(), false);
  const more = watch(); open = [2, 1];
  assert.equal(await more.closed(), false);
  const less = watch(); open = [1];
  assert.equal(await less.closed(), true);
  const brief = watch(); open = [3, 1]; await wait(250); open = [1];
  assert.equal(await brief.closed(), true);
  open = [4, 1];
  const late = watch().closed(); await wait(50); open = [1];
  assert.equal(await late, true);
  open = undefined;
  assert.equal(await watch().closed(), true);
});
