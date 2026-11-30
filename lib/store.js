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

async function readPath(pathname) {
  const r = await withAccess((a) => get(pathname, { access: a, useCache: false }));
  if (!r || r.statusCode !== 200) return null;
  return JSON.parse(await new Response(r.stream).text());
}

const canvasPath = (id) => `canvases/${id}.json`;
const commentPrefix = (id) => `comments/${id}/`;

export async function getCanvas(id) {
  try {
    return await readPath(canvasPath(id));
  } catch (e) {
    if (e?.name === 'BlobNotFoundError') return null;
    throw e;
  }
}

export async function saveCanvas(record) {
  await withAccess((a) => put(canvasPath(record.id), JSON.stringify(record), {
    access: a,
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  }));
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
  const blobs = [...(await listAll(commentPrefix(id))), ...(await listAll(canvasPath(id)))];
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

export async function deleteComment(id, commentId) {
  const blobs = await listAll(commentPrefix(id));
  const match = blobs.filter((b) => b.pathname.endsWith(`_${commentId}.json`));
  if (match.length) await del(match.map((b) => b.url));
  return match.length > 0;
}
