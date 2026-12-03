import { validId, newId, send, readJson, getCanvas, listComments, countComments, addComment, MAX_COMMENTS } from '../../../lib/store.js';
import { cleanComment } from '../../../lib/validate.js';

export default async function handler(req, res) {
  const { id } = req.query;
  if (!validId(id)) return send(res, 404, { error: 'Not found' });
  try {
    if (req.method === 'GET') {
      return send(res, 200, { comments: await listComments(id) });
    }
    if (req.method === 'POST') {
      const rec = await getCanvas(id);
      if (!rec) return send(res, 404, { error: 'Not found' });
      if (!rec.commentsEnabled) return send(res, 403, { error: 'Comments are turned off for this canvas' });
      if ((await countComments(id)) >= MAX_COMMENTS) return send(res, 429, { error: 'This canvas has reached its comment limit' });
      const body = cleanComment(await readJson(req));
      if (!body) return send(res, 400, { error: 'Name and comment are required' });
      const ids = rec.board ? rec.board.columns.flatMap((c) => c.cards.map((k) => k.id)) : (rec.canvas?.nodes || []).map((n) => n.id);
      if (body.nodeId && !ids.includes(body.nodeId)) body.nodeId = null;
      const comment = { id: newId(9), ...body, createdAt: new Date().toISOString() };
      await addComment(id, comment);
      return send(res, 201, comment);
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
