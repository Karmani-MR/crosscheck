import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixedPaths } from '../src/app/fixed-paths';

const paths = (more: Partial<Parameters<typeof fixedPaths>[0]>) => fixedPaths({ config: '.obsidian', chats: 'Crosscheck', answers: '', more: [], ...more });

test('a folder that is always left out has to be readable, or he is told which setting to correct', () => {
  assert.throws(() => paths({ answers: '../x' }), /answers folder/);
  assert.throws(() => paths({ chats: '../Chats' }), /chat folder/);
  assert.deepEqual(paths({}), ['.obsidian', 'Crosscheck answers', 'Crosscheck/Memory']);
  // One that only looks unusual is fine.
  assert.deepEqual(paths({ answers: 'Answers!', chats: ' /My chats?/ ' }), ['.obsidian', 'Answers!', 'My chats?/Memory']);
  assert.deepEqual(paths({ chats: '/' }).at(-1), 'Memory');
});
