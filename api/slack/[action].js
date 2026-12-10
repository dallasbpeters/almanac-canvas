// /api/slack/login, /callback, /me, /logout: sign in with Slack on a shared page.
// /api/slack/events: Slack's Events API. A reply in a comment's Slack thread becomes a canvas reply.
import { baseUrl, send, getCanvas, listComments, addComment, countComments, newId, MAX_COMMENTS } from '../../lib/store.js';
import {
  signInEnabled, postingEnabled, authorizeUrl, exchange, seal, unseal, cookies, setCookie, safeReturn,
  sessionUser, startSession, endSession, verifySlack, findThread, slackUser, plainText,
} from '../../lib/slack.js';

const STATE = 'ac_slack_state';

async function rawBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  return typeof req.body === 'string' ? req.body : '';
}

function redirect(res, to) {
  res.statusCode = 302;
  res.setHeader('Location', to);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

export default async function handler(req, res) {
  const { action } = req.query;
  const redirectUri = `${baseUrl(req)}/api/slack/callback`;
  try {
    switch (action) {
      case 'me':
        return send(res, 200, { signInEnabled: signInEnabled(), postingEnabled: postingEnabled(), user: signInEnabled() ? sessionUser(req) : null });
      case 'login': {
        if (!signInEnabled()) return send(res, 404, { error: 'Slack sign-in is not set up' });
        const nonce = newId(12);
        setCookie(res, STATE, nonce, 600);
        return redirect(res, authorizeUrl(redirectUri, seal({ nonce, back: safeReturn(req.query.return), exp: Date.now() + 600e3 })));
      }
      case 'callback': {
        const state = unseal(req.query.state);
        if (!state || state.nonce !== cookies(req)[STATE] || !req.query.code) return send(res, 400, { error: 'Sign-in expired. Go back and try again.' });
        setCookie(res, STATE, '', 0);
        const user = await exchange(String(req.query.code), redirectUri);
        startSession(res, user);
        return redirect(res, state.back);
      }
      case 'logout':
        endSession(res);
        return req.method === 'POST' ? send(res, 204) : redirect(res, safeReturn(req.query.return));
      case 'events':
        return await events(req, res);
      default:
        return send(res, 404, { error: 'Not found' });
    }
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: action === 'callback' ? e.message : 'Something went wrong' });
  }
}

async function events(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
  const raw = await rawBody(req);
  if (!verifySlack(req, raw)) return send(res, 401, { error: 'Bad signature' });
  const body = JSON.parse(raw || '{}');
  if (body.type === 'url_verification') return send(res, 200, { challenge: body.challenge });
  const ev = body.event || {};
  const isReply = ev.type === 'message' && (!ev.subtype || ev.subtype === 'thread_broadcast') && !ev.bot_id && ev.user && ev.thread_ts && ev.thread_ts !== ev.ts;
  if (!isReply) return send(res, 200, { ok: true });
  const thread = await findThread(ev.channel, ev.thread_ts);
  if (!thread) return send(res, 200, { ok: true });
  const rec = await getCanvas(thread.canvasId);
  if (!rec) return send(res, 200, { ok: true });
  const all = await listComments(thread.canvasId);
  const root = all.find((c) => c.id === thread.commentId);
  // Slack sends an event again when it thinks the first try failed; skip one we already have.
  if (!root || all.some((c) => c.slackTs === ev.ts) || (await countComments(thread.canvasId)) >= MAX_COMMENTS) return send(res, 200, { ok: true });
  const who = await slackUser(ev.user).catch(() => ({ name: 'Slack user', image: '' }));
  const text = await plainText(ev.text || '', async (id) => (await slackUser(id)).name);
  if (!text.trim()) return send(res, 200, { ok: true });
  await addComment(thread.canvasId, {
    id: newId(9), name: who.name, text, nodeId: root.nodeId || null, parentId: root.id,
    slackUserId: ev.user, image: who.image, fromSlack: true, slackTs: ev.ts, slackChannel: ev.channel,
    createdAt: new Date(Number(ev.ts) * 1000).toISOString(),
  });
  return send(res, 200, { ok: true });
}
