import { validId, isOwner, send, deleteComment } from '../../../../lib/store.js';

export default async function handler(req, res) {
  const { id, commentId } = req.query;
  if (!validId(id) || !/^[A-Za-z0-9_-]{6,32}$/.test(commentId || '')) return send(res, 404, { error: 'Not found' });
  if (req.method !== 'DELETE') return send(res, 405, { error: 'Method not allowed' });
  if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    const found = await deleteComment(id, commentId);
    return send(res, found ? 204 : 404, found ? undefined : { error: 'Not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
