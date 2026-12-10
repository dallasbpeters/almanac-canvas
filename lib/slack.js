// Slack: sign in with Slack on a shared page, post each comment thread to the canvas's Slack
// channel, and bring replies made in Slack back as canvas replies.
//
// Env: SLACK_CLIENT_ID, SLACK_CLIENT_SECRET (sign-in), SLACK_BOT_TOKEN (posting),
// SLACK_SIGNING_SECRET (events), SLACK_TEAM_ID (optional: only this workspace can sign in),
// SESSION_SECRET (optional: signs the sign-in cookie; SHARE_TOKEN otherwise).
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { putJson, readPath, updateComment } from './store.js';

const env = (k) => process.env[k] || '';
export const signInEnabled = () => Boolean(env('SLACK_CLIENT_ID') && env('SLACK_CLIENT_SECRET'));
export const postingEnabled = () => Boolean(env('SLACK_BOT_TOKEN'));

// MARK: Signed values (the session cookie and the OAuth state)

const secret = () => env('SESSION_SECRET') || env('SHARE_TOKEN');
const mac = (s) => createHmac('sha256', secret()).update(s).digest('base64url');

export function seal(value) {
  const body = Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${body}.${mac(body)}`;
}

export function unseal(token) {
  if (!secret() || typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(mac(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const v = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return v && (!v.exp || v.exp > Date.now()) ? v : null;
  } catch { return null; }
}

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function setCookie(res, name, value, maxAgeSeconds) {
  const prev = res.getHeader('Set-Cookie');
  const line = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
  res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : prev ? [prev] : []), line]);
}

const SESSION = 'ac_slack';
/** The person signed in with Slack on this browser: {id, name, image, team}, or null. */
export const sessionUser = (req) => unseal(cookies(req)[SESSION]);
export const startSession = (res, user) => setCookie(res, SESSION, seal({ ...user, exp: Date.now() + 90 * 864e5 }), 90 * 86400);
export const endSession = (res) => setCookie(res, SESSION, '', 0);

// MARK: Sign in with Slack (OpenID Connect)

export const safeReturn = (p) => (typeof p === 'string' && /^\/c\/[A-Za-z0-9_-]{12,32}$/.test(p) ? p : '/');

export function authorizeUrl(redirectUri, state) {
  const q = new URLSearchParams({ response_type: 'code', scope: 'openid profile', client_id: env('SLACK_CLIENT_ID'), state, redirect_uri: redirectUri, nonce: randomBytes(8).toString('hex') });
  if (env('SLACK_TEAM_ID')) q.set('team', env('SLACK_TEAM_ID'));
  return `https://slack.com/openid/connect/authorize?${q}`;
}

export async function exchange(code, redirectUri) {
  const r = await fetch('https://slack.com/api/openid.connect.token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('SLACK_CLIENT_ID'), client_secret: env('SLACK_CLIENT_SECRET'), code, redirect_uri: redirectUri }),
  }).then((x) => x.json());
  if (!r.ok) throw new Error(`Slack sign-in failed: ${r.error}`);
  const u = await fetch('https://slack.com/api/openid.connect.userInfo', { headers: { Authorization: `Bearer ${r.access_token}` } }).then((x) => x.json());
  if (!u.ok) throw new Error(`Slack sign-in failed: ${u.error}`);
  const team = u['https://slack.com/team_id'];
  if (env('SLACK_TEAM_ID') && team !== env('SLACK_TEAM_ID')) throw new Error('That Slack workspace cannot comment here.');
  return { id: u['https://slack.com/user_id'] || u.sub, name: (u.name || u.given_name || 'Slack user').slice(0, 80), image: u.picture || '', team };
}

// MARK: Slack Web API

export async function api(method, params = {}) {
  const r = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${env('SLACK_BOT_TOKEN')}` },
    body: JSON.stringify(params),
  }).then((x) => x.json());
  if (!r.ok) throw new Error(`Slack ${method}: ${r.error}`);
  return r;
}

/** Finds a channel by id or name ("#reflection" or "reflection") and joins it when it is public. */
export async function resolveChannel(input) {
  const raw = String(input || '').trim().replace(/^#/, '');
  if (!raw) return null;
  let found = null;
  if (/^[CG][A-Z0-9]{6,}$/.test(raw)) {
    found = (await api('conversations.info', { channel: raw })).channel;
  } else {
    let cursor;
    do {
      const page = await api('conversations.list', { types: 'public_channel,private_channel', exclude_archived: true, limit: 1000, cursor });
      found = page.channels.find((c) => c.name === raw.toLowerCase());
      cursor = page.response_metadata?.next_cursor;
    } while (!found && cursor);
  }
  if (!found) throw new Error(`No Slack channel named #${raw}. For a private channel, invite the app first.`);
  if (!found.is_member) {
    if (found.is_private) throw new Error(`Invite the app to #${found.name} first (type /invite in the channel).`);
    await api('conversations.join', { channel: found.id });
  }
  return { id: found.id, name: found.name };
}

