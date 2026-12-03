/**
 * Parse comma-separated keyword list into normalized lowercase terms.
 * @param {string} keywordStr
 * @returns {string[]}
 */
export function parseKeywords(keywordStr) {
  return String(keywordStr || '')
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Pick a deterministic public reply variation from newline or pipe-separated text.
 * @param {string} replyTemplate
 * @param {number} counter
 * @returns {string}
 */
export function pickDeterministicReply(replyTemplate, counter = 0) {
  const variations = String(replyTemplate || '')
    .split(/\r?\n|\|/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (variations.length === 0) return 'Check your DMs!';
  const idx = Math.abs(Number(counter) || 0) % variations.length;
  return variations[idx];
}

/**
 * Data access layer wrapping better-sqlite3 prepared statements.
 * @param {import('better-sqlite3').Database} db
 */
export function createRepositories(db) {
  const statements = {
    upsertAccount: db.prepare(`
      INSERT INTO accounts (
        ig_user_id, username, access_token, token_type, scopes,
        obtained_at, expires_at, last_refreshed_at, updated_at
      ) VALUES (
        @ig_user_id, @username, @access_token, @token_type, @scopes,
        @obtained_at, @expires_at, @last_refreshed_at, datetime('now')
      )
      ON CONFLICT(ig_user_id) DO UPDATE SET
        username = excluded.username,
        access_token = excluded.access_token,
        token_type = excluded.token_type,
        scopes = excluded.scopes,
        obtained_at = excluded.obtained_at,
        expires_at = excluded.expires_at,
        last_refreshed_at = excluded.last_refreshed_at,
        updated_at = datetime('now')
    `),
    getAccountByIgUserId: db.prepare(`
      SELECT * FROM accounts WHERE ig_user_id = ? LIMIT 1
    `),
    getPrimaryAccount: db.prepare(`
      SELECT * FROM accounts ORDER BY updated_at DESC, id DESC LIMIT 1
    `),
    listAccounts: db.prepare(`
      SELECT id, ig_user_id, username, token_type, scopes, obtained_at, expires_at, last_refreshed_at, created_at, updated_at
      FROM accounts ORDER BY updated_at DESC
    `),
    listAccountsNeedingRefresh: db.prepare(`
      SELECT * FROM accounts WHERE COALESCE(last_refreshed_at, obtained_at) <= ?
    `),
    updateAccountToken: db.prepare(`
      UPDATE accounts
      SET access_token = @access_token,
          expires_at = @expires_at,
          last_refreshed_at = @last_refreshed_at,
          updated_at = datetime('now')
      WHERE ig_user_id = @ig_user_id
    `),
    deleteAccountByIgUserId: db.prepare(`
      DELETE FROM accounts WHERE ig_user_id = ?
    `),

    upsertMediaItem: db.prepare(`
      INSERT INTO media_items (
        id, ig_user_id, media_type, media_product_type, caption,
        media_url, thumbnail_url, permalink, timestamp, comments_count, like_count, synced_at
      ) VALUES (
        @id, @ig_user_id, @media_type, @media_product_type, @caption,
        @media_url, @thumbnail_url, @permalink, @timestamp, @comments_count, @like_count, datetime('now')
      )
      ON CONFLICT(id) DO UPDATE SET
        ig_user_id = excluded.ig_user_id,
        media_type = excluded.media_type,
        media_product_type = excluded.media_product_type,
        caption = excluded.caption,
        media_url = excluded.media_url,
        thumbnail_url = excluded.thumbnail_url,
        permalink = excluded.permalink,
        timestamp = excluded.timestamp,
        comments_count = excluded.comments_count,
        like_count = excluded.like_count,
        synced_at = datetime('now')
    `),
    listMediaByUser: db.prepare(`
      SELECT * FROM media_items
      WHERE ig_user_id = ?
      ORDER BY COALESCE(timestamp, synced_at) DESC, id DESC
    `),
    getMediaById: db.prepare(`
      SELECT * FROM media_items WHERE id = ? LIMIT 1
    `),

    listRules: db.prepare(`
      SELECT
        r.*,
        m.permalink AS media_permalink,
        m.thumbnail_url AS media_thumbnail_url,
        m.media_url AS media_preview_url,
        m.caption AS media_caption,
        m.media_product_type AS media_product_type,
        m.media_type AS media_type
      FROM keyword_rules r
      LEFT JOIN media_items m ON m.id = r.media_id
      ORDER BY
        CASE WHEN r.media_id IS NULL THEN 1 ELSE 0 END,
        r.id DESC
    `),
    getRuleById: db.prepare(`
      SELECT * FROM keyword_rules WHERE id = ? LIMIT 1
    `),
    listActiveRulesForMediaOrGlobal: db.prepare(`
      SELECT * FROM keyword_rules
      WHERE is_active = 1 AND (media_id = ? OR media_id IS NULL)
      ORDER BY CASE WHEN media_id IS NOT NULL THEN 0 ELSE 1 END, id DESC
    `),
    listActiveGlobalRules: db.prepare(`
      SELECT * FROM keyword_rules
      WHERE is_active = 1 AND media_id IS NULL
      ORDER BY id DESC
    `),
    createRule: db.prepare(`
      INSERT INTO keyword_rules (
        media_id, name, keyword, match_mode, public_reply_text,
        consent_prompt_text, consent_button_title, dm_link_url,
        dm_success_text, dm_button_title, telegram_url, require_follow, is_active
      ) VALUES (
        @media_id, @name, @keyword, @match_mode, @public_reply_text,
        @consent_prompt_text, @consent_button_title, @dm_link_url,
        @dm_success_text, @dm_button_title, @telegram_url, @require_follow, @is_active
      )
    `),
    updateRule: db.prepare(`
      UPDATE keyword_rules
      SET media_id = @media_id,
          name = @name,
          keyword = @keyword,
          match_mode = @match_mode,
          public_reply_text = @public_reply_text,
          consent_prompt_text = @consent_prompt_text,
          consent_button_title = @consent_button_title,
          dm_link_url = @dm_link_url,
          dm_success_text = @dm_success_text,
          dm_button_title = @dm_button_title,
          telegram_url = @telegram_url,
          require_follow = @require_follow,
          is_active = @is_active,
          updated_at = datetime('now')
      WHERE id = @id
    `),
    deleteRule: db.prepare(`
      DELETE FROM keyword_rules WHERE id = ?
    `),
    incrementCommentsMatched: db.prepare(`
      UPDATE keyword_rules SET comments_matched = comments_matched + 1 WHERE id = ?
    `),
    incrementConsentTaps: db.prepare(`
      UPDATE keyword_rules SET consent_taps = consent_taps + 1 WHERE id = ?
    `),
    incrementFollowChecksPassed: db.prepare(`
      UPDATE keyword_rules SET follow_checks_passed = follow_checks_passed + 1 WHERE id = ?
    `),
    incrementDmsSent: db.prepare(`
      UPDATE keyword_rules SET dms_sent = dms_sent + 1 WHERE id = ?
    `),

    claimProcessedEvent: db.prepare(`
      INSERT OR IGNORE INTO processed_events (event_key, event_type)
      VALUES (?, ?)
    `),
    hasProcessedEvent: db.prepare(`
      SELECT 1 AS found FROM processed_events WHERE event_key = ? LIMIT 1
    `),
    releaseProcessedEvent: db.prepare(`
      DELETE FROM processed_events WHERE event_key = ?
    `),

    insertWebhookLog: db.prepare(`
      INSERT INTO webhook_logs (
        event_type, event_id, sender_id, sender_username, media_id,
        comment_text, matched_rule_id, follow_status, action_taken, status, details_json
      ) VALUES (
        @event_type, @event_id, @sender_id, @sender_username, @media_id,
        @comment_text, @matched_rule_id, @follow_status, @action_taken, @status, @details_json
      )
    `),
    listWebhookLogs: db.prepare(`
      SELECT * FROM webhook_logs ORDER BY id DESC LIMIT ?
    `),
    clearWebhookLogs: db.prepare(`
      DELETE FROM webhook_logs
    `),
    hasRecentMessagingLog: db.prepare(`
      SELECT 1 AS found FROM webhook_logs
      WHERE sender_id = ?
        AND lower(COALESCE(comment_text, '')) = lower(?)
        AND event_type IN ('messages', 'messaging_postbacks')
        AND status = 'success'
        AND created_at >= datetime('now', ?)
      LIMIT 1
    `),

    insertPublishLog: db.prepare(`
      INSERT INTO publish_logs (folder_name, ig_user_id, status)
      VALUES (@folder_name, @ig_user_id, @status)
    `),
    updatePublishLog: db.prepare(`
      UPDATE publish_logs
      SET container_id = @container_id,
          media_id = @media_id,
          dm_rule_id = @dm_rule_id,
          status = @status,
          error_message = @error_message,
          finished_at = datetime('now')
      WHERE id = @id
    `),
    listPublishLogs: db.prepare(`
      SELECT * FROM publish_logs ORDER BY id DESC LIMIT ?
    `),

    insertDataDeletionRequest: db.prepare(`
      INSERT INTO data_deletion_requests (confirmation_code, ig_user_id, status)
      VALUES (@confirmation_code, @ig_user_id, @status)
    `),
    getDataDeletionRequest: db.prepare(`
      SELECT * FROM data_deletion_requests WHERE confirmation_code = ? LIMIT 1
    `),

    upsertDmSession: db.prepare(`
      INSERT INTO dm_sessions (igsid, rule_id, updated_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(igsid) DO UPDATE SET
        rule_id = excluded.rule_id,
        updated_at = datetime('now')
    `),
    getDmSession: db.prepare(`
      SELECT * FROM dm_sessions WHERE igsid = ? LIMIT 1
    `),
  };

  const upsertManyMediaTx = db.transaction((items) => {
    for (const item of items) {
      statements.upsertMediaItem.run(item);
    }
  });

  return {
    accounts: {
      upsert(account) {
        statements.upsertAccount.run(account);
        return statements.getAccountByIgUserId.get(account.ig_user_id);
      },
      getByIgUserId(igUserId) {
        return statements.getAccountByIgUserId.get(String(igUserId)) || null;
      },
      getPrimary() {
        return statements.getPrimaryAccount.get() || null;
      },
      listSafe() {
        return statements.listAccounts.all();
      },
      listNeedingRefresh(cutoffMs) {
        return statements.listAccountsNeedingRefresh.all(cutoffMs);
      },
      updateToken({ ig_user_id, access_token, expires_at, last_refreshed_at }) {
        return statements.updateAccountToken.run({
          ig_user_id: String(ig_user_id),
          access_token,
          expires_at,
          last_refreshed_at,
        });
      },
      deleteByIgUserId(igUserId) {
        return statements.deleteAccountByIgUserId.run(String(igUserId));
      },
    },

    media: {
      upsertMany(items) {
        const normalized = (items || []).map((m) => ({
          id: String(m.id),
          ig_user_id: String(m.ig_user_id),
          media_type: String(m.media_type || 'VIDEO'),
          media_product_type: m.media_product_type || null,
          caption: String(m.caption || ''),
          media_url: m.media_url || null,
          thumbnail_url: m.thumbnail_url || null,
          permalink: m.permalink || null,
          timestamp: m.timestamp || null,
          comments_count: Number(m.comments_count) || 0,
          like_count: Number(m.like_count) || 0,
        }));
        upsertManyMediaTx(normalized);
        return normalized.length;
      },
      upsertOne(item) {
        return this.upsertMany([item]);
      },
      listByUser(igUserId) {
        return statements.listMediaByUser.all(String(igUserId));
      },
      getById(id) {
        return statements.getMediaById.get(String(id)) || null;
      },
    },

    rules: {
      list() {
        return statements.listRules.all();
      },
      getById(id) {
        return statements.getRuleById.get(Number(id)) || null;
      },
      findMatchingRule(mediaId, commentText) {
        const candidates = mediaId
          ? statements.listActiveRulesForMediaOrGlobal.all(String(mediaId))
          : statements.listActiveGlobalRules.all();

        const normalizedComment = String(commentText || '').trim().toLowerCase();
        if (!normalizedComment) return null;

        for (const rule of candidates) {
          const keywords = parseKeywords(rule.keyword);
          if (keywords.length === 0) continue;
          const matchMode = String(rule.match_mode || 'contains').toLowerCase();

          for (const kw of keywords) {
            if (normalizedComment === kw) {
              return { rule, matchedKeyword: kw };
            }
            if (matchMode === 'exact') {
              continue;
            }
            const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const wordRegex = new RegExp(`(^|\\W)${escaped}($|\\W)`, 'i');
            if (wordRegex.test(normalizedComment) || normalizedComment.includes(kw)) {
              return { rule, matchedKeyword: kw };
            }
          }
        }
        return null;
      },
      create(data) {
        const keywordClean = String(data.keyword).trim();
        const payload = {
          media_id: data.media_id ? String(data.media_id).trim() : null,
          name: data.name
            ? String(data.name).trim()
            : `${data.media_id ? 'Post' : 'Global'}: ${keywordClean.slice(0, 32)}`,
          keyword: keywordClean,
          match_mode:
            String(data.match_mode || 'contains').toLowerCase() === 'exact'
              ? 'exact'
              : 'contains',
          public_reply_text: String(data.public_reply_text).trim(),
          consent_prompt_text: data.consent_prompt_text
            ? String(data.consent_prompt_text).trim()
            : "Hey there! 👋 So glad you stopped by — tap below and I'll send the link straight to you!",
          consent_button_title: (data.consent_button_title
            ? String(data.consent_button_title).trim()
            : 'Yes, send it! 🙌'
          ).slice(0, 20),
          dm_link_url: String(data.dm_link_url).trim(),
          dm_success_text: String(data.dm_success_text).trim(),
          dm_button_title: (data.dm_button_title
            ? String(data.dm_button_title).trim()
            : 'Open Link'
          ).slice(0, 20),
          telegram_url: data.telegram_url
            ? String(data.telegram_url).trim()
            : '',
          require_follow: data.require_follow ? 1 : 0,
          is_active: data.is_active === false || data.is_active === 0 ? 0 : 1,
        };
        const result = statements.createRule.run(payload);
        return statements.getRuleById.get(result.lastInsertRowid);
      },
      update(id, data) {
        const existing = statements.getRuleById.get(Number(id));
        if (!existing) return null;
        statements.updateRule.run({
          id: Number(id),
          media_id:
            data.media_id !== undefined
              ? data.media_id
                ? String(data.media_id).trim()
                : null
              : existing.media_id,
          name:
            data.name !== undefined
              ? String(data.name).trim()
              : existing.name,
          keyword:
            data.keyword !== undefined
              ? String(data.keyword).trim()
              : existing.keyword,
          match_mode:
            data.match_mode !== undefined
              ? String(data.match_mode).toLowerCase() === 'exact'
                ? 'exact'
                : 'contains'
              : existing.match_mode,
          public_reply_text:
            data.public_reply_text !== undefined
              ? String(data.public_reply_text).trim()
              : existing.public_reply_text,
          consent_prompt_text:
            data.consent_prompt_text !== undefined
              ? String(data.consent_prompt_text).trim()
              : existing.consent_prompt_text,
          consent_button_title:
            data.consent_button_title !== undefined
              ? String(data.consent_button_title).trim().slice(0, 20)
              : existing.consent_button_title,
          dm_link_url:
            data.dm_link_url !== undefined
              ? String(data.dm_link_url).trim()
              : existing.dm_link_url,
          dm_success_text:
            data.dm_success_text !== undefined
              ? String(data.dm_success_text).trim()
              : existing.dm_success_text,
          dm_button_title:
            data.dm_button_title !== undefined
              ? String(data.dm_button_title).trim().slice(0, 20)
              : existing.dm_button_title,
          telegram_url:
            data.telegram_url !== undefined
              ? String(data.telegram_url || '').trim()
              : existing.telegram_url || '',
          require_follow:
            data.require_follow !== undefined
              ? data.require_follow
                ? 1
                : 0
              : existing.require_follow,
          is_active:
            data.is_active !== undefined
              ? data.is_active
                ? 1
                : 0
              : existing.is_active,
        });
        return statements.getRuleById.get(Number(id));
      },
      delete(id) {
        return statements.deleteRule.run(Number(id));
      },
      recordCommentMatch(id) {
        statements.incrementCommentsMatched.run(Number(id));
      },
      recordConsentTap(id) {
        statements.incrementConsentTaps.run(Number(id));
      },
      recordFollowPass(id) {
        statements.incrementFollowChecksPassed.run(Number(id));
      },
      recordDmSent(id) {
        statements.incrementDmsSent.run(Number(id));
      },
    },

    idempotency: {
      has(eventKey) {
        return Boolean(statements.hasProcessedEvent.get(eventKey));
      },
      claim(eventKey, eventType) {
        const info = statements.claimProcessedEvent.run(eventKey, eventType);
        return info.changes > 0;
      },
      release(eventKey) {
        statements.releaseProcessedEvent.run(eventKey);
      },
    },

    webhookLogs: {
      add(entry) {
        return statements.insertWebhookLog.run({
          event_type: entry.event_type || 'unknown',
          event_id: entry.event_id || null,
          sender_id: entry.sender_id || null,
          sender_username: entry.sender_username || null,
          media_id: entry.media_id || null,
          comment_text: entry.comment_text || null,
          matched_rule_id: entry.matched_rule_id ?? null,
          follow_status: entry.follow_status ?? null,
          action_taken: entry.action_taken || 'none',
          status: entry.status || 'success',
          details_json: entry.details ? JSON.stringify(entry.details) : null,
        });
      },
      list(limit = 100, filters = {}) {
        const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 500);
        const clauses = [];
        const params = [];

        if (filters.ruleId) {
          clauses.push('matched_rule_id = ?');
          params.push(Number(filters.ruleId));
        }
        if (filters.mediaId) {
          clauses.push('media_id = ?');
          params.push(String(filters.mediaId));
        }
        if (filters.status) {
          clauses.push('status = ?');
          params.push(String(filters.status));
        }

        if (clauses.length === 0) {
          return statements.listWebhookLogs.all(safeLimit);
        }

        const sql = `SELECT * FROM webhook_logs WHERE ${clauses.join(' AND ')} ORDER BY id DESC LIMIT ?`;
        return db.prepare(sql).all(...params, safeLimit);
      },
      clear() {
        return statements.clearWebhookLogs.run();
      },
      hasRecentMessaging(senderId, messageText = '', windowSeconds = 25) {
        if (!senderId) return false;
        return Boolean(
          statements.hasRecentMessagingLog.get(
            String(senderId),
            String(messageText || ''),
            `-${Math.max(1, Number(windowSeconds) || 25)} seconds`
          )
        );
      },
    },

    publishLogs: {
      createPending(folderName, igUserId) {
        const info = statements.insertPublishLog.run({
          folder_name: folderName,
          ig_user_id: igUserId || null,
          status: 'pending',
        });
        return Number(info.lastInsertRowid);
      },
      finish(id, { container_id = null, media_id = null, dm_rule_id = null, status, error_message = null }) {
        return statements.updatePublishLog.run({
          id: Number(id),
          container_id,
          media_id,
          dm_rule_id,
          status,
          error_message,
        });
      },
      list(limit = 50) {
        return statements.listPublishLogs.all(Math.min(Math.max(Number(limit) || 20, 1), 200));
      },
    },

    dataDeletion: {
      record(confirmationCode, igUserId, status) {
        return statements.insertDataDeletionRequest.run({
          confirmation_code: confirmationCode,
          ig_user_id: igUserId ? String(igUserId) : null,
          status,
        });
      },
      getByCode(code) {
        return statements.getDataDeletionRequest.get(code) || null;
      },
    },

    dmSessions: {
      set(igsid, ruleId) {
        if (!igsid || !ruleId) return;
        statements.upsertDmSession.run(String(igsid), Number(ruleId));
      },
      get(igsid) {
        if (!igsid) return null;
        return statements.getDmSession.get(String(igsid)) || null;
      },
    },
  };
}
