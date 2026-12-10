// Edits to a shared canvas or board, as operations. The service applies each one to its copy and
// keeps them in a numbered log; viewers poll the log to see each other's edits live, and Almanac
// Desk replays it onto its own file. The same code runs in the browser (viewer.html imports it).
//
// Canvas: node.add {node}, node.update {id, set}, node.delete {id}, edge.add {edge},
//         edge.update {id, set}, edge.delete {id}
// Board:  card.add {columnId, before, card}, card.update {id, set}, card.move {id, toColumn, before},
//         card.delete {id}
// Both:   meta {set: {title?, commentsEnabled?, editsEnabled?}}; reset {} (take the document as it is)
//
// In `set`, null removes the field. Later operations win, field by field.

export const MAX_OPS = 300;
export const MAX_LOG_BYTES = 1_500_000;
export const MAX_OP_BYTES = 400_000;

const SIDES = ['top', 'right', 'bottom', 'left'];
const ENDS = ['none', 'arrow'];
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const idOk = (v) => typeof v === 'string' && ID_RE.test(v);
const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : undefined);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const colorOk = (v) => typeof v === 'string' && /^([1-6]|#[0-9a-fA-F]{6})$/.test(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

// MARK: Applying

/** Applies one operation to a canvas ({nodes, edges}) or board ({columns}). False if it no longer fits. */
export function applyOp(doc, op) {
  if (!doc || !op) return false;
  switch (op.type) {
    case 'node.add': {
      if (!doc.nodes || doc.nodes.some((n) => n.id === op.node.id)) return false;
      doc.nodes.push(clone(op.node));
      return true;
    }
    case 'node.update': {
      const n = doc.nodes?.find((x) => x.id === op.id);
      if (!n) return false;
      setFields(n, op.set);
      return true;
    }
    case 'node.delete': {
      const before = doc.nodes?.length ?? 0;
      if (!doc.nodes) return false;
      doc.nodes = doc.nodes.filter((n) => n.id !== op.id);
      doc.edges = (doc.edges || []).filter((e) => e.fromNode !== op.id && e.toNode !== op.id);
      return doc.nodes.length !== before;
    }
    case 'edge.add': {
      if (!doc.edges || doc.edges.some((e) => e.id === op.edge.id)) return false;
      const ids = new Set(doc.nodes.map((n) => n.id));
      if (!ids.has(op.edge.fromNode) || !ids.has(op.edge.toNode)) return false;
      doc.edges.push(clone(op.edge));
      return true;
    }
    case 'edge.update': {
      const e = doc.edges?.find((x) => x.id === op.id);
      if (!e) return false;
      setFields(e, op.set);
      return true;
    }
    case 'edge.delete': {
      if (!doc.edges) return false;
      const before = doc.edges.length;
      doc.edges = doc.edges.filter((e) => e.id !== op.id);
      return doc.edges.length !== before;
    }
    case 'card.add': {
      const col = doc.columns?.find((c) => c.id === op.columnId);
      if (!col || findCard(doc, op.card.id)) return false;
      const at = op.before ? col.cards.findIndex((k) => k.id === op.before) : -1;
      if (at >= 0) col.cards.splice(at, 0, clone(op.card)); else col.cards.push(clone(op.card));
      return true;
    }
    case 'card.update': {
      const k = findCard(doc, op.id);
      if (!k) return false;
      setFields(k, op.set);
      return true;
    }
    case 'card.move':
      return moveCard(doc, op.id, op.toColumn, op.before ?? null);
    case 'card.delete': {
      for (const c of doc.columns || []) {
        const i = c.cards.findIndex((k) => k.id === op.id);
        if (i >= 0) { c.cards.splice(i, 1); return true; }
      }
      return false;
    }
    case 'meta':
    case 'reset':
      return true;
    default:
      return false;
  }
}

function setFields(target, set) {
  for (const [k, v] of Object.entries(set || {})) {
    if (k === 'id') continue;
    if (v === null) delete target[k]; else target[k] = clone(v);
  }
}

export function findCard(board, id) {
  for (const c of board.columns || []) { const k = c.cards.find((x) => x.id === id); if (k) return k; }
  return null;
}

/** Moves the card into `toColumn`, in front of `before` (or last). False if nothing matches. */
export function moveCard(board, cardId, toColumn, before) {
  const target = board.columns?.find((c) => c.id === toColumn);
  if (!target) return false;
  if (before === cardId) return !!findCard(board, cardId);
  let card = null;
  for (const c of board.columns) {
    const i = c.cards.findIndex((k) => k.id === cardId);
    if (i >= 0) { [card] = c.cards.splice(i, 1); break; }
  }
  if (!card) return false;
  const at = before ? target.cards.findIndex((k) => k.id === before) : -1;
  if (at >= 0) target.cards.splice(at, 0, card); else target.cards.push(card);
  return true;
}

// MARK: Checking what a viewer sends

/**
 * Cleans an operation from a viewer, against the document as the service has it. Returns
 * {op} or {error}. Viewers add text cards only; cards made from notes and images keep their text.
 */
export function cleanOp(raw, doc, kind) {
  if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string') return { error: 'Unknown change' };
  const t = raw.type;
  if (kind === 'canvas' && !t.startsWith('node.') && !t.startsWith('edge.')) return { error: 'Unknown change' };
  if (kind === 'board' && !t.startsWith('card.')) return { error: 'Unknown change' };
  const missing = { error: 'That card is no longer there. The page will catch up in a moment.', conflict: true };
  switch (t) {
    case 'node.add': {
      const n = raw.node || {};
      if (!idOk(n.id)) return { error: 'The card needs an id' };
      if (doc.nodes.length >= 2000) return { error: 'This canvas is full' };
      if (doc.nodes.some((x) => x.id === n.id)) return { error: 'That card already exists', conflict: true };
      const node = { id: n.id, type: 'text', text: str(n.text, 20000) ?? '' };
      for (const [k, min, max] of [['x', -1e6, 1e6], ['y', -1e6, 1e6], ['width', 40, 5000], ['height', 30, 5000]]) {
        const v = num(n[k], min, max);
        if (v === undefined) return { error: `The card needs a ${k}` };
        node[k] = v;
      }
      if (colorOk(n.color)) node.color = n.color;
      const author = str(n.almanacAuthor, 80)?.trim();
      if (author) node.almanacAuthor = author;
      return { op: { type: t, node } };
    }
    case 'node.update': {
      const n = doc.nodes.find((x) => x.id === raw.id);
      if (!n) return missing;
      const set = {};
      const s = raw.set || {};
      for (const [k, min, max] of [['x', -1e6, 1e6], ['y', -1e6, 1e6], ['width', 40, 5000], ['height', 30, 5000]]) {
        if (k in s) { const v = num(s[k], min, max); if (v === undefined) return { error: `Bad ${k}` }; set[k] = v; }
      }
      if ('color' in s) { if (s.color === null) set.color = null; else if (colorOk(s.color)) set.color = s.color; }
      if ('text' in s) {
        if (n.type !== 'text' || n.almanacSource) return { error: 'This card shows a note or file and can only be moved here.' };
        set.text = str(s.text, 20000) ?? '';
      }
      if (n.type === 'group' && Object.keys(set).some((k) => k !== 'color')) return { error: 'Groups stay put on the web' };
      if (!Object.keys(set).length) return { error: 'Nothing to change' };
      return { op: { type: t, id: n.id, set } };
    }
    case 'node.delete': {
      const n = doc.nodes.find((x) => x.id === raw.id);
      if (!n) return missing;
      if (n.type === 'group') return { error: 'Groups stay put on the web' };
      return { op: { type: t, id: n.id } };
    }
    case 'edge.add': {
      const e = raw.edge || {};
      if (!idOk(e.id) || !idOk(e.fromNode) || !idOk(e.toNode) || e.fromNode === e.toNode) return { error: 'Pick two cards to connect' };
      if (doc.edges.length >= 4000) return { error: 'This canvas has too many connections' };
      if (doc.edges.some((x) => x.id === e.id)) return { error: 'That connection already exists', conflict: true };
      const ids = new Set(doc.nodes.map((n) => n.id));
      if (!ids.has(e.fromNode) || !ids.has(e.toNode)) return missing;
      const edge = { id: e.id, fromNode: e.fromNode, toNode: e.toNode };
      if (SIDES.includes(e.fromSide)) edge.fromSide = e.fromSide;
      if (SIDES.includes(e.toSide)) edge.toSide = e.toSide;
      if (ENDS.includes(e.toEnd)) edge.toEnd = e.toEnd;
      if (colorOk(e.color)) edge.color = e.color;
      const label = str(e.label, 200)?.trim();
      if (label) edge.label = label;
      return { op: { type: t, edge } };
    }
    case 'edge.update': {
      const e = doc.edges.find((x) => x.id === raw.id);
      if (!e) return missing;
      const s = raw.set || {}, set = {};
      if ('label' in s) set.label = s.label === null || !String(s.label).trim() ? null : str(s.label, 200);
      if ('color' in s) { if (s.color === null) set.color = null; else if (colorOk(s.color)) set.color = s.color; }
      if (!Object.keys(set).length) return { error: 'Nothing to change' };
      return { op: { type: t, id: e.id, set } };
    }
    case 'edge.delete': {
      if (!doc.edges.some((x) => x.id === raw.id)) return missing;
      return { op: { type: t, id: raw.id } };
    }
    case 'card.add': {
      const k = raw.card || {};
      if (!idOk(k.id)) return { error: 'The card needs an id' };
      if (!doc.columns.some((c) => c.id === raw.columnId)) return { error: 'That column is no longer there', conflict: true };
      if (findCard(doc, k.id)) return { error: 'That card already exists', conflict: true };
      if (doc.columns.reduce((s, c) => s + c.cards.length, 0) >= 2000) return { error: 'This board is full' };
      const title = str(k.title, 500)?.trim();
      if (!title) return { error: 'Give the card a title' };
      const card = { id: k.id, title };
      const notes = str(k.notes, 20000);
      if (notes?.trim()) card.notes = notes;
      if (colorOk(k.color)) card.color = k.color;
      const author = str(k.almanacAuthor, 80)?.trim();
      if (author) card.almanacAuthor = author;
      const before = idOk(raw.before) && doc.columns.find((c) => c.id === raw.columnId).cards.some((x) => x.id === raw.before) ? raw.before : null;
      return { op: { type: t, columnId: raw.columnId, before, card } };
    }
    case 'card.update': {
      if (!findCard(doc, raw.id)) return missing;
      const s = raw.set || {}, set = {};
      if ('title' in s) { const title = str(s.title, 500)?.trim(); if (!title) return { error: 'Give the card a title' }; set.title = title; }
      if ('notes' in s) set.notes = s.notes === null || !String(s.notes).trim() ? null : str(s.notes, 20000);
      if ('color' in s) { if (s.color === null) set.color = null; else if (colorOk(s.color)) set.color = s.color; }
      if (!Object.keys(set).length) return { error: 'Nothing to change' };
      return { op: { type: t, id: raw.id, set } };
    }
    case 'card.move': {
      if (!idOk(raw.id) || !idOk(raw.toColumn)) return { error: 'cardId and toColumn are required' };
      if (!findCard(doc, raw.id) || !doc.columns.some((c) => c.id === raw.toColumn)) return missing;
      const before = raw.before == null ? null : raw.before;
      if (before !== null && !idOk(before)) return { error: 'Bad position' };
      return { op: { type: t, id: raw.id, toColumn: raw.toColumn, before } };
    }
    case 'card.delete': {
      if (!findCard(doc, raw.id)) return missing;
      return { op: { type: t, id: raw.id } };
    }
    default:
      return { error: 'Unknown change' };
  }
}

// MARK: Owner updates as operations

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function fieldDiff(a, b) {
  const set = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === 'id') continue;
    if (!(k in b)) set[k] = null;
    else if (!same(a[k], b[k])) set[k] = b[k];
  }
  return Object.keys(set).length ? set : null;
}

