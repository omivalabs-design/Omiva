import crypto from 'node:crypto';
import express from 'express';
import {
  renderDataDeletionPage,
  renderPrivacyPolicyPage,
  renderTermsPage,
} from '../views/templates.js';

/**
 * Parse and verify Meta's signed_request parameter.
 * @param {string} signedRequest
 * @param {string} appSecret
 * @returns {object | null}
 */
export function parseMetaSignedRequest(signedRequest, appSecret) {
  if (!signedRequest || !appSecret || !signedRequest.includes('.')) {
    return null;
  }

  const [encodedSig, payload] = signedRequest.split('.', 2);
  if (!encodedSig || !payload) return null;

  let sigBuf;
  try {
    sigBuf = Buffer.from(encodedSig, 'base64url');
  } catch {
    return null;
  }

  const expectedSigBuf = crypto
    .createHmac('sha256', appSecret)
    .update(payload)
    .digest();

  if (
    sigBuf.length === 0 ||
    sigBuf.length !== expectedSigBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedSigBuf)
  ) {
    return null;
  }

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.algorithm && data.algorithm.toUpperCase() !== 'HMAC-SHA256') {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

/**
 * Meta App Review compliance routes:
 * /privacy-policy, /terms, /data-deletion
 */
export function createComplianceRoutes({ config, repos }) {
  const router = express.Router();

  router.get('/privacy-policy', (req, res) => {
    res.type('html').send(renderPrivacyPolicyPage(config));
  });

  router.get('/terms', (req, res) => {
    res.type('html').send(renderTermsPage(config));
  });

  router.get('/data-deletion', (req, res) => {
    const code = req.query.code ? String(req.query.code) : null;
    const record = code ? repos.dataDeletion.getByCode(code) : null;
    res.type('html').send(renderDataDeletionPage(config, { code, record }));
  });

  /**
   * Meta Data Deletion Callback (POST).
   * Verifies signed_request, deletes stored account tokens, returns { url, confirmation_code }.
   */
  router.post('/data-deletion', (req, res) => {
    const signedRequest = req.body?.signed_request;
    const data = parseMetaSignedRequest(signedRequest, config.metaAppSecret);

    if (!data) {
      return res.status(400).json({ error: 'Invalid signed_request' });
    }

    const userId = data.user_id ? String(data.user_id) : null;
    const confirmationCode = crypto.randomBytes(8).toString('hex').toUpperCase();

    let status = 'not_found';
    if (userId) {
      const deleted = repos.accounts.deleteByIgUserId(userId);
      status = deleted.changes > 0 ? 'completed' : 'not_found';
    }

    repos.dataDeletion.record(confirmationCode, userId, status);

    return res.json({
      url: `${config.publicBaseUrl}/data-deletion?code=${confirmationCode}`,
      confirmation_code: confirmationCode,
    });
  });

  return router;
}
