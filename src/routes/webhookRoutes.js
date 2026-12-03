import express from 'express';

/**
 * Meta Instagram Webhook routes (GET verification + POST event receiver).
 */
export function createWebhookRoutes({ config, webhookService }) {
  const router = express.Router();

  /**
   * Meta Webhook Verification Handshake.
   */
  router.get('/', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (
      mode === 'subscribe' &&
      config.webhookVerifyToken &&
      token === config.webhookVerifyToken
    ) {
      return res.status(200).type('text/plain').send(String(challenge || ''));
    }

    return res.status(403).json({ error: 'Webhook verification failed' });
  });

  /**
   * Meta Webhook Event Receiver.
   * 1) Verifies X-Hub-Signature-256 against raw body buffer.
   * 2) Responds HTTP 200 OK immediately.
   * 3) Processes events asynchronously so Meta never times out.
   */
  router.post('/', (req, res) => {
    const signature = req.get('x-hub-signature-256');
    if (!webhookService.verifySignature(req.rawBody, signature)) {
      console.warn('[Webhook] Rejected POST with invalid X-Hub-Signature-256');
      return res.status(401).json({ error: 'Invalid X-Hub-Signature-256' });
    }

    const payload = req.body;
    console.log(
      '[Webhook] Accepted POST:',
      JSON.stringify({
        object: payload?.object,
        entries: Array.isArray(payload?.entry) ? payload.entry.length : 0,
      })
    );
    res.status(200).send('EVENT_RECEIVED');

    setImmediate(() => {
      webhookService.processWebhookPayload(payload).catch((err) => {
        console.error('[Webhook async processing error]', err);
      });
    });
  });

  return router;
}
