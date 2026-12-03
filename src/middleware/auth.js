import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'ig_suite_session';
export const OAUTH_STATE_COOKIE_NAME = 'ig_oauth_state';

/**
 * Parse Cookie header into a key-value map.
 * @param {string | undefined} cookieHeader
 * @returns {Record<string, string>}
 */
export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;

  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

/**
 * Create an HMAC-signed JSON token for cookies.
 * @param {object} payload
 * @param {string} secret
 * @returns {string}
 */
export function signToken(payload, secret) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

/**
 * Verify and decode an HMAC-signed cookie token.
 * @param {string | undefined} token
 * @param {string} secret
 * @returns {object | null}
 */
export function verifyToken(token, secret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(data)
    .digest();
  let providedSig;
  try {
    providedSig = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }

  if (
    providedSig.length === 0 ||
    providedSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(providedSig, expectedSig)
  ) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (decoded.exp && Date.now() > Number(decoded.exp)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Set a cookie with secure defaults.
 */
export function setCookie(res, name, value, { maxAgeSeconds, isProduction } = {}) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (typeof maxAgeSeconds === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  }
  if (isProduction) {
    parts.push('Secure');
  }
  res.append('Set-Cookie', parts.join('; '));
}

export function clearCookie(res, name, { isProduction } = {}) {
  setCookie(res, name, '', { maxAgeSeconds: 0, isProduction });
}

/**
 * Middleware protecting /dashboard and /api/* routes.
 */
export function createAuthMiddleware({ config, repos }) {
  return function requireAuth(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const session = verifyToken(cookies[SESSION_COOKIE_NAME], config.sessionSecret);

    if (!session?.ig_user_id) {
      if (req.path.startsWith('/api/') || req.baseUrl.startsWith('/api')) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      return res.redirect('/?error=auth_required');
    }

    const account = repos.accounts.getByIgUserId(session.ig_user_id);
    if (!account) {
      clearCookie(res, SESSION_COOKIE_NAME, { isProduction: config.isProduction });
      if (req.path.startsWith('/api/') || req.baseUrl.startsWith('/api')) {
        return res.status(401).json({ error: 'Connected account no longer exists' });
      }
      return res.redirect('/?error=account_disconnected');
    }

    req.session = session;
    req.account = account;
    next();
  };
}
