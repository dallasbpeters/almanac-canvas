// Changing a shared copy: one edit from a viewer, or a whole new version from the owner's app.
// Either way the record is saved only if nobody saved in between, and every change goes into the
// change log (ops/<id>.json) so viewers and Almanac Desk can catch up.

import { updateCanvas, appendOps } from './store.js';
import { applyOp, cleanOp, diffCanvas, diffBoard, trimLog, opsAfter, MAX_OP_BYTES } from './ops.js';
import { logMove } from './board.js';

export const kindOf = (rec) => rec.kind || 'canvas';
export const docOf = (rec) => (kindOf(rec) === 'board' ? rec.board : rec.canvas);

/** Whether anyone with the link can edit. Shares from before editing existed: canvases yes, boards as their moves setting. */
export function editable(rec) {
  if (typeof rec.editsEnabled === 'boolean') return rec.editsEnabled;
  return kindOf(rec) === 'board' ? rec.movesEnabled !== false : true;
}
export const movable = (rec) => rec.movesEnabled !== false && rec.editsEnabled !== false;

const cleanName = (v) => (typeof v === 'string' ? v.trim().slice(0, 80) : '') || undefined;
const cleanTag = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : undefined);

/** A huge operation (a big image, say) goes in the log as a reset: viewers reload the copy instead. */
function forLog(op) {
  return JSON.stringify(op).length > MAX_OP_BYTES ? { seq: op.seq, at: op.at, type: 'reset' } : op;
}

/**
 * One edit from someone with the link: {op, opId, client, name, after}. Returns [status, body].
 * The body has the edit's number and every logged edit after `after`, so the page catches up at once.
 */
export async function viewerEdit(id, body, { owner = false } = {}) {
  const after = Number.isInteger(body?.after) ? body.after : null;
  const out = await updateCanvas(id, (rec) => {
    const kind = kindOf(rec);
    const doc = docOf(rec);
    if (!doc) return { status: 404, error: 'Not found', skipSave: true };
    const isMove = body?.op?.type === 'card.move';
    if (!owner && !(isMove ? movable(rec) : editable(rec))) {
      return { status: 403, error: `Editing is turned off for this ${kind}`, skipSave: true };
    }
    const cleaned = cleanOp(body?.op, doc, kind);
    if (cleaned.error) return { status: cleaned.conflict ? 409 : 400, error: cleaned.error, skipSave: true };
    if (!applyOp(doc, cleaned.op)) return { status: 409, error: 'That changed while you were editing. The page will catch up in a moment.', skipSave: true };
    const at = new Date().toISOString();
    const seq = (rec.opSeq || 0) + 1;
    rec.opSeq = seq;
    rec.updatedAt = at;
    const op = { seq, at, ...cleaned.op, opId: cleanTag(body.opId), client: cleanTag(body.client), name: cleanName(body.name) };
    // Older Almanac Desk builds read moves from the move log.
    if (isMove) logMove(rec, { cardId: op.id, toColumn: op.toColumn, before: op.before, name: op.name }, at);
    return { status: 200, op };
  });
  if (!out) return [404, { error: 'Not found' }];
  const { result, rec } = out;
  if (result.error) return [result.status, { error: result.error, opSeq: rec.opSeq || 0 }];
  const log = await appendOps(id, [forLog(result.op)], trimLog);
  const tail = after === null ? { opSeq: log.opSeq, ops: [], gap: false } : opsAfter(log, after);
  return [200, { seq: result.op.seq, ...tail, ...(kindOf(rec) === 'board' ? { board: rec.board, moveSeq: rec.moveSeq || 0 } : {}) }];
}

/**
 * The owner's app sends a new version (and settings). With `baseSeq`, it is refused (409) while
 * the log has edits the app has not taken in yet, so a web edit is never overwritten.
 * `apply(rec)` sets the new document and settings on the record and returns nothing.
 */
export async function ownerUpdate(id, baseSeq, apply) {
  const out = await updateCanvas(id, (rec) => {
    if (Number.isInteger(baseSeq) && (rec.opSeq || 0) > baseSeq) {
      return { status: 409, error: 'The shared copy has newer edits. Take them in first.', skipSave: true };
    }
    const before = { kind: kindOf(rec), doc: JSON.parse(JSON.stringify(docOf(rec) || null)), meta: metaOf(rec) };
    const err = apply(rec);
    if (err) return { status: 400, error: err, skipSave: true };
    const kind = kindOf(rec), doc = docOf(rec);
    let ops;
    if (before.kind !== kind || !before.doc) ops = [{ type: 'reset' }];
    else ops = kind === 'board' ? diffBoard(before.doc, doc) : diffCanvas(before.doc, doc);
    if (ops.length > 200 || JSON.stringify(ops).length > MAX_OP_BYTES * 2) ops = [{ type: 'reset' }];
    const meta = metaOf(rec);
    const set = {};
    for (const k of Object.keys(meta)) if (meta[k] !== before.meta[k]) set[k] = meta[k];
    if (Object.keys(set).length) ops.push({ type: 'meta', set });
    const at = new Date().toISOString();
    rec.updatedAt = at;
    let seq = rec.opSeq || 0;
    const stamped = ops.map((o) => ({ seq: ++seq, at, ...o, client: 'app' }));
    rec.opSeq = seq;
    return { status: 200, ops: stamped };
  });
  if (!out) return [404, { error: 'Not found' }];
  const { result, rec } = out;
  if (result.error) return [result.status, { error: result.error, opSeq: rec.opSeq || 0 }];
  if (result.ops.length) await appendOps(id, result.ops.map(forLog), trimLog);
  return [200, { rec, opSeq: rec.opSeq || 0 }];
}

function metaOf(rec) {
  return { title: rec.title, commentsEnabled: rec.commentsEnabled !== false, editsEnabled: editable(rec), movesEnabled: movable(rec) };
}
