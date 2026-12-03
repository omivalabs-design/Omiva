const RATE_LIMIT_ERROR_CODES = new Set([2, 4, 17, 32, 613]);

export class MetaApiError extends Error {
  /**
   * @param {string} message
   * @param {object} details
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'MetaApiError';
    this.status = details.status || 500;
    this.code = details.code || null;
    this.subcode = details.subcode || null;
    this.fbtraceId = details.fbtraceId || null;
    this.raw = details.raw || null;
  }
}

/**
 * Sleep helper.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Create a Meta Graph API client supporting both:
 * - AUTH_MODE=unified (graph.facebook.com + Facebook Login for Business SUAT)
 * - AUTH_MODE=instagram_login (graph.instagram.com + Instagram Login)
 * @param {object} options
 * @param {object} options.config
 * @param {typeof fetch} [options.fetchFn]
 * @param {(ms: number) => Promise<void>} [options.sleepFn]
 */
export function createMetaClient({
  config,
  fetchFn = globalThis.fetch,
  sleepFn = defaultSleep,
}) {
  const graphHost =
    config.authMode === 'unified'
      ? 'https://graph.facebook.com'
      : 'https://graph.instagram.com';
  const graphBase = `${graphHost}/${config.graphApiVersion}`;

  /**
   * Execute an HTTP request with exponential backoff on rate limits and transient 5xx.
   * @param {string} url
   * @param {RequestInit} init
   * @param {number} [maxRetries=3]
   */
  async function requestWithBackoff(url, init = {}, maxRetries = 3) {
    let lastError;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const res = await fetchFn(url, init);
        const text = await res.text();
        let data = {};
        if (text) {
          try {
            data = JSON.parse(text);
          } catch {
            data = { rawText: text };
          }
        }

        const metaErr = data?.error;
        const isRateLimit =
          res.status === 429 ||
          (metaErr && RATE_LIMIT_ERROR_CODES.has(Number(metaErr.code)));
        const isTransient5xx = res.status >= 500 && res.status < 600;

        if ((isRateLimit || isTransient5xx) && attempt < maxRetries) {
          const retryAfterSec = Number.parseInt(
            res.headers?.get?.('retry-after') || '',
            10
          );
          const backoffMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? retryAfterSec * 1000
              : 1000 * 2 ** attempt + Math.floor(Math.random() * 250);
          await sleepFn(backoffMs);
          continue;
        }

        if (!res.ok || metaErr) {
          const message =
            metaErr?.message ||
            data?.error_message ||
            `Meta API HTTP ${res.status}`;
          throw new MetaApiError(message, {
            status: res.status,
            code: metaErr?.code ?? null,
            subcode: metaErr?.error_subcode ?? null,
            fbtraceId: metaErr?.fbtrace_id ?? null,
            raw: data,
          });
        }

        return data;
      } catch (err) {
        if (err instanceof MetaApiError) {
          throw err;
        }
        lastError = err;
        if (attempt < maxRetries) {
          await sleepFn(1000 * 2 ** attempt);
          continue;
        }
      }
    }

