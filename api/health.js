import { isOwner, send } from '../lib/store.js';

// The app's "Test connection" button: is the service up, is storage set up, and is the key right?
export default function handler(req, res) {
  return send(res, 200, {
    ok: true,
    storage: Boolean(process.env.BLOB_READ_WRITE_TOKEN),
    keySet: Boolean(process.env.SHARE_TOKEN),
    owner: isOwner(req),
    // Web editing with a change log at /api/canvases/:id/ops.
    features: ['ops'],
  });
}
