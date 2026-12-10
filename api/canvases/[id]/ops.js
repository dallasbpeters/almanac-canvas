import { validId, send, readJson, readOps, isOwner } from '../../../lib/store.js';
import { opsAfter } from '../../../lib/ops.js';
import { viewerEdit } from '../../../lib/edit.js';

// The change log. GET ?after=<seq>: every edit after that number, for viewers polling to stay live
// and for Almanac Desk to replay onto its file. `gap` means the log no longer has all of them: take
// the shared copy as it is. POST {op, opId, client, name, after}: one edit by anyone with the link.
export default async function handler(req, res) {
  const { id } = req.query;
  if (!validId(id)) return send(res, 404, { error: 'Not found' });
  try {
    if (req.method === 'GET') {
      const after = Math.max(0, Number.parseInt(req.query.after, 10) || 0);
      return send(res, 200, opsAfter(await readOps(id), after));
    }
    if (req.method === 'POST') {
      const [status, body] = await viewerEdit(id, await readJson(req), { owner: isOwner(req) });
      return send(res, status, body);
    }
    return send(res, 405, { error: 'Method not allowed' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
