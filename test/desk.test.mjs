// The Almanac Desk connector: OAuth sign-in, the MCP answers, and the Mac's queue, against an
// in-memory Blob store.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const blobs = new Map();
let etagN = 0;
class BlobPreconditionFailedError extends Error { name = 'BlobPreconditionFailedError'; }
mock.module('@vercel/blob', {
  exports: {
    async get(pathname) {
      const b = blobs.get(pathname);
      return b ? { statusCode: 200, stream: new Blob([b.body]).stream(), blob: { etag: b.etag } } : null;
    },
    async put(pathname, body, opts) {
      const cur = blobs.get(pathname);
      if (opts.ifMatch && (!cur || cur.etag !== opts.ifMatch)) throw new BlobPreconditionFailedError('precondition failed');
      blobs.set(pathname, { body, etag: `"e${++etagN}"` });
      return { pathname };
    },
    async list() { return { blobs: [], hasMore: false }; },
    async del() {},
  },
});
process.env.SHARE_TOKEN = 'owner-key-owner-key';
process.env.SESSION_SECRET = 's'.repeat(32);
process.env.OWNER_SLACK_ID = 'U0OWNER';
process.env.SLACK_CLIENT_ID = 'c';
process.env.SLACK_CLIENT_SECRET = 's';
process.env.BLOB_ACCESS = 'private';

const oauth = await import('../lib/oauth.js');
const slack = await import('../lib/slack.js');
const desk = await import('../lib/desk.js');
const mcp = (await import('../api/mcp.js')).default;
const deskRoute = (await import('../api/desk/[action].js')).default;
const oauthRoute = (await import('../api/oauth/[action].js')).default;

async function call(handler, { method = 'GET', query = {}, body, auth, cookie, headers = {} } = {}) {
  const req = { method, query, body, headers: { host: 'test', ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(cookie ? { cookie } : {}), ...headers } };
  let status = 0, out = '';
  const h = {};
  const res = { setHeader(k, v) { h[k.toLowerCase()] = v; }, getHeader(k) { return h[k.toLowerCase()]; }, set statusCode(v) { status = v; }, get statusCode() { return status; }, end(s) { out = s || ''; } };
  await handler(req, res);
  let parsed = out;
  try { parsed = out ? JSON.parse(out) : null; } catch {}
  return { status, body: parsed, headers: h };
}

const b64 = (s) => createHash('sha256').update(s).digest('base64url');

