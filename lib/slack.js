// Sign in with Slack on a shared page, using the owner's Almanac Desk Slack app. Posting comment
// threads to Slack and bringing Slack replies back is done by Almanac Desk on the owner's Mac,
// over that same app's Socket Mode connection; this service only stores what it sends.
//
// Env: SLACK_CLIENT_ID, SLACK_CLIENT_SECRET (the Almanac Desk Slack app's credentials),
// SLACK_TEAM_ID (optional: only this workspace can sign in),
// SESSION_SECRET (optional: signs the sign-in cookie; SHARE_TOKEN otherwise).
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';

const env = (k) => process.env[k] || '';
export const signInEnabled = () => Boolean(env('SLACK_CLIENT_ID') && env('SLACK_CLIENT_SECRET'));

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

// A shared page, or the connector's sign-in page (OAuth for /api/mcp) with its request.
export const safeReturn = (p) => (typeof p === 'string' && (/^\/c\/[A-Za-z0-9_-]{12,32}$/.test(p) || (/^\/api\/oauth\/authorize\?[^#\s\\]*$/.test(p) && p.length < 4000)) ? p : '/');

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