// MARK: Threads: which canvas comment a Slack thread belongs to

const threadPath = (channel, ts) => `slack/${channel}/${ts.replace('.', '-')}.json`;

export async function rememberThread(channel, ts, canvasId, commentId) {
  await putJson(threadPath(channel, ts), { canvasId, commentId });
}

export async function findThread(channel, ts) {
  try { return await readPath(threadPath(channel, ts)); } catch { return null; }
}

// MARK: Message text

const unescapeSlack = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const escapeSlack = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quote = (s) => escapeSlack(s).split('\n').map((l) => `>${l}`).join('\n');

/** Slack's markup to plain text: names for mentions, labels for links. */
export async function plainText(text, nameOf) {
  const ids = [...new Set([...text.matchAll(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))].slice(0, 10);
  const names = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await nameOf(id).catch(() => id)])));
  return unescapeSlack(text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => `@${names[id] || id}`)
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, '#$1')
    .replace(/<!(here|channel|everyone)>/g, '@$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:[^>]+)>/g, '$1')).slice(0, 4000);
}

export async function slackUser(id) {
  const u = (await api('users.info', { user: id })).user;
  return { name: (u.profile?.display_name || u.real_name || u.name || 'Slack user').slice(0, 80), image: u.profile?.image_48 || '' };
}

/** The first comment of a thread, as a Slack message. */
export function rootMessage(comment, { title, url, card }) {
  const where = `<${url}|${escapeSlack(title)}>${card ? ` · ${escapeSlack(card)}` : ''}`;
  return `On ${where}\n${quote(comment.text)}`;
}

/** A reply made on the canvas, as a Slack thread reply. Pings the person who started the thread. */
export function replyMessage(comment, root) {
  const ping = root?.slackUserId && root.slackUserId !== comment.slackUserId ? `<@${root.slackUserId}> ` : '';
  return `${ping}${escapeSlack(comment.text)}`;
}

/** Who a message shows as: the commenter's name and picture (needs chat:write.customize). */
export function asPerson(comment) {
  const name = comment.owner ? `${comment.name} (owner)` : comment.slackUserId ? comment.name : `${comment.name} (guest)`;
  return { username: name.slice(0, 80), ...(comment.image ? { icon_url: comment.image } : { icon_emoji: ':speech_balloon:' }) };
}

// MARK: Events: check that a request came from Slack

export function verifySlack(req, raw) {
  const ts = req.headers['x-slack-request-timestamp'], sig = req.headers['x-slack-signature'];
  if (!env('SLACK_SIGNING_SECRET') || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = `v0=${createHmac('sha256', env('SLACK_SIGNING_SECRET')).update(`v0:${ts}:${raw}`).digest('hex')}`;
  const a = Buffer.from(String(sig)), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

// MARK: Posting comments

/** A few words naming the card a comment is on. */
export function cardLabel(rec, nodeId) {
  if (!nodeId) return null;
  if (rec.board) {
    for (const c of rec.board.columns) for (const k of c.cards) if (k.id === nodeId) return String(k.title || 'A card').slice(0, 80);
    return null;
  }
  const n = (rec.canvas?.nodes || []).find((x) => x.id === nodeId);
  if (!n) return null;
  const raw = n.label || n.text || (n.file && n.file.split('/').pop()) || n.url || n.type || 'A card';
  const line = String(raw).split('\n').find((l) => l.trim()) || String(raw);
  return line.replace(/^[#\s]+/, '').trim().slice(0, 80);
}

/**
 * Posts a new comment to the canvas's Slack channel: a first comment starts a Slack thread, a reply
 * goes into its thread (starting the thread first if the first comment was never posted).
 * Changes and saves the comments it posts. Does nothing when Slack is not set up for the canvas.
 */
export async function postToSlack(rec, canvasId, comment, all, pageUrl) {
  if (!postingEnabled() || !rec.slackChannel || comment.fromSlack) return;
  const root = comment.parentId ? all.find((c) => c.id === comment.parentId) : comment;
  if (!root) return;
  if (!root.slackTs) {
    const r = await api('chat.postMessage', {
      channel: rec.slackChannel, unfurl_links: false, unfurl_media: false, ...asPerson(root),
      text: rootMessage(root, { title: rec.title || 'Canvas', url: root.nodeId ? `${pageUrl}#card=${encodeURIComponent(root.nodeId)}` : pageUrl, card: cardLabel(rec, root.nodeId) }),
    });
    root.slackTs = r.ts; root.slackChannel = r.channel;
    await updateComment(canvasId, root);
    await rememberThread(r.channel, r.ts, canvasId, root.id);
  }
  if (comment === root) return;
  const r = await api('chat.postMessage', { channel: root.slackChannel, thread_ts: root.slackTs, unfurl_links: false, ...asPerson(comment), text: replyMessage(comment, root) });
  comment.slackTs = r.ts; comment.slackChannel = r.channel;
  await updateComment(canvasId, comment);
}
