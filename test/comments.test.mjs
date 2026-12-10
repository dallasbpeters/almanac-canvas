import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanComment } from '../lib/validate.js';

test('a reply keeps its parent id', () => {
  assert.deepEqual(cleanComment({ name: 'Tim', text: 'Yes', parentId: 'abcdef123' }), { name: 'Tim', text: 'Yes', nodeId: null, parentId: 'abcdef123' });
});

test('a bad parent id is dropped', () => {
  assert.deepEqual(cleanComment({ name: 'Tim', text: 'Yes', parentId: '../x' }), { name: 'Tim', text: 'Yes', nodeId: null });
});
