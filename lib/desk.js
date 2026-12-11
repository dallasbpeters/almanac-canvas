// Almanac Desk's tasks and notes for the connector (/api/mcp).
//
// The Mac sends a snapshot (desk/snapshot.json): open tasks, tasks done in the last two weeks, the
// day's focus, an index of notes, and the text of recent notes. Reads answer from it.
// Changes go in a queue (desk/actions.json). Almanac Desk on the Mac takes them about every 15
// seconds, does them with the almanac-tasks command (or in the notes folder), and sends back the
// result and a new snapshot. A tool that changes something waits a little for that result.
import { readPath, readPathMeta, putJson, newId } from './store.js';

const SNAPSHOT = 'desk/snapshot.json';
const ACTIONS = 'desk/actions.json';

const notFound = (e) => e?.name === 'BlobNotFoundError';
const isConflict = (e) => e?.name === 'BlobPreconditionFailedError' || /precondition|already exists/i.test(String(e?.message));

export async function readSnapshot() {
  try { return await readPath(SNAPSHOT); } catch (e) { if (notFound(e)) return null; throw e; }
}

export async function saveSnapshot(snapshot) {
  await putJson(SNAPSHOT, { ...snapshot, receivedAt: new Date().toISOString() });
}

// MARK: The queue

async function readQueue() {
  try { return (await readPathMeta(ACTIONS)) || { value: { actions: [] } }; } catch (e) { if (notFound(e)) return { value: { actions: [] } }; throw e; }
}

async function changeQueue(change) {
  for (let i = 0; i < 8; i++) {
    const got = await readQueue();
    const queue = got.value;
    const result = change(queue);
    const dayAgo = Date.now() - 864e5;
    queue.actions = queue.actions.filter((a) => a.status === 'pending' || Date.parse(a.doneAt || a.at) > dayAgo).slice(-100);
    try {
      await putJson(ACTIONS, queue, got.etag);
      return result;
    } catch (e) {
      if (!isConflict(e)) throw e;
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
    }
  }
  throw new Error('Could not save the change. Try again.');
}

export async function enqueue(type, args) {
  const action = { id: newId(9), type, args, at: new Date().toISOString(), status: 'pending' };
  await changeQueue((q) => { q.actions.push(action); });
  return action;
}

export async function pendingActions() {
  return (await readQueue()).value.actions.filter((a) => a.status === 'pending');
}

/** The Mac's results: [{id, ok, output}]. */
export async function finishActions(results) {
  return changeQueue((q) => {
    let n = 0;
    for (const r of results) {
      const a = q.actions.find((x) => x.id === r.id);
      if (!a || a.status !== 'pending') continue;
      a.status = r.ok ? 'done' : 'failed';
      a.output = String(r.output ?? '').slice(0, 200_000);
      a.doneAt = new Date().toISOString();
      n++;
    }
    return n;
  });
}

/** Waits for the Mac to do an action. Returns it when done or failed, or null on timeout. */
export async function waitFor(id, ms = 18000, every = 1500) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, every));
    const a = (await readQueue()).value.actions.find((x) => x.id === id);
    if (a && a.status !== 'pending') return a;
  }
  return null;
}

// MARK: Reading the snapshot

/** Today's date where the Mac is. */
export function todayIn(snapshot, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: snapshot?.timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch { return now.toISOString().slice(0, 10); }
}

