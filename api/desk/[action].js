// Almanac Desk on the Mac, for the connector (owner key only):
//   PUT  /api/desk/snapshot   {generatedAt, timeZone, focus, review, tasks, noteIndex, notes}
//   GET  /api/desk/actions    changes waiting for the Mac
//   POST /api/desk/results    {results: [{id, ok, output}]}
import { isOwner, send, readJson } from '../../lib/store.js';
import { saveSnapshot, pendingActions, finishActions } from '../../lib/desk.js';

export default async function handler(req, res) {
  if (!isOwner(req)) return send(res, 401, { error: 'Unauthorized' });
  const { action } = req.query;
  try {
    if (action === 'snapshot' && req.method === 'PUT') {
      const body = await readJson(req);
      if (!Array.isArray(body?.tasks)) return send(res, 400, { error: 'tasks must be an array' });
      await saveSnapshot(body);
      return send(res, 204);
    }
    if (action === 'actions' && req.method === 'GET') return send(res, 200, { actions: await pendingActions() });
    if (action === 'results' && req.method === 'POST') {
      const body = await readJson(req);
      if (!Array.isArray(body?.results)) return send(res, 400, { error: 'results must be an array' });
      return send(res, 200, { finished: await finishActions(body.results) });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'Something went wrong' });
  }
}
