// Run with `npm test`. Checks the change log against an in-memory Blob store: concurrent edits,
// an app update racing a web edit, and a caller that has fallen behind the log.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

// MARK: A fake @vercel/blob that interleaves like the real one (every call yields).
const blobs = new Map();
let etagN = 0;
const tick = () => new Promise((r) => setTimeout(r, Math.random() * 4));
class BlobNotFoundError extends Error { name = 'BlobNotFoundError'; }
class BlobPreconditionFailedError extends Error { name = 'BlobPreconditionFailedError'; }
mock.module('@vercel/blob', {
  exports: {
    async get(pathname) {
      await tick();
      const b = blobs.get(pathname);
      if (!b) return null;
      return { statusCode: 200, stream: new Blob([b.body]).stream(), blob: { etag: `W/${b.etag}` } }; // compressed reads give weak ETags
    },
    async put(pathname, body, opts) {
      await tick();
      const cur = blobs.get(pathname);
      if (opts.ifMatch && (!cur || cur.etag !== opts.ifMatch)) throw new BlobPreconditionFailedError('precondition failed');
      if (!opts.ifMatch && !opts.allowOverwrite && cur) throw new Error('This blob already exists');
      blobs.set(pathname, { body, etag: `"e${++etagN}"` });
      return { pathname };
    },
    async list({ prefix }) { return { blobs: [...blobs.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ pathname: k, url: k })), hasMore: false }; },
    async del(urls) { for (const u of urls) blobs.delete(u); },
  },
});
process.env.SHARE_TOKEN = 'owner-key';
process.env.BLOB_ACCESS = 'private';

const ops = await import('../lib/ops.js');
const create = (await import('../api/canvases/index.js')).default;
const one = (await import('../api/canvases/[id].js')).default;
const opsRoute = (await import('../api/canvases/[id]/ops.js')).default;

async function call(handler, { method = 'GET', query = {}, body, owner = false } = {}) {
  const req = { method, query, body, headers: { host: 'test', ...(owner ? { authorization: 'Bearer owner-key' } : {}) } };
  let status = 0, out = '';
  const res = { setHeader() {}, set statusCode(v) { status = v; }, get statusCode() { return status; }, end(s) { out = s || ''; } };
  await handler(req, res);
  return { status, body: out ? JSON.parse(out) : null };
}
const node = (id, x = 0, extra = {}) => ({ id, type: 'text', text: id, x, y: 0, width: 200, height: 80, ...extra });
async function newCanvas(nodes = [node('a'), node('b', 300)]) {
  const r = await call(create, { method: 'POST', owner: true, body: { title: 'T', canvas: { nodes, edges: [] } } });
  assert.equal(r.status, 201);
  return r.body.id;
}
const edit = (id, op, extra = {}) => call(opsRoute, { method: 'POST', query: { id }, body: { op, ...extra } });
const get = async (id) => (await call(one, { query: { id } })).body;

test('diffs replay to the same document', () => {
  const a = { nodes: [node('a'), node('b', 10, { color: '1' }), node('c')], edges: [{ id: 'e1', fromNode: 'a', toNode: 'b' }] };
  const b = { nodes: [node('a', 50), node('b', 10), node('d')], edges: [{ id: 'e2', fromNode: 'a', toNode: 'd', label: 'x' }] };
  const doc = structuredClone(a);
  for (const op of ops.diffCanvas(a, b)) assert.ok(ops.applyOp(doc, op), op.type);
  assert.deepEqual(doc.nodes.map((n) => n.id).sort(), ['a', 'b', 'd']);
  assert.deepEqual(doc.nodes.find((n) => n.id === 'b').color, undefined);
  assert.deepEqual(doc.edges, b.edges);

  const card = (id, title = id) => ({ id, title });
  const ba = { columns: [{ id: 'c1', title: 'To do', cards: [card('1'), card('2'), card('3')] }, { id: 'c2', title: 'Done', cards: [card('4')] }] };
  const bb = { columns: [{ id: 'c1', title: 'To do', cards: [card('3'), card('5', 'new'), card('1', 'renamed')] }, { id: 'c2', title: 'Done', cards: [card('4'), card('2')] }] };
  const bd = structuredClone(ba);
  for (const op of ops.diffBoard(ba, bb)) assert.ok(ops.applyOp(bd, op), op.type);
  assert.deepEqual(bd, bb);
  assert.deepEqual(ops.diffBoard(ba, { columns: [...ba.columns, { id: 'c3', title: 'New', cards: [] }] }), [{ type: 'reset' }]);
});

test('concurrent edits from two viewers all land, in order', async () => {
  const id = await newCanvas();
  const tasks = [];
  for (let i = 0; i < 12; i++) {
    tasks.push(edit(id, { type: 'node.add', node: { id: `n${i}`, text: `card ${i}`, x: i * 10, y: 0, width: 200, height: 60, almanacAuthor: i % 2 ? 'Ann' : 'Bo' } }, { client: i % 2 ? 'clientA' : 'clientB', opId: `o${i}` }));
  }
  tasks.push(edit(id, { type: 'node.update', id: 'a', set: { x: 99 } }, { client: 'clientA' }));
  tasks.push(edit(id, { type: 'node.update', id: 'a', set: { text: 'edited' } }, { client: 'clientB' }));
  const results = await Promise.all(tasks);
  for (const r of results) assert.equal(r.status, 200, JSON.stringify(r.body));
  const seqs = results.map((r) => r.body.seq).sort((x, y) => x - y);
  assert.deepEqual(seqs, Array.from({ length: 14 }, (_, i) => i + 1));
  const doc = await get(id);
  assert.equal(doc.opSeq, 14);
  assert.equal(doc.canvas.nodes.length, 14);
  const a = doc.canvas.nodes.find((n) => n.id === 'a');
  assert.equal(a.x, 99); assert.equal(a.text, 'edited'); // different fields of one card: both kept
  assert.equal(doc.canvas.nodes.find((n) => n.id === 'n1').almanacAuthor, 'Ann');
  const log = (await call(opsRoute, { query: { id, after: '0' } })).body;
  assert.equal(log.gap, false);
  assert.deepEqual(log.ops.map((o) => o.seq), seqs);
  // Replaying the log onto the starting document gives the shared copy.
  const replay = { nodes: [node('a'), node('b', 300)], edges: [] };
  for (const o of log.ops) ops.applyOp(replay, o);
  assert.deepEqual(replay, doc.canvas);
});

