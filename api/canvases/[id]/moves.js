import { validId, send, readJson, getCanvas, saveCanvas, isOwner } from '../../../lib/store.js';
import { cleanMove, moveCard, logMove } from '../../../lib/board.js';

// GET: the move log after ?after=<seq> (Almanac Desk replays it onto its own board).
// POST: anyone with the link moves a card on a shared board, unless the owner turned moves off.
export default async function handler(req, res) {
  const { id } = req.query;
  if (!validId(id)) return send(res, 404, { error: 'Not found' });
  try {
    const rec = await getCanvas(id);
    if (!rec || rec.kind !== 'board' || !rec.board) return send(res, 404, { error: 'Not found' });
    if (req.method === 'GET') {
      const after = Number.parseInt(req.query.after, 10) || 0;
      const moves = (rec.moves || []).filter((m) => m.seq > after);
      // If the log was trimmed past `after`, say so: the caller should take the board as it is.
      const oldest = rec.moves?.[0]?.seq ?? (rec.moveSeq || 0) + 1;
      return send(res, 200, { moveSeq: rec.moveSeq || 0, moves, gap: after > 0 && after < oldest - 1 });
    }
    if (req.method === 'POST') {
      if (rec.movesEnabled === false && !isOwner(req)) return send(res, 403, { error: 'Moving cards is turned off for this board' });
      const move = cleanMove(await readJson(req));
      if (!move) return send(res, 400, { error: 'cardId and toColumn are required' });
      if (!moveCard(rec.board, move)) return send(res, 409, { error: 'That card or column is no longer on the board. Reload to see the latest.' });
      const now = new Date().toISOString();
      const seq = logMove(rec, move, now);
      rec.updatedAt = now;
      await saveCanvas(rec);
      return send(res, 200, { seq, board: rec.board, updatedAt: now });
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
