import express from 'express';
import {
  parseCookies,
  SESSION_COOKIE_NAME,
  verifyToken,
} from '../middleware/auth.js';
import {
  renderDashboardPage,
  renderLandingPage,
} from '../views/templates.js';

/**
 * Frontend HTML page routes (/ and /dashboard).
 */
export function createPageRoutes({ config, repos, requireAuth }) {
  const router = express.Router();

  router.get('/', (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const session = verifyToken(
      cookies[SESSION_COOKIE_NAME],
      config.sessionSecret
    );
    const account = session?.ig_user_id
      ? repos.accounts.getByIgUserId(session.ig_user_id)
      : null;

    const error = req.query.error ? String(req.query.error) : null;
    res.type('html').send(
      renderLandingPage(config, {
        error,
        hasSession: Boolean(account),
      })
    );
  });

  router.get('/dashboard', requireAuth, (req, res) => {
    res.type('html').send(renderDashboardPage(config, req.account));
  });

  return router;
}
