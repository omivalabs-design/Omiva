import express from 'express';
import { clearCookie, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { getTodayIstDate } from '../services/reelPublisherService.js';

/**
 * Protected JSON API routes for the Dashboard.
 */
export function createApiRoutes({
  config,
  repos,
  oauthService,
  mediaSyncService,
  commentPollerService,
  reelPublisherService,
  requireAuth,
}) {
  const router = express.Router();
  router.use(requireAuth);

  // --- Account ---
  router.get('/account', (req, res) => {
    const acc = req.account;
    res.json({
      ig_user_id: acc.ig_user_id,
      username: acc.username,
      scopes: acc.scopes ? acc.scopes.split(',') : [],
      obtained_at: acc.obtained_at,
      expires_at: acc.expires_at,
      last_refreshed_at: acc.last_refreshed_at,
      host_mode: config.hostMode,
      auth_mode: config.authMode,
      graph_host:
        config.authMode === 'unified'
          ? 'graph.facebook.com'
          : 'graph.instagram.com',
      publish_time_ist: config.publishTimeIst,
      graph_api_version: config.graphApiVersion,
    });
  });

  router.post('/account/refresh-token', async (req, res) => {
    try {
      const updated = await oauthService.refreshAccountToken(
        req.account.ig_user_id
      );
      return res.json({
        status:
          config.authMode === 'unified' && Number(updated.expires_at) === 0
            ? 'system_user_token_no_refresh_needed'
            : 'refreshed',
        ig_user_id: updated.ig_user_id,
        username: updated.username,
        expires_at: updated.expires_at,
        last_refreshed_at: updated.last_refreshed_at,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/account/disconnect', (req, res) => {
    repos.accounts.deleteByIgUserId(req.account.ig_user_id);
    clearCookie(res, SESSION_COOKIE_NAME, { isProduction: config.isProduction });
    return res.json({ status: 'disconnected' });
  });

  // --- Instagram Media (Posts & Reels Gallery) ---
  router.get('/media', async (req, res) => {
    let data = mediaSyncService.listMediaWithWorkflows(req.account.ig_user_id);
    let syncError = null;

    if (data.items.length === 0 && req.query.autoSync !== '0') {
      try {
        const synced = await mediaSyncService.syncAccountMedia(req.account);
        data = synced.items;
      } catch (err) {
        syncError = err.message;
      }
    }

    res.json({ ...data, syncError });
  });

  router.post('/media/sync', async (req, res) => {
    try {
      const result = await mediaSyncService.syncAccountMedia(req.account);
      return res.json({
        syncedCount: result.syncedCount,
        ...result.items,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- Connected Workflows (Keyword Rules) ---
  router.get('/rules', (req, res) => {
    res.json({ rules: repos.rules.list() });
  });

  router.post('/rules', (req, res) => {
    const {
      media_id,
      name,
      keyword,
      match_mode,
      public_reply_text,
      consent_prompt_text,
      consent_button_title,
      dm_link_url,
      dm_success_text,
      dm_button_title,
      telegram_url,
      require_follow,
      is_active,
    } = req.body || {};

    if (!keyword || !public_reply_text || !dm_link_url || !dm_success_text) {
      return res.status(400).json({
        error:
          'keyword, public_reply_text, dm_link_url, and dm_success_text are required.',
      });
    }

    try {
      new URL(String(dm_link_url));
      if (telegram_url) new URL(String(telegram_url));
    } catch {
      return res.status(400).json({ error: 'URLs must be valid (https://...).' });
    }

    const created = repos.rules.create({
      media_id: media_id || null,
      name,
      keyword,
      match_mode,
      public_reply_text,
      consent_prompt_text,
      consent_button_title,
      dm_link_url,
      dm_success_text,
      dm_button_title,
      telegram_url,
      require_follow: require_follow !== false,
      is_active: is_active !== false,
    });
    return res.status(201).json({ rule: created });
  });

  router.put('/rules/:id', (req, res) => {
    const { dm_link_url, telegram_url } = req.body || {};
    if (dm_link_url !== undefined) {
      try {
        new URL(String(dm_link_url));
      } catch {
        return res
          .status(400)
          .json({ error: 'dm_link_url must be a valid URL.' });
      }
    }
    if (telegram_url) {
      try {
        new URL(String(telegram_url));
      } catch {
        return res
          .status(400)
          .json({ error: 'telegram_url must be a valid URL.' });
      }
    }

    const updated = repos.rules.update(req.params.id, req.body || {});
    if (!updated) {
      return res.status(404).json({ error: 'Workflow not found' });
    }
    return res.json({ rule: updated });
  });

  router.post('/rules/:id/clone', (req, res) => {
    const source = repos.rules.getById(req.params.id);
    if (!source) {
      return res.status(404).json({ error: 'Source workflow not found' });
    }

    const targetMediaId = req.body?.media_id ? String(req.body.media_id).trim() : null;
    const clonedName =
      req.body?.name ||
      `${source.name || source.keyword} (${targetMediaId ? 'Cloned' : 'Global'})`;

    const cloned = repos.rules.create({
      media_id: targetMediaId,
      name: clonedName,
      keyword: source.keyword,
      match_mode: source.match_mode,
      public_reply_text: source.public_reply_text,
      consent_prompt_text: source.consent_prompt_text,
      consent_button_title: source.consent_button_title,
      dm_link_url: source.dm_link_url,
      dm_success_text: source.dm_success_text,
      dm_button_title: source.dm_button_title,
      telegram_url: source.telegram_url,
      require_follow: Boolean(source.require_follow),
      is_active: true,
    });

    return res.status(201).json({ rule: cloned });
  });

  router.delete('/rules/:id', (req, res) => {
    const result = repos.rules.delete(req.params.id);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Workflow not found' });
    }
    return res.json({ deleted: true });
  });

  // --- Reel Queue ---
  router.get('/reels', (req, res) => {
    const queue = reelPublisherService.listQueueFolders();
    const history = repos.publishLogs.list(25);
    res.json({ ...queue, history });
  });

  router.post('/reels/publish-now', async (req, res) => {
    const targetFolder = req.body?.folder
      ? String(req.body.folder).trim()
      : getTodayIstDate();

    try {
      const result = await reelPublisherService.publishFolder(targetFolder);
      if (result.status === 'not_found') {
        return res.status(404).json(result);
      }
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- Manual Comment Poll Backstop ---
  router.post('/comments/poll', async (req, res) => {
    try {
      const ignoreCreatedAtCutoff = Boolean(req.body?.ignoreCutoff);
      const result = await commentPollerService.pollActiveComments({
        ignoreCreatedAtCutoff,
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- Webhook Activity Logs ---
  router.get('/logs', (req, res) => {
    const limit = Number(req.query.limit) || 100;
    const filters = {
      ruleId: req.query.ruleId ? Number(req.query.ruleId) : null,
      mediaId: req.query.mediaId ? String(req.query.mediaId) : null,
      status: req.query.status ? String(req.query.status) : null,
    };
    res.json({ logs: repos.webhookLogs.list(limit, filters) });
  });

  router.delete('/logs', (req, res) => {
    repos.webhookLogs.clear();
    res.json({ cleared: true });
  });

  return router;
}
