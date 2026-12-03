import crypto from 'node:crypto';
import express from 'express';
import {
  clearCookie,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  SESSION_COOKIE_NAME,
  setCookie,
  signToken,
  verifyToken,
} from '../middleware/auth.js';

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;
const TEN_MINUTES_SECONDS = 10 * 60;

/**
 * Meta Instagram OAuth 2.0 routes (Unified Login & Instagram Login).
 */
export function createAuthRoutes({ config, oauthService }) {
  const router = express.Router();

  /**
   * Step 1: Redirect user to Meta OAuth with CSRF state parameter.
   */
  router.get('/instagram', (req, res) => {
    if (config.authMode === 'unified') {
      if (!config.metaAppId || !config.metaAppSecret || !config.metaConfigId) {
        return res
          .status(500)
          .send(
            'Missing META_APP_ID, META_APP_SECRET, or META_CONFIG_ID in server environment.'
          );
      }
    } else if (!config.instagramAppId || !config.instagramAppSecret) {
      return res
        .status(500)
        .send(
          'Missing INSTAGRAM_APP_ID or INSTAGRAM_APP_SECRET in server environment.'
        );
    }

    const state = oauthService.generateState();
    const signedState = signToken(
      { state, exp: Date.now() + TEN_MINUTES_SECONDS * 1000 },
      config.sessionSecret
    );

    setCookie(res, OAUTH_STATE_COOKIE_NAME, signedState, {
      maxAgeSeconds: TEN_MINUTES_SECONDS,
      isProduction: config.isProduction,
    });

    const authorizeUrl = oauthService.buildAuthorizeUrl(state);
    return res.redirect(authorizeUrl);
  });

  /**
   * Step 2: Handle OAuth callback, verify CSRF state, exchange code for token, store in SQLite.
   */
  router.get('/instagram/callback', async (req, res) => {
    const { code, state, error, error_description: errorDesc } = req.query;

    if (error) {
      console.warn('[OAuth callback error query]', error, errorDesc);
      return res.redirect(
        `/?error=${encodeURIComponent(String(errorDesc || error))}`
      );
    }

    const cookies = parseCookies(req.headers.cookie);
    const stored = verifyToken(
      cookies[OAUTH_STATE_COOKIE_NAME],
      config.sessionSecret
    );
    clearCookie(res, OAUTH_STATE_COOKIE_NAME, {
      isProduction: config.isProduction,
    });

    if (!stored?.state || !state) {
      console.warn('[OAuth callback] Missing state or cookie', {
        hasCookie: Boolean(cookies[OAUTH_STATE_COOKIE_NAME]),
        hasStored: Boolean(stored?.state),
        hasQueryState: Boolean(state),
      });
      return res.redirect('/?error=invalid_oauth_state');
    }

    const expectedBuf = Buffer.from(String(stored.state), 'utf8');
    const actualBuf = Buffer.from(String(state), 'utf8');
    if (
      expectedBuf.length !== actualBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      return res.redirect('/?error=oauth_state_mismatch');
    }

    if (!code) {
      return res.redirect('/?error=missing_oauth_code');
    }

    try {
      const account = await oauthService.completeOAuthCallback(String(code));
      const sessionToken = signToken(
        {
          ig_user_id: account.ig_user_id,
          username: account.username,
          exp: Date.now() + SEVEN_DAYS_SECONDS * 1000,
        },
        config.sessionSecret
      );

      setCookie(res, SESSION_COOKIE_NAME, sessionToken, {
        maxAgeSeconds: SEVEN_DAYS_SECONDS,
        isProduction: config.isProduction,
      });

      return res.redirect('/dashboard');
    } catch (err) {
      console.error('[OAuth callback error]', err);
      return res.redirect(
        `/?error=${encodeURIComponent(err.message || 'oauth_exchange_failed')}`
      );
    }
  });

  router.post('/logout', (req, res) => {
    clearCookie(res, SESSION_COOKIE_NAME, { isProduction: config.isProduction });
    return res.redirect('/');
  });

  router.get('/logout', (req, res) => {
    clearCookie(res, SESSION_COOKIE_NAME, { isProduction: config.isProduction });
    return res.redirect('/');
  });

  return router;
}