test('sign-in: register, owner allows, code becomes a token that opens the connector', async () => {
  const reg = await call(oauthRoute, { method: 'POST', query: { action: 'register' }, body: { redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' } });
  assert.equal(reg.status, 201);
  const verifier = 'v'.repeat(50);
  const q = { action: 'authorize', client_id: reg.body.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge: b64(verifier), code_challenge_method: 'S256', state: 'xyz' };

  // Not signed in: the page offers Slack, and a stranger's session is turned away.
  const anon = await call(oauthRoute, { query: q });
  assert.equal(anon.status, 200);
  assert.match(anon.body, /Sign in with Slack/);
  const strangerCookie = `ac_slack=${encodeURIComponent(slack.seal({ id: 'U0OTHER', name: 'Eve', exp: Date.now() + 1e6 }))}`;
  const stranger = await call(oauthRoute, { method: 'POST', query: { action: 'authorize' }, body: q, cookie: strangerCookie });
  assert.equal(stranger.status, 401);

  // The owner allows.
  const ownerCookie = `ac_slack=${encodeURIComponent(slack.seal({ id: 'U0OWNER', name: 'Dallas', exp: Date.now() + 1e6 }))}`;
  const allow = await call(oauthRoute, { method: 'POST', query: { action: 'authorize' }, body: q, cookie: ownerCookie });
  assert.equal(allow.status, 302);
  const back = new URL(allow.headers.location);
  assert.equal(back.searchParams.get('state'), 'xyz');

  const bad = await call(oauthRoute, { method: 'POST', query: { action: 'token' }, body: { grant_type: 'authorization_code', code: back.searchParams.get('code'), code_verifier: 'wrong', client_id: reg.body.client_id } });
  assert.equal(bad.status, 400);
  const tok = await call(oauthRoute, { method: 'POST', query: { action: 'token' }, body: { grant_type: 'authorization_code', code: back.searchParams.get('code'), code_verifier: verifier, client_id: reg.body.client_id, redirect_uri: q.redirect_uri } });
  assert.equal(tok.status, 200);

  const list = await call(mcp, { method: 'POST', auth: tok.body.access_token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.ok(list.body.result.tools.some((t) => t.name === 'today'));

  // A refresh token is not an access token.
  const noRefresh = await call(mcp, { method: 'POST', auth: tok.body.refresh_token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  assert.equal(noRefresh.status, 401);
  const again = await call(oauthRoute, { method: 'POST', query: { action: 'token' }, body: { grant_type: 'refresh_token', refresh_token: tok.body.refresh_token } });
  assert.equal(again.status, 200);
});

test('the key works on the sign-in page, a wrong key does not', async () => {
  const client_id = oauth.register({ redirect_uris: ['https://x.example/cb'] }).client_id;
  const q = { client_id, redirect_uri: 'https://x.example/cb', response_type: 'code', code_challenge: 'c', code_challenge_method: 'S256' };
  assert.equal((await call(oauthRoute, { method: 'POST', query: { action: 'authorize' }, body: { ...q, key: 'nope' } })).status, 401);
  assert.equal((await call(oauthRoute, { method: 'POST', query: { action: 'authorize' }, body: { ...q, key: 'owner-key-owner-key' } })).status, 302);
  assert.equal(oauth.checkAuthorize({ ...q, redirect_uri: 'https://evil.example/cb' }).error !== undefined, true);
  assert.equal(oauth.register({ redirect_uris: ['javascript:alert(1)'] }).error, 'invalid_redirect_uri');
});

test('without a token the connector asks for sign-in', async () => {
  const r = await call(mcp, { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'initialize' } });
  assert.equal(r.status, 401);
  assert.match(r.headers['www-authenticate'], /resource_metadata="https:\/\/test\/.well-known\/oauth-protected-resource"/);
});

const snapshot = {
  generatedAt: new Date().toISOString(),
  timeZone: 'America/New_York',
  focus: { day: desk.todayIn({ timeZone: 'America/New_York' }), highlight: { taskID: 'aaaa1111', title: 'Ship the connector' }, things: [] },
  tasks: [
    { id: 'aaaa1111', title: 'Ship the connector', status: 'open', due: '2000-01-01', quadrant: 2 },
    { id: 'bbbb2222', title: 'Send Tim the deck', status: 'open', waitingOn: 'Tim' },
    { id: 'cccc3333', title: 'Old thing', status: 'done', completedAt: '2026-12-01T00:00:00Z' },
  ],
  noteIndex: [{ path: 'people/Tim Smith.md', title: 'Tim Smith', modified: '2026-12-01' }],
  notes: [{ path: 'people/Tim Smith.md', text: '# Tim Smith\nCTO at Acme. Likes short decks.' }],
};

test('reads answer from the snapshot the Mac sent', async () => {
  assert.equal((await call(deskRoute, { method: 'PUT', query: { action: 'snapshot' }, body: snapshot })).status, 401);
  assert.equal((await call(deskRoute, { method: 'PUT', query: { action: 'snapshot' }, body: snapshot, auth: 'owner-key-owner-key' })).status, 204);
  const today = await mcp_call('today');
  assert.match(today, /Highlight: Ship the connector/);
  assert.match(today, /overdue 2000-01-01/);
  assert.match(await mcp_call('list_tasks', { view: 'waiting' }), /Send Tim the deck/);
  assert.match(await mcp_call('show_task', { task: 'deck' }), /waiting on: Tim/);
  assert.match(await mcp_call('search_notes', { query: 'acme' }), /people\/Tim Smith.md/);
  assert.match(await mcp_call('read_note', { path: 'people/Tim Smith' }), /Likes short decks/);
  assert.match(await mcp_call('read_note', { path: '../secrets' }), /not a note path/);
});

test('a change waits for the Mac and reports what it did', async () => {
  const pending = mcp_call('complete_task', { task: 'ship' });
  let actions = [];
  for (let i = 0; i < 50 && !actions.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
    actions = (await call(deskRoute, { query: { action: 'actions' }, auth: 'owner-key-owner-key' })).body.actions;
  }
  assert.equal(actions[0].type, 'done');
  assert.equal(actions[0].args.task, 'aaaa1111');
  await call(deskRoute, { method: 'POST', query: { action: 'results' }, auth: 'owner-key-owner-key', body: { results: [{ id: actions[0].id, ok: true, output: 'Done: Ship the connector' }] } });
  assert.match(await pending, /Done: Ship the connector/);
  assert.equal((await call(deskRoute, { query: { action: 'actions' }, auth: 'owner-key-owner-key' })).body.actions.length, 0);
});

test('note paths stay in the notes folder', () => {
  assert.equal(desk.cleanNotePath('memory/2026-12-10'), '2026-12-10.md');
  assert.equal(desk.cleanNotePath('/meetings/a.md'), 'meetings/a.md');
  for (const p of ['../x.md', 'a/../../b.md', '.hidden.md', 'a//b.md', 'a\\b.md']) assert.equal(desk.cleanNotePath(p), null, p);
});

async function mcp_call(name, args = {}) {
  const r = await call(mcp, { method: 'POST', auth: 'owner-key-owner-key', body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } } });
  return r.body.result.content[0].text;
}

test('boards and canvases: list, read, search, and changes', async () => {
  const docs = [
    { path: 'boards/Christmas List.board', kind: 'board', modified: '2026-12-01', data: { columns: [
      { id: 'c1', title: 'Ideas', cards: [{ id: 'k1', title: 'Lego set', notes: 'For Addison', checklist: [{ text: 'Check price', done: true }] }] },
      { id: 'c2', title: 'Bought', cards: [] }] } },
    { path: 'boards/Agent review.board', kind: 'board', modified: '2026-12-01', data: { columns: [] } },
    { path: 'canvases/2027 Vision.canvas', kind: 'canvas', modified: '2026-12-02', data: {
      nodes: [{ id: 'g1', type: 'group', label: 'Goals', x: 0, y: 0, width: 500, height: 500 },
        { id: 'n1', type: 'text', text: 'Grow Optics\nmore detail', x: 10, y: 10, width: 100, height: 50 },
        { id: 'n2', type: 'text', text: 'Write weekly', x: 900, y: 0, width: 100, height: 50 }],
      edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2', label: 'leads to' }] } },
  ];
  await call(deskRoute, { method: 'PUT', query: { action: 'snapshot' }, body: { ...snapshot, docs }, auth: 'owner-key-owner-key' });
  const list = await mcp_call('list_boards');
  assert.match(list, /Christmas List \(board, 2 columns, 1 cards/);
  assert.match(list, /2027 Vision \(canvas, 2 cards, 1 arrows/);
  const board = await mcp_call('read_board', { board: 'christmas list' });
  assert.match(board, /## Ideas \[c1\] \(1\)\n- Lego set \[k1\]\n  For Addison\n  - \[x\] Check price/);
  const canvas = await mcp_call('read_board', { board: '2027 Vision' });
  assert.match(canvas, /## Goals \[g1\]\n- Grow Optics \[n1\]\n  more detail/);
  assert.match(canvas, /## Not in a group\n- Write weekly \[n2\]/);
  assert.match(canvas, /Grow Optics → Write weekly \(leads to\)/);
  assert.match(await mcp_call('search_notes', { query: 'lego' }), /Christmas List.board/);
  assert.match(await mcp_call('add_card', { board: 'Agent review', title: 'x' }), /made by almanac-agent/);

  const pending = mcp_call('add_card', { board: 'Christmas', column: 'Bought', title: 'Bike' });
  let actions = [];
  for (let i = 0; i < 50 && !actions.length; i++) {
    await new Promise((r) => setTimeout(r, 20));
    actions = (await call(deskRoute, { query: { action: 'actions' }, auth: 'owner-key-owner-key' })).body.actions;
  }
  assert.deepEqual(actions[0].args, { path: 'boards/Christmas List.board', column: 'Bought', title: 'Bike' });
  await call(deskRoute, { method: 'POST', query: { action: 'results' }, auth: 'owner-key-owner-key', body: { results: [{ id: actions[0].id, ok: true, output: 'Added "Bike" to Bought.' }] } });
  assert.match(await pending, /Added "Bike"/);
});
