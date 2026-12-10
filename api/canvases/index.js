import { newId, isOwner, baseUrl, send, readJson, saveCanvas } from '../../lib/store.js';
import { cleanCanvas, cleanBoard, cleanTitle } from '../../lib/validate.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    // A board (columns of cards) or a canvas (nodes and edges).
    const board = body.board !== undefined ? cleanBoard(body.board) : null;
    const canvas = board ? null : cleanCanvas(body.canvas);
    if (body.board !== undefined && !board) return send(res, 400, { error: 'board must have a columns array of cards' });
    if (!board && !canvas) return send(res, 400, { error: 'canvas must have nodes and edges arrays' });
    const now = new Date().toISOString();
    const record = {
      id: newId(),
      kind: board ? 'board' : 'canvas',
      title: cleanTitle(body.title),
      ...(board ? { board } : { canvas }),
      commentsEnabled: body.commentsEnabled !== false,
      editsEnabled: body.editsEnabled !== false,
      opSeq: 0,
      ...(board ? { movesEnabled: body.movesEnabled !== false, moveSeq: 0 } : {}),
      createdAt: now,
      updatedAt: now,
    };
    await saveCanvas(record);
    return send(res, 201, { id: record.id, url: `${baseUrl(req)}/c/${record.id}` });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Could not save the canvas' });
  }
}
