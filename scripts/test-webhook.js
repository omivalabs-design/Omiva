import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { initDatabase } from '../src/db/index.js';

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function signPayload(rawBody, secret) {
  return (
    'sha256=' +
    crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  );
}

function createSignedRequest(data, secret) {
  const payload = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${sig}.${payload}`;
}

async function run() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ig-suite-test-'));
  const dbPath = path.join(tempDir, 'test.db');

  const config = {
    port: 0,
    nodeEnv: 'test',
    isProduction: false,
    publicBaseUrl: 'https://test.example.com',
    authMode: 'instagram_login',
    metaAppId: '1234567890',
    metaConfigId: '',
    instagramAppId: '1234567890',
    instagramAppSecret: 'test_ig_secret',
    metaAppSecret: 'test_meta_app_secret',
    instagramRedirectUri: 'https://test.example.com/auth/instagram/callback',
    graphApiVersion: 'v26.0',
    webhookVerifyToken: 'verify_token_xyz',
    sessionSecret: 'test_session_secret_32_characters_ok',
    sqliteDbPath: dbPath,
    reelsQueueDir: tempDir,
    publishTimeIst: '18:30',
    enableCron: false,
    hostMode: 'self',
    tempMediaTtlSeconds: 900,
    r2: {
      accountId: '',
      accessKeyId: '',
      secretAccessKey: '',
      bucketName: '',
      publicBaseUrl: '',
      deleteAfterPublish: true,
    },
    legal: {
      appName: 'Test Suite',
      supportEmail: 'support@example.com',
      companyName: 'Test Co',
    },
  };

  const metaCalls = [];
  let mockIsFollowing = false;

  const mockFetch = async (url, init = {}) => {
    const parsedUrl = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    metaCalls.push({
      method: init.method || 'GET',
      pathname: parsedUrl.pathname,
      search: parsedUrl.search,
      body,
    });

    if (parsedUrl.pathname.endsWith('/conversations')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'conv_polled_1',
              messages: {
                data: [
                  {
                    id: 'dm_polled_verify',
                    from: { id: 'igsid_user_88', username: 'polled_tester' },
                    message: "I'm Following ✅",
                    created_time: new Date().toISOString(),
                  },
                  {
                    id: 'dm_polled_consent',
                    from: { id: 'igsid_user_88', username: 'polled_tester' },
                    message: 'Grab Pack 👇',
                    created_time: new Date(Date.now() - 5000).toISOString(),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (parsedUrl.pathname.endsWith('/comments')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'comment_polled_new',
              text: 'RESOURCE',
              timestamp: new Date().toISOString(),
              from: { id: 'igsid_user_88', username: 'polled_tester' },
            },
            {
              id: 'comment_polled_old',
              text: 'RESOURCE',
              timestamp: '2025-01-01T00:00:00+0000',
              from: { id: 'igsid_user_87', username: 'old_commenter' },
            },
            {
              id: 'comment_001',
              text: 'RESOURCE',
              timestamp: new Date().toISOString(),
              from: { id: 'igsid_user_42', username: 'commenter_alex' },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (parsedUrl.pathname.endsWith('/media')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '18000000000000999',
              media_type: 'VIDEO',
              media_product_type: 'REELS',
              caption: 'Comment LINK or RESOURCE to get the pack!',
              permalink: 'https://www.instagram.com/reel/Cxyz123/',
              thumbnail_url: 'https://cdn.example.com/thumb.jpg',
              timestamp: '2026-12-01T10:00:00+0000',
              comments_count: 14,
              like_count: 220,
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (parsedUrl.pathname.endsWith('/replies')) {
      return new Response(JSON.stringify({ id: 'reply_9001' }), { status: 200 });
    }
    if (parsedUrl.pathname.endsWith('/messages')) {
      return new Response(
        JSON.stringify({ message_id: `mid_out_${metaCalls.length}` }),
        { status: 200 }
      );
    }
    if (
      parsedUrl.pathname === '/v26.0/igsid_user_42' ||
      parsedUrl.pathname === '/v26.0/igsid_user_88'
    ) {
      return new Response(
        JSON.stringify({
          id: parsedUrl.pathname.split('/').pop(),
          username: 'commenter_alex',
          is_user_follow_business: mockIsFollowing,
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ error: { message: 'Unexpected URL' } }), {
      status: 404,
    });
  };

  const db = initDatabase(dbPath);
  const { app, repos, services } = createApp({
    config,
    db,
    fetchFn: mockFetch,
    sleepFn: async () => {},
  });

  const igUserId = '17841400000000001';
  const account = repos.accounts.upsert({
    ig_user_id: igUserId,
    username: 'demo_creator',
    access_token: 'mock_long_lived_token',
    token_type: 'bearer',
    scopes:
      'instagram_business_basic,instagram_business_manage_comments,instagram_business_manage_messages,instagram_business_content_publish',
    obtained_at: Date.now(),
    expires_at: Date.now() + 60 * 86400 * 1000,
    last_refreshed_at: Date.now(),
  });

  const postRule = repos.rules.create({
    media_id: '18000000000000999',
    name: 'Post Resource Funnel',
    keyword: 'LINK, RESOURCE',
    match_mode: 'contains',
    public_reply_text: 'Hey! Just slid into your DMs! | Sent it right over!',
    consent_prompt_text: 'Hey there! Tap below to grab your pack 👇',
    consent_button_title: 'Grab Pack 👇',
    dm_link_url: 'https://example.com/post-link',
    dm_success_text: "Here's the link I promised you 👇",
    dm_button_title: 'Download Pack',
    telegram_url: 'https://t.me/demo_channel',
    require_follow: true,
  });

  const globalRule = repos.rules.create({
    media_id: null,
    name: 'Global Guide',
    keyword: 'GUIDE',
    match_mode: 'exact',
    public_reply_text: 'Sent you the guide!',
    dm_link_url: 'https://example.com/free-guide',
    dm_success_text: 'Here is the free guide:',
    dm_button_title: 'Open Guide',
    require_follow: false,
  });

  const pausedRule = repos.rules.create({
    media_id: null,
    name: 'Paused Promo',
    keyword: 'PAUSED',
    public_reply_text: 'Should not reply',
    dm_link_url: 'https://example.com/paused',
    dm_success_text: 'Should not send',
    require_follow: false,
    is_active: false,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 0. Sync media & attach Connected Workflows
    {
      const synced = await services.mediaSyncService.syncAccountMedia(account);
      assert.equal(synced.syncedCount, 1);
      assert.equal(synced.items.items.length, 1);
      assert.equal(synced.items.items[0].workflows.length, 1);
      assert.equal(synced.items.items[0].workflows[0].id, postRule.id);
      metaCalls.length = 0; // reset before webhook assertions
      console.log('✓ 0. Media sync cached post & bound Connected Workflow');
    }

    // 1. GET /webhook verification
    {
      const okRes = await fetch(
        `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=verify_token_xyz&hub.challenge=CHALLENGE_99`
      );
      assert.equal(okRes.status, 200);
      assert.equal(await okRes.text(), 'CHALLENGE_99');

      const badRes = await fetch(
        `${baseUrl}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1`
      );
      assert.equal(badRes.status, 403);
      console.log('✓ 1. GET /webhook handshake verified');
    }

    // 2. Reject invalid X-Hub-Signature-256
    {
      const payload = JSON.stringify({ object: 'instagram', entry: [] });
      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': 'sha256=deadbeef',
        },
        body: payload,
      });
      assert.equal(res.status, 401);
      console.log('✓ 2. Invalid X-Hub-Signature-256 rejected (401)');
    }

    // 3. Signed comment webhook -> multi-keyword match ("RESOURCE") -> reply #1 + Private Reply consent
    const commentPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: igUserId,
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: 'comments',
              value: {
                id: 'comment_001',
                text: 'Please send me the RESOURCE!',
                from: { id: 'igsid_user_42', username: 'commenter_alex' },
                media: { id: '18000000000000999' },
              },
            },
          ],
        },
      ],
    });

    {
      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(commentPayload, config.metaAppSecret),
        },
        body: commentPayload,
      });
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'EVENT_RECEIVED');
      await wait(80);

      assert.equal(metaCalls.length, 2);
      assert.equal(metaCalls[0].pathname, '/v26.0/comment_001/replies');
      assert.equal(metaCalls[0].body.message, 'Hey! Just slid into your DMs!');
      assert.equal(metaCalls[1].pathname, `/v26.0/${igUserId}/messages`);
      assert.deepEqual(metaCalls[1].body.recipient, { comment_id: 'comment_001' });
      assert.equal(
        metaCalls[1].body.message.quick_replies[0].payload,
        `GET_LINK:${postRule.id}`
      );
      assert.equal(
        metaCalls[1].body.message.quick_replies[0].title,
        'Grab Pack 👇'
      );
      console.log('✓ 3. Comment matched multi-keyword workflow & sent reply #1 + custom consent prompt');
    }

    // 3b. Second comment rotates reply deterministically to variation #2 ("Sent it over!")
    {
      const comment2Payload = JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: igUserId,
            changes: [
              {
                field: 'comments',
                value: {
                  id: 'comment_001b',
                  text: 'link please',
                  from: { id: 'igsid_user_43', username: 'other' },
                  media: { id: '18000000000000999' },
                },
              },
            ],
          },
        ],
      });
      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(comment2Payload, config.metaAppSecret),
        },
        body: comment2Payload,
      });
      assert.equal(res.status, 200);
      await wait(80);
      assert.equal(metaCalls.length, 4);
      assert.equal(metaCalls[2].body.message, 'Sent it right over!');
      console.log('✓ 3b. Deterministic public reply rotated to variation #2');
    }

    // 4. Duplicate comment_001 delivery must be ignored
    {
      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(commentPayload, config.metaAppSecret),
        },
        body: commentPayload,
      });
      assert.equal(res.status, 200);
      await wait(60);
      assert.equal(metaCalls.length, 4, 'Duplicate comment must not trigger Meta API');
      console.log('✓ 4. Duplicate comment_id ignored via SQLite idempotency');
    }

    // 5. Quick reply GET_LINK:<rule_id> with is_user_follow_business=false -> follow prompt
    const getLinkPayload = JSON.stringify({
      object: 'instagram',
      entry: [
        {
          id: igUserId,
          messaging: [
            {
              sender: { id: 'igsid_user_42' },
              recipient: { id: igUserId },
              timestamp: Date.now(),
              message: {
                mid: 'mid_in_001',
                text: 'Grab Pack 👇',
                quick_reply: { payload: `GET_LINK:${postRule.id}` },
              },
            },
          ],
        },
      ],
    });

    {
      mockIsFollowing = false;
      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(getLinkPayload, config.metaAppSecret),
        },
        body: getLinkPayload,
      });
      assert.equal(res.status, 200);
      await wait(80);

      assert.equal(metaCalls.length, 6);
      assert.equal(metaCalls[4].pathname, '/v26.0/igsid_user_42');
      const followAttachment = metaCalls[5].body.message.attachment.payload;
      assert.equal(followAttachment.buttons.length, 2);
      assert.equal(followAttachment.buttons[0].url, 'https://www.instagram.com/demo_creator/');
      assert.equal(followAttachment.buttons[1].url, 'https://t.me/demo_channel');
      assert.equal(followAttachment.buttons[1].title, 'Join Telegram ✈️');
      assert.equal(
        metaCalls[5].body.message.quick_replies[0].payload,
        `VERIFY_FOLLOW:${postRule.id}`
      );
      console.log('✓ 5. GET_LINK checked follow status (false) and sent Follow + Telegram CTA');
    }

    // 6. Duplicate mid_in_001 ignored
    {
      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(getLinkPayload, config.metaAppSecret),
        },
        body: getLinkPayload,
      });
      assert.equal(res.status, 200);
      await wait(60);
      assert.equal(metaCalls.length, 6);
      console.log('✓ 6. Duplicate message mid ignored via SQLite idempotency');
    }

    // 7. User follows and taps VERIFY_FOLLOW:<rule_id> -> CTA Button DM sent
    {
      mockIsFollowing = true;
      const verifyPayload = JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: igUserId,
            messaging: [
              {
                sender: { id: 'igsid_user_42' },
                recipient: { id: igUserId },
                timestamp: Date.now(),
                postback: {
                  mid: 'mid_pb_002',
                  title: "I'm Following ✅",
                  payload: `VERIFY_FOLLOW:${postRule.id}`,
                },
              },
            ],
          },
        ],
      });

      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(verifyPayload, config.metaAppSecret),
        },
        body: verifyPayload,
      });
      assert.equal(res.status, 200);
      await wait(80);

      assert.equal(metaCalls.length, 8);
      const ctaMsg = metaCalls[7].body.message;
      assert.equal(ctaMsg.attachment.type, 'template');
      assert.equal(ctaMsg.attachment.payload.template_type, 'button');
      assert.match(ctaMsg.attachment.payload.text, /Hey @commenter_alex! 🎉 Awesome, you're verified!/);
      assert.equal(ctaMsg.attachment.payload.buttons[0].type, 'web_url');
      assert.equal(ctaMsg.attachment.payload.buttons[0].title, 'Download Pack');
      assert.equal(
        ctaMsg.attachment.payload.buttons[0].url,
        'https://example.com/post-link'
      );

      // Verify funnel counters on postRule
      const updatedRule = repos.rules.getById(postRule.id);
      assert.equal(updatedRule.comments_matched, 2);
      assert.equal(updatedRule.consent_taps, 1);
      assert.equal(updatedRule.follow_checks_passed, 1);
      assert.equal(updatedRule.dms_sent, 1);
      console.log('✓ 7. VERIFY_FOLLOW sent Button CTA DM & updated funnel counters');
    }

    // 8. Global exact-match rule & paused rule check
    {
      const pausedComment = JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: igUserId,
            changes: [
              {
                field: 'comments',
                value: {
                  id: 'comment_paused',
                  text: 'PAUSED',
                  from: { id: 'igsid_user_99', username: 'other_user' },
                  media: { id: '18000000000000777' },
                },
              },
            ],
          },
        ],
      });
      await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(pausedComment, config.metaAppSecret),
        },
        body: pausedComment,
      });
      await wait(60);
      assert.equal(metaCalls.length, 8, `Paused rule ${pausedRule.id} must not trigger`);

      const globalCommentPayload = JSON.stringify({
        object: 'instagram',
        entry: [
          {
            id: igUserId,
            changes: [
              {
                field: 'comments',
                value: {
                  id: 'comment_002',
                  text: 'GUIDE',
                  from: { id: 'igsid_user_99', username: 'other_user' },
                  media: { id: '18000000000000777' },
                },
              },
            ],
          },
        ],
      });

      const res = await fetch(`${baseUrl}/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signPayload(
            globalCommentPayload,
            config.metaAppSecret
          ),
        },
        body: globalCommentPayload,
      });
      assert.equal(res.status, 200);
      await wait(80);

      assert.equal(metaCalls.length, 10);
      assert.equal(
        metaCalls[9].body.message.quick_replies[0].payload,
        `GET_LINK:${globalRule.id}`
      );
      console.log('✓ 8. Paused workflow skipped & global exact-match rule fired');
    }

    // 10. Comment & DM Poller Backstop (catches missed Dev-mode comments & DM quick-reply taps)
    {
      mockIsFollowing = true;
      const pollRes = await services.commentPollerService.pollActiveComments();
      assert.equal(pollRes.checkedMedia, 1);
      assert.equal(pollRes.triggered, 1);
      assert.equal(pollRes.dmTriggered, 2);
      assert.equal(metaCalls[11].pathname, '/v26.0/comment_polled_new/replies');

      // Second poll immediately after must trigger 0 comments and 0 DMs (already in processed_events)
      const pollRes2 = await services.commentPollerService.pollActiveComments();
      assert.equal(pollRes2.triggered, 0);
      assert.equal(pollRes2.dmTriggered, 0);
      console.log('✓ 10. Comment & DM Poller backstop caught missed comment + quick-reply taps cleanly');
    }

    // 9. Data Deletion callback
    {
      const signedReq = createSignedRequest(
        { user_id: igUserId, algorithm: 'HMAC-SHA256' },
        config.metaAppSecret
      );
      const res = await fetch(`${baseUrl}/data-deletion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ signed_request: signedReq }).toString(),
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.ok(body.confirmation_code);
      assert.match(body.url, /\/data-deletion\?code=/);
      assert.equal(repos.accounts.getByIgUserId(igUserId), null);
      console.log('✓ 9. POST /data-deletion verified signed_request & wiped account tokens');
    }

    const logs = repos.webhookLogs.list(20);
    assert.ok(logs.length >= 7);
    console.log(`\nAll Connected Workflow tests passed! (${logs.length} audit entries logged in SQLite)`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('Webhook test failed:', err);
  process.exit(1);
});
