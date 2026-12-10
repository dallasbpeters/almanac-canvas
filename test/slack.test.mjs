import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.SHARE_TOKEN = 'k'.repeat(32);
const slack = await import('../lib/slack.js');

test('a sealed session opens, a changed one does not', () => {
  const t = slack.seal({ id: 'U1', name: 'Tim', exp: Date.now() + 1000 });
  assert.equal(slack.unseal(t).name, 'Tim');
  assert.equal(slack.unseal(t.slice(0, -2) + 'xx'), null);
  assert.equal(slack.unseal(slack.seal({ id: 'U1', exp: Date.now() - 1 })), null);
});

test('return paths stay on a shared page', () => {
  assert.equal(slack.safeReturn('/c/zOrObVMkOVtD19sZ'), '/c/zOrObVMkOVtD19sZ');
  assert.equal(slack.safeReturn('https://evil.example'), '/');
});