test('an app update waits for web edits it has not taken in; edits to different cards both stay', async () => {
  const id = await newCanvas();
  // A viewer moves card b while the app, which has seen nothing (baseSeq 0), edits card a.
  assert.equal((await edit(id, { type: 'node.update', id: 'b', set: { x: 777 } })).status, 200);
  const appDoc = { nodes: [node('a', 0, { text: 'app text' }), node('b', 300)], edges: [] };
  const stale = await call(one, { method: 'PUT', owner: true, query: { id }, body: { canvas: appDoc, baseSeq: 0 } });
  assert.equal(stale.status, 409);
  // The app takes in the log, applies it to its file, and sends again.
  const log = (await call(opsRoute, { query: { id, after: '0' } })).body;
  for (const o of log.ops) ops.applyOp(appDoc, o);
  const ok = await call(one, { method: 'PUT', owner: true, query: { id }, body: { canvas: appDoc, baseSeq: log.opSeq } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const doc = await get(id);
  assert.equal(doc.canvas.nodes.find((n) => n.id === 'a').text, 'app text');
  assert.equal(doc.canvas.nodes.find((n) => n.id === 'b').x, 777);
  // The app's change is in the log as an edit to card a, marked as the app's, for viewers.
  const after = (await call(opsRoute, { query: { id, after: String(log.opSeq) } })).body;
  assert.deepEqual(after.ops.map((o) => [o.type, o.id, o.client]), [['node.update', 'a', 'app']]);
  assert.equal(ok.body.opSeq, after.opSeq);
});

test('a caller behind a trimmed log is told to take the copy as it is', async () => {
  const id = await newCanvas();
  for (let i = 0; i < ops.MAX_OPS + 5; i++) await edit(id, { type: 'node.update', id: 'a', set: { x: i } });
  const behind = (await call(opsRoute, { query: { id, after: '2' } })).body;
  assert.equal(behind.gap, true);
  const current = (await call(opsRoute, { query: { id, after: String(behind.opSeq - 1) } })).body;
  assert.equal(current.gap, false);
  assert.equal(current.ops.length, 1);
  const ahead = (await call(opsRoute, { query: { id, after: String(behind.opSeq + 10) } })).body;
  assert.equal(ahead.gap, true);
});

test('owner settings: editing off is enforced, on by default for new shares', async () => {
  const id = await newCanvas();
  assert.equal((await get(id)).editsEnabled, true);
  await call(one, { method: 'PUT', owner: true, query: { id }, body: { editsEnabled: false } });
  assert.equal((await edit(id, { type: 'node.update', id: 'a', set: { x: 1 } })).status, 403);
  const log = (await call(opsRoute, { query: { id, after: '0' } })).body;
  assert.deepEqual(log.ops.at(-1).set, { editsEnabled: false, movesEnabled: false });
  // A card made from a note keeps its text.
  const id2 = await newCanvas([node('f', 0, { almanacSource: 'file' })]);
  assert.equal((await edit(id2, { type: 'node.update', id: 'f', set: { text: 'x' } })).status, 400);
  assert.equal((await edit(id2, { type: 'node.update', id: 'f', set: { x: 5 } })).status, 200);
});

test('boards: add, edit, move, delete cards; moves still reach the old move log', async () => {
  const r = await call(create, { method: 'POST', owner: true, body: { title: 'B', board: { columns: [{ id: 'c1', title: 'To do', cards: [{ id: 'k1', title: 'One' }] }, { id: 'c2', title: 'Done', cards: [] }] } } });
  const id = r.body.id;
  assert.equal((await edit(id, { type: 'card.add', columnId: 'c1', card: { id: 'k2', title: 'Two', almanacAuthor: 'Ann' } })).status, 200);
  assert.equal((await edit(id, { type: 'card.update', id: 'k2', set: { notes: '**hi**' } })).status, 200);
  assert.equal((await edit(id, { type: 'card.move', id: 'k1', toColumn: 'c2', before: null })).status, 200);
  assert.equal((await edit(id, { type: 'node.add', node: node('x') })).status, 400);
  const doc = await get(id);
  assert.deepEqual(doc.board.columns.map((c) => c.cards.map((k) => k.id)), [['k2'], ['k1']]);
  assert.equal(doc.board.columns[0].cards[0].almanacAuthor, 'Ann');
  assert.equal(doc.moveSeq, 1);
  assert.equal((await edit(id, { type: 'card.delete', id: 'k2' })).status, 200);
  assert.equal((await edit(id, { type: 'card.delete', id: 'k2' })).status, 409);
});
