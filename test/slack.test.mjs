import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

process.env.SHARE_TOKEN = 'k'.repeat(32);
process.env.SLACK_SIGNING_SECRET = 'shh';
const slack = await import('../lib/slack.js');

test('a sealed session opens, a changed one does not', () => {
  const t = slack.seal({ id: 'U1', name: 'Tim', exp: Date.now() + 1000 });
  assert.equal(slack.unseal(t).name, 'Tim');
  assert.equal(slack.unseal(t.slice(0, -2) + 'xx'), null);
  assert.equal(slack.unseal(slack.seal({ id: 'U1', exp: Date.now() - 1 })), null);
});

test('only Slack-signed events pass', () => {
  const ts = String(Math.floor(Date.now() / 1000)), raw = '{"type":"event_callback"}';
  const sig = `v0=${createHmac('sha256', 'shh').update(`v0:${ts}:${raw}`).digest('hex')}`;
  assert.equal(slack.verifySlack({ headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': sig } }, raw), true);
  assert.equal(slack.verifySlack({ headers: { 'x-slack-request-timestamp': ts, 'x-slack-signature': sig } }, raw + ' '), false);
});

test('Slack markup becomes plain text', async () => {
  const out = await slack.plainText('Hi <@U1>, see <https://x.co|the doc> &amp; <#C1|general>', async () => 'Tim');
  assert.equal(out, 'Hi @Tim, see the doc & #general');
});

test('return paths stay on a shared page', () => {
  assert.equal(slack.safeReturn('/c/zOrObVMkOVtD19sZ'), '/c/zOrObVMkOVtD19sZ');
  assert.equal(slack.safeReturn('https://evil.example'), '/');
});

test('a canvas reply pings the person who started the thread', () => {
  assert.equal(slack.replyMessage({ text: 'a < b', slackUserId: 'U2' }, { slackUserId: 'U1' }), '<@U1> a &lt; b');
  assert.equal(slack.replyMessage({ text: 'ok', slackUserId: 'U1' }, { slackUserId: 'U1' }), 'ok');
});
