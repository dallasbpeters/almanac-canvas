import { newId, isOwner, baseUrl, send, readJson, saveCanvas } from '../../lib/store.js';
import { cleanCanvas, cleanTitle } from '../../lib/validate.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const body = await readJson(req);
    const canvas = cleanCanvas(body.canvas);
    if (!canvas) return send(res, 400, { error: 'canvas must have nodes and edges arrays' });
    const now = new Date().toISOString();
    const record = {
      id: newId(),
      title: cleanTitle(body.title),
      canvas,
      commentsEnabled: body.commentsEnabled !== false,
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
