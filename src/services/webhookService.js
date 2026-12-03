import crypto from 'node:crypto';
import { pickDeterministicReply } from '../db/repositories.js';

const PAYLOAD_REGEX = /^(GET_LINK|VERIFY_FOLLOW):(\d+)$/;

/**
 * Service handling Meta Webhook signature validation, idempotency,
 * and Comment-to-DM Connected Workflows (two-step consent + follow verification).
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.repos
 * @param {object} deps.metaClient
 */
export function createWebhookService({ config, repos, metaClient }) {
  /**
   * Verify Meta's X-Hub-Signature-256 HMAC header against raw request body.
   * @param {Buffer | undefined} rawBody
   * @param {string | undefined} signatureHeader
   * @returns {boolean}
   */
  function verifySignature(rawBody, signatureHeader) {
    if (!config.metaAppSecret || !Buffer.isBuffer(rawBody) || !signatureHeader) {
      return false;
    }

    const prefix = 'sha256=';
    if (!signatureHeader.startsWith(prefix)) {
      return false;
    }

    const receivedHex = signatureHeader.slice(prefix.length).trim();
    const expectedHex = crypto
      .createHmac('sha256', config.metaAppSecret)
      .update(rawBody)
      .digest('hex');

    const receivedBuf = Buffer.from(receivedHex, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');

    if (
      receivedBuf.length === 0 ||
      receivedBuf.length !== expectedBuf.length
    ) {
      return false;
    }

    return crypto.timingSafeEqual(receivedBuf, expectedBuf);
  }

  /**
   * Resolve connected account for an incoming webhook entry.id.
   * @param {string | undefined} entryId
   */
  function resolveAccount(entryId) {
    if (entryId) {
      const exact = repos.accounts.getByIgUserId(String(entryId));
      if (exact) return exact;
    }
    return repos.accounts.getPrimary();
  }

  /**
   * Step 1: Handle incoming `comments` webhook change.
   * Sends a deterministic public reply + Private Reply DM with Quick Reply `GET_LINK:<rule_id>`.
   */
  async function handleCommentEvent(entryId, value) {
    const rawCommentId = value?.id || value?.comment_id;
    const commentId = rawCommentId ? String(rawCommentId) : null;
    const commentText = value?.text ? String(value.text) : '';
    const mediaId = value?.media?.id ? String(value.media.id) : null;
    const fromId = value?.from?.id ? String(value.from.id) : null;
    const fromUsername = value?.from?.username ? String(value.from.username) : null;

    if (!commentId) {
      repos.webhookLogs.add({
        event_type: 'comments',
        action_taken: 'skipped_missing_comment_id',
        status: 'ignored',
        details: value,
      });
      return;
    }

    const account = resolveAccount(entryId);
    if (!account) {
      repos.webhookLogs.add({
        event_type: 'comments',
        event_id: commentId,
        sender_id: fromId,
        sender_username: fromUsername,
        media_id: mediaId,
        comment_text: commentText,
        action_taken: 'no_connected_account',
        status: 'error',
      });
      return;
    }

    if (
      (fromId && fromId === String(account.ig_user_id)) ||
      (fromUsername &&
        fromUsername.toLowerCase() === String(account.username).toLowerCase())
    ) {
      repos.webhookLogs.add({
        event_type: 'comments',
        event_id: commentId,
        sender_id: fromId,
        sender_username: fromUsername,
        media_id: mediaId,
        comment_text: commentText,
        action_taken: 'ignored_self_comment',
        status: 'ignored',
      });
      return;
    }

    const eventKey = `comment:${commentId}`;
    if (!repos.idempotency.claim(eventKey, 'comments')) {
      repos.webhookLogs.add({
        event_type: 'comments',
        event_id: commentId,
        sender_id: fromId,
        sender_username: fromUsername,
        media_id: mediaId,
        comment_text: commentText,
        action_taken: 'duplicate_comment_skipped',
        status: 'duplicate',
      });
      return;
    }

    let anyExternalActionSent = false;
    try {
      const matchResult = repos.rules.findMatchingRule(mediaId, commentText);
      if (!matchResult) {
        repos.webhookLogs.add({
          event_type: 'comments',
          event_id: commentId,
          sender_id: fromId,
          sender_username: fromUsername,
          media_id: mediaId,
          comment_text: commentText,
          action_taken: 'no_keyword_match',
          status: 'ignored',
        });
        return;
      }

      const { rule, matchedKeyword } = matchResult;
      const publicReplyText = pickDeterministicReply(
        rule.public_reply_text,
        rule.comments_matched
      );

      // 1a. Public reply to comment (deterministic rotation)
      const publicReplyRes = await metaClient.replyToComment(
        commentId,
        publicReplyText,
        account.access_token
      );
      anyExternalActionSent = true;

      // 1b. Private Reply DM with Quick Reply button to establish user consent
      const privateReplyRes = await metaClient.sendPrivateReplyWithQuickReply({
        igUserId: account.ig_user_id,
        commentId,
        text:
          rule.consent_prompt_text ||
          "Hey there! 👋 So glad you stopped by — tap below and I'll send the link straight to you!",
        quickReplyTitle: (rule.consent_button_title || 'Yes, send it! 🙌').slice(
          0,
          20
        ),
        quickReplyPayload: `GET_LINK:${rule.id}`,
        accessToken: account.access_token,
      });

      repos.rules.recordCommentMatch(rule.id);
      if (fromId) {
        repos.dmSessions.set(fromId, rule.id);
      }

      repos.webhookLogs.add({
        event_type: 'comments',
        event_id: commentId,
        sender_id: fromId,
        sender_username: fromUsername,
        media_id: mediaId,
        comment_text: commentText,
        matched_rule_id: rule.id,
        follow_status: null,
        action_taken: 'public_reply + private_reply_consent_prompt',
        status: 'success',
        details: {
          workflowName: rule.name,
          matchedKeyword,
          publicReplyText,
          publicReplyId: publicReplyRes?.id || null,
          privateReplyId: privateReplyRes?.message_id || null,
        },
      });
    } catch (err) {
      if (!anyExternalActionSent) {
        repos.idempotency.release(eventKey);
      }
      repos.webhookLogs.add({
        event_type: 'comments',
        event_id: commentId,
        sender_id: fromId,
        sender_username: fromUsername,
        media_id: mediaId,
        comment_text: commentText,
        action_taken: 'comment_handler_failed',
        status: 'error',
        details: {
          error: err.message,
          code: err.code || null,
          subcode: err.subcode || null,
        },
      });
    }
  }

  /**
   * Step 2: Handle `messages` and `messaging_postbacks` webhook events.
   * Once user taps `GET_LINK:<rule_id>` or `VERIFY_FOLLOW:<rule_id>`,
   * consent is established and `is_user_follow_business` can be queried safely.
   */
  async function handleMessagingEvent(entryId, event) {
    if (event?.message?.is_echo) {
      return;
    }

    const senderId = event?.sender?.id ? String(event.sender.id) : null;
    const account = resolveAccount(entryId);
    if (!account) {
      repos.webhookLogs.add({
        event_type: 'messages',
        sender_id: senderId,
        action_taken: 'no_connected_account',
        status: 'error',
      });
      return;
    }

    if (!senderId || senderId === String(account.ig_user_id)) {
      return;
    }

    const quickReplyPayload = event?.message?.quick_reply?.payload || null;
    const postbackPayload = event?.postback?.payload || null;
    const payload = String(quickReplyPayload || postbackPayload || '').trim();
    const eventType = postbackPayload ? 'messaging_postbacks' : 'messages';
    const rawText =
      event?.message?.text || event?.postback?.title || payload || '';

    const mid =
      event?.message?.mid ||
      event?.postback?.mid ||
      `postback:${senderId}:${event?.timestamp || ''}:${payload}`;

    const eventKey = `msg:${mid}`;
    if (!repos.idempotency.claim(eventKey, eventType)) {
      repos.webhookLogs.add({
        event_type: eventType,
        event_id: String(mid),
        sender_id: senderId,
        comment_text: rawText,
        action_taken: 'duplicate_message_skipped',
        status: 'duplicate',
      });
      return;
    }

    const match = PAYLOAD_REGEX.exec(payload);
    if (!match) {
      repos.webhookLogs.add({
        event_type: eventType,
        event_id: String(mid),
        sender_id: senderId,
        comment_text: rawText,
        action_taken: 'non_automation_message_ignored',
        status: 'ignored',
      });
      return;
    }

    const [, intent, ruleIdStr] = match;
    const rule = repos.rules.getById(Number(ruleIdStr));
    if (!rule) {
      repos.webhookLogs.add({
        event_type: eventType,
        event_id: String(mid),
        sender_id: senderId,
        comment_text: rawText,
        matched_rule_id: Number(ruleIdStr),
        action_taken: 'rule_not_found',
        status: 'error',
      });
      return;
    }

    if (intent === 'GET_LINK') {
      repos.rules.recordConsentTap(rule.id);
    }
    repos.dmSessions.set(senderId, rule.id);

    try {
      let senderUsername = null;
      let followStatus = 'skipped';
      let isFollowing = true;

      if (rule.require_follow) {
        const userProfile = await metaClient.getUserFollowStatus(
          senderId,
          account.access_token
        );
        senderUsername = userProfile?.username || null;
        isFollowing = Boolean(userProfile?.is_user_follow_business);
        followStatus = isFollowing ? 'true' : 'false';
        if (isFollowing) {
          repos.rules.recordFollowPass(rule.id);
        }
      }

      if (isFollowing) {
        const who = senderUsername ? `@${senderUsername}` : 'friend';
        const greetingPrefix =
          intent === 'VERIFY_FOLLOW'
            ? `Hey ${who}! 🎉 Awesome, you're verified! `
            : `Hey ${who}! 👋 `;
        const dmBodyText = `${greetingPrefix}${rule.dm_success_text}`;

        const dmRes = await metaClient.sendLinkCtaDm({
          igUserId: account.ig_user_id,
          recipientIgsid: senderId,
          text: dmBodyText,
          buttonTitle: rule.dm_button_title || 'Open Link',
          url: rule.dm_link_url,
          accessToken: account.access_token,
        });

        repos.rules.recordDmSent(rule.id);

        repos.webhookLogs.add({
          event_type: eventType,
          event_id: String(mid),
          sender_id: senderId,
          sender_username: senderUsername,
          media_id: rule.media_id,
          comment_text: rawText,
          matched_rule_id: rule.id,
          follow_status: followStatus,
          action_taken:
            intent === 'VERIFY_FOLLOW'
              ? 'reverified_follow_and_sent_cta_dm'
              : 'sent_cta_dm_link',
          status: 'success',
          details: {
            intent,
            messageId: dmRes?.message_id || null,
            dm_link_url: rule.dm_link_url,
            dm_button_title: rule.dm_button_title,
          },
        });
      } else {
        const promptRes = await metaClient.sendFollowPromptDm({
          igUserId: account.ig_user_id,
          recipientIgsid: senderId,
          recipientUsername: senderUsername,
          businessUsername: account.username,
          telegramUrl: rule.telegram_url || config.telegramChannelUrl || '',
          ruleId: rule.id,
          accessToken: account.access_token,
        });

        repos.webhookLogs.add({
          event_type: eventType,
          event_id: String(mid),
          sender_id: senderId,
          sender_username: senderUsername,
          media_id: rule.media_id,
          comment_text: rawText,
          matched_rule_id: rule.id,
          follow_status: followStatus,
          action_taken: 'sent_follow_required_prompt',
          status: 'success',
          details: {
            intent,
            messageId: promptRes?.message_id || null,
          },
        });
      }
    } catch (err) {
      repos.webhookLogs.add({
        event_type: eventType,
        event_id: String(mid),
        sender_id: senderId,
        media_id: rule.media_id,
        comment_text: rawText,
        matched_rule_id: rule.id,
        action_taken: 'messaging_handler_failed',
        status: 'error',
        details: {
          intent,
          error: err.message,
          code: err.code || null,
          subcode: err.subcode || null,
        },
      });
    }
  }

  /**
   * Process an entire Meta Webhook payload asynchronously.
   * @param {object} payload
   */
  async function processWebhookPayload(payload) {
    if (!payload || !Array.isArray(payload.entry)) {
      return;
    }

    for (const entry of payload.entry) {
      const entryId = entry?.id ? String(entry.id) : undefined;

      if (Array.isArray(entry.changes)) {
        for (const change of entry.changes) {
          if (change?.field === 'comments') {
            await handleCommentEvent(entryId, change.value);
          }
        }
      }

      if (Array.isArray(entry.messaging)) {
        for (const messagingEvent of entry.messaging) {
          await handleMessagingEvent(entryId, messagingEvent);
        }
      }
    }
  }

  return {
    verifySignature,
    processWebhookPayload,
    handleCommentEvent,
    handleMessagingEvent,
  };
}