export function age(snapshot, now = Date.now()) {
  if (!snapshot?.generatedAt) return 'never';
  const m = Math.round((now - Date.parse(snapshot.generatedAt)) / 60e3);
  return m < 1 ? 'just now' : m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

const open = (t) => t.status === 'open';

export function view(tasks, name, today, query) {
  let out = tasks;
  switch (name) {
    case 'today': out = tasks.filter((t) => open(t) && !t.inbox && !t.waitingOn && t.due && t.due <= today); break;
    case 'inbox': out = tasks.filter((t) => open(t) && t.inbox); break;
    case 'waiting': out = tasks.filter((t) => open(t) && t.waitingOn); break;
    case 'done': out = tasks.filter((t) => t.status === 'done').sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || '')); break;
    case 'all': break;
    default: out = tasks.filter((t) => open(t) && !t.inbox && !t.waitingOn);
  }
  if (name !== 'done') out = [...out].sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || (a.quadrant || 5) - (b.quadrant || 5));
  if (query) {
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    out = out.filter((t) => words.every((w) => `${t.title} ${t.notes || ''} ${t.requester || ''} ${t.waitingOn || ''}`.toLowerCase().includes(w)));
  }
  return out;
}

export function findTask(tasks, ref) {
  const r = String(ref || '').trim().toLowerCase();
  if (!r) return null;
  return tasks.find((t) => t.id === r)
    || tasks.filter((t) => t.id.startsWith(r)).at(0)
    || tasks.find((t) => t.title.toLowerCase() === r)
    || tasks.filter(open).find((t) => t.title.toLowerCase().includes(r))
    || tasks.find((t) => t.title.toLowerCase().includes(r))
    || null;
}

export function line(t, today) {
  const bits = [];
  if (t.status !== 'open') bits.push(t.status);
  if (t.due) bits.push(t.due < today && t.status === 'open' ? `overdue ${t.due}` : t.due === today ? 'today' : `due ${t.due}`);
  if (t.waitingOn) bits.push(`waiting on ${t.waitingOn}`);
  if (t.inbox) bits.push('inbox');
  if (t.quadrant) bits.push(`Q${t.quadrant}`);
  if (t.requester) bits.push(`for ${t.requester}`);
  return `- ${t.title} [${t.id}]${bits.length ? ` (${bits.join(', ')})` : ''}`;
}

export function full(t) {
  const rows = [`# ${t.title}`, `id: ${t.id}`, `status: ${t.status}`];
  for (const [k, label] of [['due', 'due'], ['quadrant', 'quadrant'], ['requester', 'requested by'], ['waitingOn', 'waiting on'],
    ['sourceRef', 'link'], ['source', 'source'], ['completedAt', 'done at'], ['createdAt', 'added'], ['doneLooksLike', 'done looks like'], ['outOfScope', 'out of scope']]) {
    if (t[k] != null && t[k] !== '') rows.push(`${label}: ${t[k]}`);
  }
  if (t.inbox) rows.push('in the Inbox (not sorted yet)');
  if (t.notes) rows.push('', t.notes);
  return rows.join('\n');
}

export function searchNotes(snapshot, query, limit = 15) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const texts = new Map((snapshot?.notes || []).map((n) => [n.path, n.text || '']));
  const hits = [];
  for (const n of snapshot?.noteIndex || []) {
    const hay = `${n.path} ${n.title || ''}`.toLowerCase();
    const text = (texts.get(n.path) || '').toLowerCase();
    const inName = words.filter((w) => hay.includes(w)).length;
    const inText = words.filter((w) => text.includes(w)).length;
    if (words.length && inName + inText < words.length) continue;
    let snippet = '';
    const at = words.length ? text.indexOf(words[0]) : -1;
    if (at >= 0) snippet = (texts.get(n.path) || '').slice(Math.max(0, at - 80), at + 160).replace(/\s+/g, ' ').trim();
    hits.push({ ...n, score: inName * 3 + inText, snippet });
  }
  return hits.sort((a, b) => b.score - a.score || (b.modified || '').localeCompare(a.modified || '')).slice(0, limit);
}

/** A note path from the user: inside the notes folder, Markdown, no tricks. */
export function cleanNotePath(p) {
  let s = String(p || '').trim().replace(/^\/+/, '').replace(/^memory\//, '');
  if (!s) return null;
  if (!s.endsWith('.md')) s += '.md';
  if (s.length > 300 || s.split('/').some((part) => !part || part === '.' || part === '..' || part.startsWith('.')) || /[\0\\]/.test(s)) return null;
  return s;
}
