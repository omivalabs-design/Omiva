/**
 * Syncs and caches the authenticated user's Instagram Posts & Reels into SQLite
 * and attaches linked Connected Workflows for the Dashboard gallery.
 * @param {object} deps
 * @param {object} deps.repos
 * @param {object} deps.metaClient
 */
export function createMediaSyncService({ repos, metaClient }) {
  /**
   * Fetch media pages from Meta Graph API and upsert into SQLite cache.
   * @param {object} account
   * @param {object} [options]
   * @param {number} [options.maxPages=4]
   */
  async function syncAccountMedia(account, { maxPages = 4 } = {}) {
    if (!account?.ig_user_id || !account?.access_token) {
      throw new Error('Connected account is missing ig_user_id or access_token');
    }

    const collected = [];
    let after = null;

    for (let page = 0; page < maxPages; page++) {
      const res = await metaClient.getAccountMedia({
        igUserId: account.ig_user_id,
        accessToken: account.access_token,
        after,
        limit: 25,
      });

      const items = Array.isArray(res?.data) ? res.data : [];
      for (const item of items) {
        collected.push({
          ...item,
          ig_user_id: account.ig_user_id,
        });
      }

      after = res?.paging?.cursors?.after || null;
      if (!after || !res?.paging?.next || items.length === 0) {
        break;
      }
    }

    if (collected.length > 0) {
      repos.media.upsertMany(collected);
    }

    return {
      syncedCount: collected.length,
      items: listMediaWithWorkflows(account.ig_user_id),
    };
  }

  /**
   * Return cached posts/Reels for an ig_user_id enriched with attached workflows.
   * @param {string} igUserId
   */
  function listMediaWithWorkflows(igUserId) {
    const mediaList = repos.media.listByUser(igUserId);
    const rules = repos.rules.list();

    const byMediaId = new Map();
    const globalWorkflows = [];

    for (const rule of rules) {
      if (rule.media_id) {
        const list = byMediaId.get(rule.media_id) || [];
        list.push(rule);
        byMediaId.set(rule.media_id, list);
      } else {
        globalWorkflows.push(rule);
      }
    }

    return {
      items: mediaList.map((m) => ({
        ...m,
        workflows: byMediaId.get(m.id) || [],
      })),
      globalWorkflows,
    };
  }

  return {
    syncAccountMedia,
    listMediaWithWorkflows,
  };
}
