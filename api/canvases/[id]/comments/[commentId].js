import { validId, isOwner, send, readJson, deleteComment, listComments, updateComment } from '../../../../lib/store.js';
import { cleanSlackFields } from '../../../../lib/validate.js';

export default async function handler(req, res) {
  const { id, commentId } = req.query;
  if (!validId(id) || !/^[A-Za-z0-9_-]{6,32}$/.test(commentId || '')) return send(res, 404, { error: 'Not found' });
  if (req.method !== 'DELETE' && req.method !== 'PATCH') return send(res, 405, { error: 'Method not allowed' });
  if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
  try {
    if (req.method === 'PATCH') {
      // Almanac Desk posted this comment to Slack: remember which message it is.
      const comment = (await listComments(id)).find((c) => c.id === commentId);
      if (!comment) return send(res, 404, { error: 'Not found' });
      const { slackTs, slackChannel } = cleanSlackFields(await readJson(req));
      if (!slackTs || !slackChannel) return send(res, 400, { error: 'slackTs and slackChannel are required' });
      Object.assign(comment, { slackTs, slackChannel });
      await updateComment(id, comment);
      return send(res, 200, comment);
    }
    const found = await deleteComment(id, commentId);
    return send(res, found ? 204 : 404, found ? undefined : { error: 'Not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
