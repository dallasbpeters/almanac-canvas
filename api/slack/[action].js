// /api/slack/login, /callback, /me, /logout: sign in with Slack on a shared page.
import { baseUrl, send, newId } from '../../lib/store.js';
import {
  signInEnabled, authorizeUrl, exchange, seal, unseal, cookies, setCookie, safeReturn, sessionUser, startSession, endSession,
} from '../../lib/slack.js';

const STATE = 'ac_slack_state';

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
        return send(res, 200, { signInEnabled: signInEnabled(), user: signInEnabled() ? sessionUser(req) : null });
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
      default:
        return send(res, 404, { error: 'Not found' });
    }
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: action === 'callback' ? e.message : 'Something went wrong' });
  }
}
