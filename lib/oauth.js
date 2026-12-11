// OAuth for the Almanac Desk connector (/api/mcp), so Claude apps can add it as a custom connector
// or a plugin with only its URL. Claude registers itself (dynamic client registration), sends you
// here to sign in, and gets a token. Only the owner gets in: the Slack account in OWNER_SLACK_ID
// (Sign in with Slack, the same app as shared pages), or anyone who pastes SHARE_TOKEN.
//
// Nothing is stored: clients, codes, and tokens are signed values (seal/unseal in slack.js).
// Changing SESSION_SECRET signs everyone out.
import { createHash, timingSafeEqual } from 'node:crypto';
import { seal, unseal } from './slack.js';

const env = (k) => process.env[k] || '';
const HOUR = 3600e3;

export function protectedResource(base) {
  return { resource: `${base}/mcp`, authorization_servers: [base], bearer_methods_supported: ['header'], resource_name: 'Almanac Desk' };
}

export function serverMetadata(base) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/api/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['desk'],
  };
}

const okRedirect = (u) => {
  try {
    const url = new URL(u);
    if (url.protocol === 'https:') return true;
    if (url.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    // An app's own scheme (claude://...), never one a browser runs.
    return !['javascript:', 'data:', 'vbscript:', 'file:', 'blob:'].includes(url.protocol);
  } catch { return false; }
};

/** Dynamic client registration: the client id carries its own redirect URIs. */
export function register(body) {
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.filter((u) => typeof u === 'string' && u.length < 500 && okRedirect(u)) : [];
  if (!uris.length) return { error: 'invalid_redirect_uri' };
  const name = String(body.client_name || 'Claude').slice(0, 80);
  return {
    client_id: seal({ t: 'client', uris, name }),
    client_name: name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    client_id_issued_at: Math.floor(Date.now() / 1000),
  };
}

/** The authorize request, checked. Returns {client, redirectUri, state, challenge} or {error}. */
export function checkAuthorize(q) {
  const client = unseal(q.client_id);
  if (client?.t !== 'client') return { error: 'Unknown app. Remove the connector and add it again.' };
  if (!client.uris.includes(q.redirect_uri)) return { error: 'That return address is not registered for this app.' };
  if (q.response_type !== 'code') return { error: 'Only response_type=code is supported.' };
  if (!q.code_challenge || (q.code_challenge_method || 'plain') !== 'S256') return { error: 'PKCE with S256 is required.' };
  return { client, redirectUri: q.redirect_uri, state: q.state, challenge: q.code_challenge };
}

export const isOwnerSlack = (user) => Boolean(user && env('OWNER_SLACK_ID') && user.id === env('OWNER_SLACK_ID'));

export function isShareToken(given) {
  const token = env('SHARE_TOKEN');
  if (!token || typeof given !== 'string' || !given) return false;
  const a = Buffer.from(token), b = Buffer.from(given.trim());
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Where to send the browser once the owner is signed in. */
export function codeRedirect({ client_id, redirectUri, state, challenge }) {
  const code = seal({ t: 'code', cid: hash(client_id), uri: redirectUri, cc: challenge, exp: Date.now() + 5 * 60e3 });
  const url = new URL(redirectUri);
  url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

const hash = (s) => createHash('sha256').update(String(s)).digest('base64url');

function tokens() {
  return {
    access_token: seal({ t: 'access', exp: Date.now() + HOUR }),
    token_type: 'Bearer',
    expires_in: 3600,
    refresh_token: seal({ t: 'refresh', exp: Date.now() + 90 * 24 * HOUR }),
    scope: 'desk',
  };
}

/** The token endpoint. Returns [status, body]. */
export function token(body) {
  if (body.grant_type === 'authorization_code') {
    const code = unseal(body.code);
    if (code?.t !== 'code') return [400, { error: 'invalid_grant', error_description: 'The code is wrong or expired.' }];
    if (body.client_id && hash(body.client_id) !== code.cid) return [400, { error: 'invalid_grant', error_description: 'The code was for another app.' }];
    if (body.redirect_uri && body.redirect_uri !== code.uri) return [400, { error: 'invalid_grant', error_description: 'redirect_uri does not match.' }];
    if (!body.code_verifier || hash(body.code_verifier) !== code.cc) return [400, { error: 'invalid_grant', error_description: 'PKCE check failed.' }];
    return [200, tokens()];
  }
  if (body.grant_type === 'refresh_token') {
    if (unseal(body.refresh_token)?.t !== 'refresh') return [400, { error: 'invalid_grant', error_description: 'Sign in again.' }];
    return [200, tokens()];
  }
  return [400, { error: 'unsupported_grant_type' }];
}

/** True for a request the connector should answer: a token from sign-in, or SHARE_TOKEN itself. */
export function canUseDesk(req) {
  const header = req.headers.authorization || '';
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!given) return false;
  return unseal(given)?.t === 'access' || isShareToken(given);
}
