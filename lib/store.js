import { put, list, del, get } from '@vercel/blob';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const ID_RE = /^[A-Za-z0-9_-]{12,32}$/;
export const MAX_COMMENTS = 500;

export function newId(bytes = 12) {
  return randomBytes(bytes).toString('base64url');
}

export function validId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

export function isOwner(req) {
  const token = process.env.SHARE_TOKEN || '';
  const header = req.headers.authorization || '';
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || !given) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function baseUrl(req) {
  const proto = req.headers['x-forwarded-proto'] || 'https';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  if (body === undefined) return res.end();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

// Stores made by the CLI can be private; stores made by the Deploy button may be public.
// Use BLOB_ACCESS if set, otherwise try private and fall back to public once.
let access = process.env.BLOB_ACCESS === 'public' || process.env.BLOB_ACCESS === 'private' ? process.env.BLOB_ACCESS : null;

async function withAccess(fn) {
  if (access) return fn(access);
  try {
    const r = await fn('private');
    access = 'private';
    return r;
  } catch (e) {
    if (!/access|public|private/i.test(String(e?.message))) throw e;
    const r = await fn('public');
    access = 'public';
    return r;
  }
}

export async function readPath(pathname) {
  return (await readPathMeta(pathname))?.value ?? null;
}

/** The blob's JSON and its ETag, for a write that only goes through if nobody wrote in between. */
export async function readPathMeta(pathname) {
  const r = await withAccess((a) => get(pathname, { access: a, useCache: false }));
  if (!r || r.statusCode !== 200) return null;
  // A compressed read comes back with a weak ETag (W/"..."); a conditional write wants the strong one.
  return { value: JSON.parse(await new Response(r.stream).text()), etag: r.blob?.etag?.replace(/^W\//, '') };
}

const isConflict = (e) => e?.name === 'BlobPreconditionFailedError' || /precondition|already exists/i.test(String(e?.message));

export async function putJson(pathname, value, etag) {
  await withAccess((a) => put(pathname, JSON.stringify(value), {
    access: a,
    addRandomSuffix: false,
    contentType: 'application/json',
    ...(etag ? { ifMatch: etag } : { allowOverwrite: true }),
  }));
}

const canvasPath = (id) => `canvases/${id}.json`;
const commentPrefix = (id) => `comments/${id}/`;
const opsPath = (id) => `ops/${id}.json`;

export async function getCanvas(id) {
  try {
    return await readPath(canvasPath(id));
  } catch (e) {
    if (e?.name === 'BlobNotFoundError') return null;
    throw e;
  }
}

export async function saveCanvas(record) {
  await putJson(canvasPath(record.id), record);
}

/**
 * Reads the record, lets `change` edit it, and saves it only if nobody saved in between (otherwise
 * reads it again and retries). `change` returns a result, or `undefined` to save nothing.
 * Returns {rec, result}, or null when the record is gone.
 */
export async function updateCanvas(id, change, tries = 6) {
  for (let i = 0; i < tries; i++) {
    let got;
    try { got = await readPathMeta(canvasPath(id)); } catch (e) { if (e?.name === 'BlobNotFoundError') return null; throw e; }
    if (!got) return null;
    const result = await change(got.value);
    if (result === undefined || result?.skipSave) return { rec: got.value, result };
    try {
      await putJson(canvasPath(id), got.value, got.etag);
      return { rec: got.value, result };
    } catch (e) {
      if (!isConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
    }
  }
  throw new Error('Too many people changed this at once. Try again.');
}

/** The change log: {opSeq, ops}. */
export async function readOps(id) {
  try {
    return (await readPath(opsPath(id))) || { opSeq: 0, ops: [] };
  } catch (e) {
    if (e?.name === 'BlobNotFoundError') return { opSeq: 0, ops: [] };
    throw e;
  }
}

/** Adds numbered operations to the change log, in order, trimmed by `trim`. Returns the new log. */
export async function appendOps(id, ops, trim) {
  for (let i = 0; i < 8; i++) {
    let got = null;
    try { got = await readPathMeta(opsPath(id)); } catch (e) { if (e?.name !== 'BlobNotFoundError') throw e; }
    const log = got?.value || { opSeq: 0, ops: [] };
    const seen = new Set(log.ops.map((o) => o.seq));
    const merged = [...log.ops, ...ops.filter((o) => !seen.has(o.seq))].sort((a, b) => a.seq - b.seq);
    const next = { opSeq: Math.max(log.opSeq || 0, ...merged.map((o) => o.seq)), ops: trim(merged) };
    try {
      if (got) await putJson(opsPath(id), next, got.etag);
      else await withAccess((a) => put(opsPath(id), JSON.stringify(next), { access: a, addRandomSuffix: false, contentType: 'application/json' }));
      return next;
    } catch (e) {
      if (!isConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 30 + Math.random() * 100));
    }
  }
  throw new Error('Could not record the change');
}

async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    out.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function deleteCanvas(id) {
  const blobs = [...(await listAll(commentPrefix(id))), ...(await listAll(canvasPath(id))), ...(await listAll(opsPath(id)))];
  if (blobs.length) await del(blobs.map((b) => b.url));
}

export async function listComments(id) {
  const blobs = await listAll(commentPrefix(id));
  const comments = await Promise.all(blobs.map((b) => readPath(b.pathname).catch(() => null)));
  return comments.filter(Boolean).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function countComments(id) {
  return (await listAll(commentPrefix(id))).length;
}

export async function addComment(id, comment) {
  await withAccess((a) => put(`${commentPrefix(id)}${comment.createdAt.replace(/[:.]/g, '-')}_${comment.id}.json`, JSON.stringify(comment), {
    access: a,
    addRandomSuffix: false,
    contentType: 'application/json',
  }));
}

const commentPath = (id, comment) => `${commentPrefix(id)}${comment.createdAt.replace(/[:.]/g, '-')}_${comment.id}.json`;

/** Saves a comment again, for example with the Slack message it was posted as. */
export async function updateComment(id, comment) {
  await putJson(commentPath(id, comment), comment);
}

export async function deleteComment(id, commentId) {
  const blobs = await listAll(commentPrefix(id));
  const match = blobs.filter((b) => b.pathname.endsWith(`_${commentId}.json`));
  if (!match.length) return false;
  // Deleting the first comment of a thread deletes its replies too.
  const replies = (await Promise.all(blobs.filter((b) => !match.includes(b)).map(async (b) => {
    const c = await readPath(b.pathname).catch(() => null);
    return c?.parentId === commentId ? b : null;
  }))).filter(Boolean);
  await del([...match, ...replies].map((b) => b.url));
  return true;
}
