import { validId, newId, send, readJson, getCanvas, isOwner, listComments, countComments, addComment, MAX_COMMENTS } from '../../../lib/store.js';
import { cleanComment, cleanSlackFields } from '../../../lib/validate.js';
import { sessionUser, signInEnabled } from '../../../lib/slack.js';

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
      const owner = isOwner(req);
      if (!rec.commentsEnabled && !owner) return send(res, 403, { error: 'Comments are turned off for this canvas' });
      if ((await countComments(id)) >= MAX_COMMENTS) return send(res, 429, { error: 'This canvas has reached its comment limit' });
      const raw = await readJson(req);
      const body = cleanComment(raw);
      if (!body) return send(res, 400, { error: 'Name and comment are required' });
      const ids = rec.board ? rec.board.columns.flatMap((c) => c.cards.map((k) => k.id)) : (rec.canvas?.nodes || []).map((n) => n.id);
      if (body.nodeId && !ids.includes(body.nodeId)) body.nodeId = null;
      // Replies hang off the first comment of a thread and point at the same card.
      // Signed in with Slack: the comment carries their Slack name and picture.
      const slack = signInEnabled() ? sessionUser(req) : null;
      if (slack && !owner) Object.assign(body, { name: slack.name, slackUserId: slack.id, image: slack.image || undefined });
      const all = await listComments(id);
      if (body.parentId) {
        let parent = all.find((c) => c.id === body.parentId);
        if (parent?.parentId) parent = all.find((c) => c.id === parent.parentId) || parent;
        if (!parent) return send(res, 400, { error: 'That comment was deleted' });
        body.parentId = parent.id;
        body.nodeId = parent.nodeId || null;
      }
      // Almanac Desk brings replies made in Slack in as the owner, in the Slack person's name.
      if (owner && raw.fromSlack === true) {
        const slackFields = cleanSlackFields(raw);
        const ts = slackFields.slackTs;
        const dup = ts && all.find((c) => c.slackTs === ts || c.slackPosts?.some((p) => p.ts === ts));
        if (dup) return send(res, 200, dup); // Slack sent the same message twice.
        Object.assign(body, slackFields, { fromSlack: true });
        if (ts && slackFields.slackChannel) body.slackPosts = [{ channel: slackFields.slackChannel, ts }];
      } else if (owner) body.owner = true;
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
