const RULE_GRACE_MS = 2 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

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
 * Polling backstop service that checks recent comments AND recent DM quick-reply taps
 * so Comment-to-DM workflows complete even if Meta suppresses webhooks in Dev Mode.
 * Shares SQLite idempotency (`processed_events`) with `webhookService`.
 */
export function createCommentPollerService({
  repos,
  metaClient,
  webhookService,
}) {
  let isPolling = false;

  /**
   * Resolve a DM quick-reply text ("Send me the link 👇" or "I'm Following ✅")
   * into its internal GET_LINK / VERIFY_FOLLOW payload.
   */
  function resolveDmPayload(messageText, senderId, activeRules) {
    const norm = String(messageText || '').trim().toLowerCase();
    if (!norm) return null;

    const session = repos.dmSessions.get(senderId);
    const sessionRule = session
      ? activeRules.find((r) => r.id === session.rule_id) ||
        repos.rules.getById(session.rule_id)
      : null;

    if (
      norm === "i'm following ✅" ||
      norm === "i'm following" ||
      norm === 'im following'
    ) {
      const targetRule =
        sessionRule || activeRules.find((r) => Boolean(r.require_follow)) || activeRules[0];
      return targetRule ? `VERIFY_FOLLOW:${targetRule.id}` : null;
    }

    if (
      sessionRule &&
      String(sessionRule.consent_button_title || '').trim().toLowerCase() === norm
    ) {
      return `GET_LINK:${sessionRule.id}`;
    }

    const matchingConsentRule = activeRules.find(
      (r) => String(r.consent_button_title || '').trim().toLowerCase() === norm
    );
    if (matchingConsentRule) {
      return `GET_LINK:${matchingConsentRule.id}`;
    }

    return null;
  }

  /**
   * Poll active workflow media items & DM conversations once.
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
    let dmTriggered = 0;
    const errors = [];

    try {
      const account = repos.accounts.getPrimary();
      if (!account) {
        return { checkedMedia: 0, triggered: 0, dmTriggered: 0, errors: [] };
      }

      const activeRules = repos.rules.list().filter((r) => Boolean(r.is_active));
      if (activeRules.length === 0) {
        return { checkedMedia: 0, triggered: 0, dmTriggered: 0, errors: [] };
      }

      // 1) Poll Comments on active workflow Posts/Reels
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
            if (repos.idempotency.has(`comment:${commentId}`)) continue;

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

      // 2) Poll DM Conversations for Quick Reply taps ("Send me the link 👇", "I'm Following ✅")
      try {
        const convRes = await metaClient.getConversations({
          igUserId: account.ig_user_id,
          accessToken: account.access_token,
          limit: 10,
        });
        const conversations = Array.isArray(convRes?.data) ? convRes.data : [];
        const minMessageMs = ignoreCreatedAtCutoff
          ? 0
          : Math.max(
              (Number(account.obtained_at) || 0) - RULE_GRACE_MS,
              Date.now() - ONE_DAY_MS
            );

        for (const conv of conversations) {
          const messages = Array.isArray(conv?.messages?.data)
            ? [...conv.messages.data].reverse()
            : [];

          for (const msg of messages) {
            const msgId = msg?.id ? String(msg.id) : null;
            const senderId = msg?.from?.id ? String(msg.from.id) : null;
            if (!msgId || !senderId || senderId === String(account.ig_user_id)) {
              continue;
            }
            if (repos.idempotency.has(`msg:${msgId}`)) {
              continue;
            }

            const msgMs = parseUtcMs(msg.created_time);
            if (minMessageMs > 0 && msgMs > 0 && msgMs < minMessageMs) {
              continue;
            }

            const payload = resolveDmPayload(msg.message, senderId, activeRules);
            if (!payload) continue;

            if (repos.webhookLogs.hasRecentMessaging(senderId, msg.message, 25)) {
              repos.idempotency.claim(`msg:${msgId}`, 'messages');
              continue;
            }

            await webhookService.handleMessagingEvent(account.ig_user_id, {
              sender: { id: senderId },
              recipient: { id: account.ig_user_id },
              timestamp: msgMs || Date.now(),
              message: {
                mid: msgId,
                text: msg.message || '',
                quick_reply: { payload },
              },
            });
            dmTriggered++;
          }
        }
      } catch (err) {
        errors.push({ conversations: true, error: err.message });
      }

      return { checkedMedia, triggered, dmTriggered, errors };
    } finally {
      isPolling = false;
    }
  }

  return {
    pollActiveComments,
  };
}
