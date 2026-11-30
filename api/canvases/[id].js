import { validId, isOwner, baseUrl, send, readJson, getCanvas, saveCanvas, deleteCanvas } from '../../lib/store.js';
import { cleanCanvas, cleanTitle } from '../../lib/validate.js';

export default async function handler(req, res) {
  const { id } = req.query;
  if (!validId(id)) return send(res, 404, { error: 'Not found' });
  try {
    if (req.method === 'GET') {
      const rec = await getCanvas(id);
      if (!rec) return send(res, 404, { error: 'Not found' });
      const { id: rid, title, canvas, commentsEnabled, updatedAt } = rec;
      return send(res, 200, { id: rid, title, canvas, commentsEnabled, updatedAt });
    }
    if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
    if (req.method === 'PUT') {
      const rec = await getCanvas(id);
      if (!rec) return send(res, 404, { error: 'Not found' });
      const body = await readJson(req);
      if (body.canvas !== undefined) {
        const canvas = cleanCanvas(body.canvas);
        if (!canvas) return send(res, 400, { error: 'canvas must have nodes and edges arrays' });
        rec.canvas = canvas;
      }
      if (body.title !== undefined) rec.title = cleanTitle(body.title);
      if (typeof body.commentsEnabled === 'boolean') rec.commentsEnabled = body.commentsEnabled;
      rec.updatedAt = new Date().toISOString();
      await saveCanvas(rec);
      return send(res, 200, { id, url: `${baseUrl(req)}/c/${id}` });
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
