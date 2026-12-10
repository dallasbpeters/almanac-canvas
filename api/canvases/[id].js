import { validId, isOwner, baseUrl, send, readJson, getCanvas, deleteCanvas } from '../../lib/store.js';
import { cleanCanvas, cleanBoard, cleanTitle } from '../../lib/validate.js';
import { ownerUpdate, editable, movable, kindOf } from '../../lib/edit.js';

export default async function handler(req, res) {
  const { id } = req.query;
  if (!validId(id)) return send(res, 404, { error: 'Not found' });
  try {
    if (req.method === 'GET') {
      const rec = await getCanvas(id);
      if (!rec) return send(res, 404, { error: 'Not found' });
      const { id: rid, title, canvas, board, commentsEnabled, updatedAt } = rec;
      const kind = kindOf(rec);
      const extra = kind === 'board' ? { movesEnabled: movable(rec), moveSeq: rec.moveSeq || 0 } : {};
      return send(res, 200, { id: rid, kind, title, canvas, board, commentsEnabled, editsEnabled: editable(rec), opSeq: rec.opSeq || 0, updatedAt, ...extra });
    }
    if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
    if (req.method === 'PUT') {
      const body = await readJson(req);
      // With baseSeq, Almanac Desk says which web edits its file already has.
      const baseSeq = Number.isInteger(body.baseSeq) ? body.baseSeq : null;
      const [status, out] = await ownerUpdate(id, baseSeq, (rec) => {
        if (body.board !== undefined) {
          const board = cleanBoard(body.board);
          if (!board) return 'board must have a columns array of cards';
          rec.kind = 'board';
          rec.board = board;
          delete rec.canvas;
        }
        if (body.canvas !== undefined && body.board === undefined) {
          const canvas = cleanCanvas(body.canvas);
          if (!canvas) return 'canvas must have nodes and edges arrays';
          rec.canvas = canvas;
        }
        if (body.title !== undefined) rec.title = cleanTitle(body.title);
        if (typeof body.commentsEnabled === 'boolean') rec.commentsEnabled = body.commentsEnabled;
        if (typeof body.editsEnabled === 'boolean') rec.editsEnabled = body.editsEnabled;
        if (typeof body.movesEnabled === 'boolean') rec.movesEnabled = body.movesEnabled;
        return null;
      });
      if (status !== 200) return send(res, status, out);
      const rec = out.rec;
      return send(res, 200, { id, url: `${baseUrl(req)}/c/${id}`, moveSeq: rec.moveSeq || 0, opSeq: out.opSeq, editsEnabled: editable(rec) });
    }
    if (req.method === 'DELETE') {
      await deleteCanvas(id);
      return send(res, 204);
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
