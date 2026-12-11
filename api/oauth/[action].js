// OAuth for the Almanac Desk connector: /api/oauth/metadata, /protected-resource (both also at
// /.well-known/... through vercel.json), /register, /authorize, /token. See lib/oauth.js.
import { baseUrl, send } from '../../lib/store.js';
import { sessionUser, signInEnabled } from '../../lib/slack.js';
import { protectedResource, serverMetadata, register, checkAuthorize, isOwnerSlack, isShareToken, codeRedirect, token } from '../../lib/oauth.js';

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = typeof req.body === 'string' ? req.body : '';
  if (!raw) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    raw = Buffer.concat(chunks).toString('utf8');
  }
  if (!raw) return {};
  if (/json/.test(req.headers['content-type'] || '')) return JSON.parse(raw);
  return Object.fromEntries(new URLSearchParams(raw));
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, mcp-protocol-version');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Almanac Desk</title><style>
body{font:16px/1.5 -apple-system,system-ui,sans-serif;max-width:420px;margin:12vh auto;padding:0 20px;color:#222}
@media(prefers-color-scheme:dark){body{background:#1c1c1e;color:#eee}input{background:#2c2c2e;color:#eee;border-color:#555}}
h1{font-size:22px;margin:0 0 8px}p{margin:0 0 16px;color:#777}
button,a.btn{display:block;width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:0;background:#4a154b;color:#fff;font:inherit;font-weight:600;text-align:center;text-decoration:none;cursor:pointer;margin-bottom:12px}
button.alt{background:#2f6fed}input{width:100%;box-sizing:border-box;padding:11px;border:1px solid #ccc;border-radius:10px;font:inherit;margin-bottom:8px}
details{margin-top:16px}summary{cursor:pointer;color:#777}.err{color:#c62828}
</style></head><body>${body}</body></html>`);
}

const hidden = (q) => ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type', 'scope', 'resource']
  .filter((k) => q[k] != null).map((k) => `<input type="hidden" name="${k}" value="${esc(q[k])}">`).join('');

function redirect(res, to) {
  res.statusCode = 302;
  res.setHeader('Location', to);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export default async function handler(req, res) {
  const { action } = req.query;
  const base = baseUrl(req);
  cors(res);
  if (req.method === 'OPTIONS') return send(res, 204);
  try {
    switch (action) {
      case 'metadata':
        return send(res, 200, serverMetadata(base));
      case 'protected-resource':
        return send(res, 200, protectedResource(base));
      case 'register': {
        if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
        const out = register(await readBody(req));
        return out.error ? send(res, 400, { error: out.error }) : send(res, 201, out);
      }
      case 'token': {
        if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
        const [status, body] = token(await readBody(req));
        return send(res, status, body);
      }
      case 'authorize': {
        const q = req.method === 'POST' ? await readBody(req) : req.query;
        const ask = checkAuthorize(q);
        if (ask.error) return page(res, 400, `<h1>Can't connect</h1><p class="err">${esc(ask.error)}</p>`);
        const user = sessionUser(req);
        const owner = isOwnerSlack(user);
        if (req.method === 'POST') {
          if (owner || isShareToken(q.key)) return redirect(res, codeRedirect({ client_id: q.client_id, ...ask }));
          return page(res, 401, `<h1>That key is not right</h1><p>Use the key from Almanac Desk &gt; Settings &gt; Connections &gt; Canvas sharing.</p><form method="post">${hidden(q)}<input name="key" type="password" placeholder="Key" autofocus><button class="alt">Connect</button></form>`);
        }
        const self = `/api/oauth/authorize?${new URLSearchParams(Object.fromEntries(Object.entries(q).filter(([, v]) => typeof v === 'string')))}`;
        const who = esc(ask.client.name || 'Claude');
        const keyForm = `<form method="post">${hidden(q)}<input name="key" type="password" placeholder="Almanac Desk key"><button class="alt">Connect with key</button></form>`;
        if (owner) {
          return page(res, 200, `<h1>Connect ${who} to Almanac Desk?</h1><p>It can read your tasks and notes, add and change tasks, and add to notes. Signed in as ${esc(user.name)}.</p><form method="post">${hidden(q)}<button class="alt">Allow</button></form>`);
        }
        const slack = signInEnabled() && process.env.OWNER_SLACK_ID
          ? `<a class="btn" href="/api/slack/login?return=${encodeURIComponent(self)}">Sign in with Slack</a>${user ? `<p class="err">${esc(user.name)} is not the owner of this Almanac Desk.</p>` : ''}<details><summary>Use your key instead</summary>${keyForm}</details>`
          : keyForm;
        return page(res, 200, `<h1>Connect ${who} to Almanac Desk</h1><p>Only the owner can connect.</p>${slack}`);
      }
      default:
        return send(res, 404, { error: 'Not found' });
    }
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: 'server_error' });
  }
}
