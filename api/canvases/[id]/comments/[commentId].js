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
      // {slackTs, slackChannel}: one more Slack message this comment was posted as (one per channel).
      // {notified: true}: the person who started the thread got a DM about this reply.
      const body = await readJson(req);
      const { slackTs, slackChannel } = cleanSlackFields(body);
      if (slackTs && slackChannel) {
        const posts = comment.slackPosts || (comment.slackTs ? [{ channel: comment.slackChannel, ts: comment.slackTs }] : []);
        if (!posts.some((p) => p.channel === slackChannel)) posts.push({ channel: slackChannel, ts: slackTs });
        comment.slackPosts = posts;
        if (!comment.slackTs) Object.assign(comment, { slackTs, slackChannel });
      } else if (body.notified !== true) return send(res, 400, { error: 'Send slackTs and slackChannel, or notified' });
      if (body.notified === true) comment.notified = true;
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
