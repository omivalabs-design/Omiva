const RULE_GRACE_MS = 2 * 60 * 1000;

/**
 * Parse a SQLite UTC timestamp ('YYYY-MM-DD HH:MM:SS') or ISO string into epoch ms.
 * @param {string | undefined | null} ts
 * @returns {number}
 */
function parseUtcMs(ts) {
  if (!ts) return 0;
  const normalized = ts.includes('T') ? ts : `${ts.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Polling backstop service that checks recent comments on active workflow posts
 * so comments are never missed even if Meta suppresses webhooks in Development Mode.
 * Shares SQLite idempotency (`processed_events`) with `webhookService`.
 */
export function createCommentPollerService({
  repos,
  metaClient,
  webhookService,
}) {
  let isPolling = false;

  /**
   * Poll active workflow media items once and process any newly matched comments.
   * @param {object} [options]
   * @param {boolean} [options.ignoreCreatedAtCutoff=false]
   */
  async function pollActiveComments({ ignoreCreatedAtCutoff = false } = {}) {
    if (isPolling) {
      return { skipped: true, reason: 'poll_in_progress' };
    }

    isPolling = true;
    let checkedMedia = 0;
    let triggered = 0;
    const errors = [];

    try {
      const account = repos.accounts.getPrimary();
      if (!account) {
        return { checkedMedia: 0, triggered: 0, errors: [] };
      }

      const activeRules = repos.rules.list().filter((r) => Boolean(r.is_active));
      if (activeRules.length === 0) {
        return { checkedMedia: 0, triggered: 0, errors: [] };
      }

      const targetMediaIds = new Set();
      let hasGlobalRule = false;

      for (const r of activeRules) {
        if (r.media_id) {
          targetMediaIds.add(String(r.media_id));
        } else {
          hasGlobalRule = true;
        }
      }

      if (hasGlobalRule) {
        const recentMedia = repos.media.listByUser(account.ig_user_id).slice(0, 5);
        for (const m of recentMedia) {
          targetMediaIds.add(String(m.id));
        }
      }

      for (const mediaId of targetMediaIds) {
        checkedMedia++;
        try {
          const res = await metaClient.getMediaComments({
            mediaId,
            accessToken: account.access_token,
            limit: 15,
          });
          const comments = Array.isArray(res?.data) ? res.data : [];

          for (const comment of comments) {
            const commentId = comment?.id ? String(comment.id) : null;
            if (!commentId) continue;

            if (repos.idempotency.has(`comment:${commentId}`)) {
              continue;
            }

            const fromId = comment?.from?.id ? String(comment.from.id) : null;
            const fromUsername =
              comment?.from?.username || comment?.username || null;

            if (
              (fromId && fromId === String(account.ig_user_id)) ||
              (fromUsername &&
                fromUsername.toLowerCase() ===
                  String(account.username).toLowerCase())
            ) {
              continue;
            }

            const matchResult = repos.rules.findMatchingRule(
              mediaId,
              comment?.text || ''
            );
            if (!matchResult) continue;

            if (!ignoreCreatedAtCutoff) {
              const commentMs = parseUtcMs(comment.timestamp);
              const ruleCreatedMs = parseUtcMs(matchResult.rule.created_at);
              if (
                commentMs > 0 &&
                ruleCreatedMs > 0 &&
                commentMs < ruleCreatedMs - RULE_GRACE_MS
              ) {
                continue;
              }
            }

            await webhookService.handleCommentEvent(account.ig_user_id, {
              id: commentId,
              text: comment.text || '',
              media: { id: mediaId },
              from: comment.from || {
                id: fromId,
                username: fromUsername,
              },
            });
            triggered++;
          }
        } catch (err) {
          errors.push({ mediaId, error: err.message });
        }
      }

      return { checkedMedia, triggered, errors };
    } finally {
      isPolling = false;
    }
  }

  return {
    pollActiveComments,
  };
}