/** The operations that turn canvas `a` into canvas `b`. */
export function diffCanvas(a, b) {
  const ops = [];
  const an = new Map(a.nodes.map((n) => [n.id, n])), bn = new Map(b.nodes.map((n) => [n.id, n]));
  const ae = new Map(a.edges.map((e) => [e.id, e])), be = new Map(b.edges.map((e) => [e.id, e]));
  for (const e of a.edges) if (!be.has(e.id)) ops.push({ type: 'edge.delete', id: e.id });
  for (const n of a.nodes) if (!bn.has(n.id)) ops.push({ type: 'node.delete', id: n.id });
  for (const n of b.nodes) {
    const old = an.get(n.id);
    if (!old) ops.push({ type: 'node.add', node: n });
    else { const set = fieldDiff(old, n); if (set) ops.push({ type: 'node.update', id: n.id, set }); }
  }
  for (const e of b.edges) {
    const old = ae.get(e.id);
    if (!old) ops.push({ type: 'edge.add', edge: e });
    else { const set = fieldDiff(old, e); if (set) ops.push({ type: 'edge.update', id: e.id, set }); }
  }
  return ops;
}

/** The operations that turn board `a` into board `b`. Column changes are a reset. */
export function diffBoard(a, b) {
  const colKey = (bd) => JSON.stringify(bd.columns.map((c) => [c.id, c.title, c.color ?? null]));
  if (colKey(a) !== colKey(b)) return [{ type: 'reset' }];
  const ops = [];
  const sim = clone(a);
  const bCards = new Map();
  for (const c of b.columns) for (const k of c.cards) bCards.set(k.id, k);
  for (const c of a.columns) for (const k of c.cards) if (!bCards.has(k.id)) { ops.push({ type: 'card.delete', id: k.id }); applyOp(sim, ops.at(-1)); }
  for (const c of b.columns) {
    for (const k of c.cards) {
      const old = findCard(sim, k.id);
      if (!old) { ops.push({ type: 'card.add', columnId: c.id, before: null, card: k }); applyOp(sim, ops.at(-1)); }
      else { const set = fieldDiff(old, k); if (set) { ops.push({ type: 'card.update', id: k.id, set }); applyOp(sim, ops.at(-1)); } }
    }
  }
  // Order: from the end of each column, put each card in front of the one after it.
  for (const c of b.columns) {
    let before = null;
    for (let i = c.cards.length - 1; i >= 0; i--) {
      const id = c.cards[i].id;
      const at = placeOf(sim, id);
      if (!at || at.col !== c.id || at.next !== before) {
        const op = { type: 'card.move', id, toColumn: c.id, before };
        ops.push(op); applyOp(sim, op);
      }
      before = id;
    }
  }
  return ops;
}

export function placeOf(board, id) {
  for (const c of board.columns) {
    const i = c.cards.findIndex((k) => k.id === id);
    if (i >= 0) return { col: c.id, next: c.cards[i + 1]?.id ?? null };
  }
  return null;
}

/** Adds numbered operations to a log, keeping it under MAX_OPS and MAX_LOG_BYTES. */
export function trimLog(ops) {
  let out = ops.slice(-MAX_OPS);
  let size = JSON.stringify(out).length;
  while (out.length > 1 && size > MAX_LOG_BYTES) {
    size -= JSON.stringify(out[0]).length + 1;
    out = out.slice(1);
  }
  return out;
}

/** The operations after `after`, and whether the log is missing some of them. */
export function opsAfter(log, after) {
  const ops = (log.ops || []).filter((o) => o.seq > after);
  const opSeq = log.opSeq || 0;
  const expected = after + 1;
  const gap = after > opSeq || (ops.length ? ops[0].seq > expected : opSeq > after);
  return { opSeq, ops, gap };
}