    throw lastError || new Error('Meta API request failed');
  }

  /**
   * Call a versioned Graph API endpoint with Bearer token auth.
   */
  async function graphRequest(path, { method = 'GET', accessToken, params, body } = {}) {
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(`${graphBase}${cleanPath}`);
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers = {
      Accept: 'application/json',
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    const init = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return requestWithBackoff(url.toString(), init);
  }

  return {
    /**
     * Unified Login: Exchange OAuth code for a Business Integration System User Access Token.
     */
    async exchangeUnifiedCodeForToken(code) {
      const url = new URL(
        `https://graph.facebook.com/${config.graphApiVersion}/oauth/access_token`
      );
      url.searchParams.set('client_id', config.metaAppId);
      url.searchParams.set('client_secret', config.metaAppSecret);
      url.searchParams.set('redirect_uri', config.instagramRedirectUri);
      url.searchParams.set('code', code);

      return requestWithBackoff(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
    },

    /**
     * Unified Login: Fetch assigned Instagram Professional accounts for this token.
     */
    async getAssignedInstagramAccounts(accessToken) {
      return graphRequest('/me/assigned_instagram_accounts', {
        accessToken,
        params: { fields: 'id,username' },
      });
    },

    /**
     * Subscribe an Instagram account to app webhooks (comments, messages, messaging_postbacks).
     */
    async subscribeAppToWebhooks({ igUserId, accessToken }) {
      return graphRequest(`/${encodeURIComponent(igUserId)}/subscribed_apps`, {
        method: 'POST',
        accessToken,
        params: {
          subscribed_fields: 'comments,messages,messaging_postbacks',
        },
      });
    },

    /**
     * Instagram Login: Exchange OAuth authorization code for a short-lived token.
     */
    async exchangeCodeForShortToken(code) {
      const form = new URLSearchParams({
        client_id: config.instagramAppId,
        client_secret: config.instagramAppSecret,
        grant_type: 'authorization_code',
        redirect_uri: config.instagramRedirectUri,
        code,
      });

      return requestWithBackoff('https://api.instagram.com/oauth/access_token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: form.toString(),
      });
    },

    /**
     * Instagram Login: Exchange short-lived token for a 60-day long-lived token.
     */
    async exchangeForLongLivedToken(shortLivedToken) {
      const url = new URL('https://graph.instagram.com/access_token');
      url.searchParams.set('grant_type', 'ig_exchange_token');
      url.searchParams.set('client_secret', config.instagramAppSecret);
      url.searchParams.set('access_token', shortLivedToken);
      return requestWithBackoff(url.toString(), { method: 'GET' });
    },

    /**
     * Instagram Login: Refresh a long-lived Instagram token (extends validity by 60 days).
     */
    async refreshLongLivedToken(longLivedToken) {
      const url = new URL('https://graph.instagram.com/refresh_access_token');
      url.searchParams.set('grant_type', 'ig_refresh_token');
      url.searchParams.set('access_token', longLivedToken);
      return requestWithBackoff(url.toString(), { method: 'GET' });
    },

    /**
     * Instagram Login: Fetch the authenticated user's user_id and username.
     */
    async getMyProfile(accessToken) {
      return graphRequest('/me', {
        accessToken,
        params: { fields: 'user_id,username' },
      });
    },

    /**
     * Fetch published Posts and Reels for the connected Instagram account.
     */
    async getAccountMedia({ igUserId, accessToken, after, limit = 25 }) {
      const params = {
        fields:
          'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,comments_count,like_count',
        limit,
      };
      if (after) {
        params.after = after;
      }
      return graphRequest(`/${encodeURIComponent(igUserId)}/media`, {
        method: 'GET',
        accessToken,
        params,
      });
    },

    /**
     * Fetch metadata for a single Instagram Media object.
     */
    async getSingleMedia({ mediaId, accessToken }) {
      return graphRequest(`/${encodeURIComponent(mediaId)}`, {
        method: 'GET',
        accessToken,
        params: {
          fields:
            'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,comments_count,like_count',
        },
      });
    },

    /**
     * Fetch recent comments on a specific Instagram Post/Reel (polling backstop).
     */
    async getMediaComments({ mediaId, accessToken, limit = 15 }) {
      return graphRequest(`/${encodeURIComponent(mediaId)}/comments`, {
        method: 'GET',
        accessToken,
        params: {
          fields: 'id,text,username,from,timestamp',
          limit,
        },
      });
    },

    /**
     * Post a public reply to an Instagram comment.
     */
    async replyToComment(commentId, message, accessToken) {
      return graphRequest(`/${encodeURIComponent(commentId)}/replies`, {
        method: 'POST',
        accessToken,
        body: { message },
      });
    },

    /**
     * Send a Private Reply DM triggered by a comment_id (Step 1 of two-step consent).
     */
    async sendPrivateReplyWithQuickReply({
      igUserId,
      commentId,
      text,
      quickReplyTitle,
      quickReplyPayload,
      accessToken,
    }) {
      return graphRequest(`/${encodeURIComponent(igUserId)}/messages`, {
        method: 'POST',
        accessToken,
        body: {
          recipient: { comment_id: String(commentId) },
          message: {
            text,
            quick_replies: [
              {
                content_type: 'text',
                title: quickReplyTitle,
                payload: quickReplyPayload,
              },
            ],
          },
        },
      });
    },

    /**
     * Fetch recent Instagram DM conversations & latest messages (polling backstop).
     */
    async getConversations({ igUserId, accessToken, limit = 10 }) {
      return graphRequest(`/${encodeURIComponent(igUserId)}/conversations`, {
        method: 'GET',
        accessToken,
        params: {
          platform: 'instagram',
          fields:
            'id,participants,messages.limit(5){id,from,to,message,created_time}',
          limit,
        },
      });
    },

    /**
     * Query user profile & follow relationship after user consent is established.
     */
    async getUserFollowStatus(igsid, accessToken) {
      return graphRequest(`/${encodeURIComponent(igsid)}`, {
        method: 'GET',
        accessToken,
        params: { fields: 'username,is_user_follow_business' },
      });
    },

    /**
     * Send a friendly DM asking the user to follow (and optionally join Telegram),
     * with a Profile redirect button, optional Telegram button, and "I'm Following ✅" quick reply.
     */
    async sendFollowPromptDm({
      igUserId,
      recipientIgsid,
      recipientUsername,
      businessUsername,
      telegramUrl,
      ruleId,
      accessToken,
    }) {
      const cleanUsername = String(businessUsername || '').replace(/^@/, '');
      const profileUrl = `https://www.instagram.com/${encodeURIComponent(cleanUsername)}/`;
      const greeting = recipientUsername ? `Hey @${recipientUsername}! 💛` : 'Hey there! 💛';
      const cleanTgUrl = String(telegramUrl || '').trim();

      const buttons = [
        {
          type: 'web_url',
          url: profileUrl,
          title: `Follow @${cleanUsername}`.slice(0, 20),
        },
      ];

      let ctaText = `${greeting} Quick step before I unlock your link — follow @${cleanUsername} (and check out our Telegram channel in bio for bonus updates!).\n\nOnce done, tap "I'm Following ✅" below!`;
      if (cleanTgUrl) {
        buttons.push({
          type: 'web_url',
          url: cleanTgUrl,
          title: 'Join Telegram ✈️',
        });
        ctaText = `${greeting} Before I unlock your link, please:\n1️⃣ Follow @${cleanUsername}\n2️⃣ Join our Telegram community for bonus drops & updates\n\nOnce you're in, tap "I'm Following ✅" below!`;
      }

      const quickReplies = [
        {
          content_type: 'text',
          title: "I'm Following ✅",
          payload: `VERIFY_FOLLOW:${ruleId}`,
        },
      ];

      try {
        return await graphRequest(`/${encodeURIComponent(igUserId)}/messages`, {
          method: 'POST',
          accessToken,
          body: {
            recipient: { id: String(recipientIgsid) },
            message: {
              attachment: {
                type: 'template',
                payload: {
                  template_type: 'button',
                  text: ctaText,
                  buttons,
                },
              },
              quick_replies: quickReplies,
            },
          },
        });
      } catch (err) {
        if (err instanceof MetaApiError && err.status === 400) {
          const fallbackText = cleanTgUrl
            ? `${greeting} Quick step before I unlock your link:\n• Follow @${cleanUsername}: ${profileUrl}\n• Join Telegram: ${cleanTgUrl}\n\nTap "I'm Following ✅" below once done!`
            : `${greeting} Please follow @${cleanUsername} here:\n${profileUrl}\n\nTap "I'm Following ✅" below once done!`;
          return graphRequest(`/${encodeURIComponent(igUserId)}/messages`, {
            method: 'POST',
            accessToken,
            body: {
              recipient: { id: String(recipientIgsid) },
              message: {
                text: fallbackText,
                quick_replies: quickReplies,
              },
            },
          });
        }
        throw err;
      }
    },

    /**
     * Send a standard text DM to an IGSID.
     */
    async sendDirectMessage({ igUserId, recipientIgsid, text, accessToken }) {
      return graphRequest(`/${encodeURIComponent(igUserId)}/messages`, {
        method: 'POST',
        accessToken,
        body: {
          recipient: { id: String(recipientIgsid) },
          message: { text },
        },
      });
    },

    /**
     * Send a final DM containing a clickable web_url CTA button + fallback link text.
     */
    async sendLinkCtaDm({
      igUserId,
      recipientIgsid,
      text,
      buttonTitle = 'Open Link',
      url,
      accessToken,
    }) {
      const safeTitle = String(buttonTitle || 'Open Link').trim().slice(0, 20) || 'Open Link';
      const bodyText = `${text}\n\n${url}`.slice(0, 640);
      try {
        return await graphRequest(`/${encodeURIComponent(igUserId)}/messages`, {
          method: 'POST',
          accessToken,
          body: {
            recipient: { id: String(recipientIgsid) },
            message: {
              attachment: {
                type: 'template',
                payload: {
                  template_type: 'button',
                  text: bodyText,
                  buttons: [
                    {
                      type: 'web_url',
                      url: String(url),
                      title: safeTitle,
                    },
                  ],
                },
              },
            },
          },
        });
      } catch (err) {
        if (err instanceof MetaApiError && err.status === 400) {
          return this.sendDirectMessage({
            igUserId,
            recipientIgsid,
            text: bodyText,
            accessToken,
          });
        }
        throw err;
      }
    },

    /**
     * Step 1 of Reel publishing: create a REELS media container.
     */
    async createReelContainer({
      igUserId,
      videoUrl,
      caption,
      shareToFeed = true,
      accessToken,
    }) {
      return graphRequest(`/${encodeURIComponent(igUserId)}/media`, {
        method: 'POST',
        accessToken,
        body: {
          media_type: 'REELS',
          video_url: videoUrl,
          caption,
          share_to_feed: shareToFeed,
        },
      });
    },

    /**
     * Step 2 of Reel publishing: check container upload/processing status.
     */
    async getMediaContainerStatus(containerId, accessToken) {
      return graphRequest(`/${encodeURIComponent(containerId)}`, {
        method: 'GET',
        accessToken,
        params: { fields: 'status_code,status' },
      });
    },

    /**
     * Step 3 of Reel publishing: publish finished container.
     */
    async publishMediaContainer({ igUserId, creationId, accessToken }) {
      return graphRequest(`/${encodeURIComponent(igUserId)}/media_publish`, {
        method: 'POST',
        accessToken,
        body: { creation_id: String(creationId) },
      });
    },
  };
}
