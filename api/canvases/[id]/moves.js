import { validId, send, readJson, getCanvas, isOwner } from '../../../lib/store.js';
import { cleanMove } from '../../../lib/board.js';
import { viewerEdit } from '../../../lib/edit.js';

// GET: the move log after ?after=<seq> (older Almanac Desk builds replay it onto their board).
// POST: anyone with the link moves a card on a shared board. Each move also goes in the change log
// (see ops.js), like every other edit.
export default async function handler(req, res) {
  const { id } = req.query;
  if (!validId(id)) return send(res, 404, { error: 'Not found' });
  try {
    if (req.method === 'GET') {
      const rec = await getCanvas(id);
      if (!rec || rec.kind !== 'board' || !rec.board) return send(res, 404, { error: 'Not found' });
      const after = Number.parseInt(req.query.after, 10) || 0;
      const moves = (rec.moves || []).filter((m) => m.seq > after);
      // If the log was trimmed past `after`, say so: the caller should take the board as it is.
      const oldest = rec.moves?.[0]?.seq ?? (rec.moveSeq || 0) + 1;
      return send(res, 200, { moveSeq: rec.moveSeq || 0, moves, gap: after > 0 && after < oldest - 1 });
    }
    if (req.method === 'POST') {
      const move = cleanMove(await readJson(req));
      if (!move) return send(res, 400, { error: 'cardId and toColumn are required' });
      const [status, body] = await viewerEdit(id, {
        op: { type: 'card.move', id: move.cardId, toColumn: move.toColumn, before: move.before }, name: move.name,
      }, { owner: isOwner(req) });
      if (status !== 200) return send(res, status, { error: body.error });
      return send(res, 200, { seq: body.moveSeq, board: body.board });
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
