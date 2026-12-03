import crypto from 'node:crypto';
import { OAUTH_SCOPES, UNIFIED_SCOPES } from '../config/env.js';

const FORTY_DAYS_MS = 40 * 24 * 60 * 60 * 1000;
const SIXTY_DAYS_SECONDS = 60 * 24 * 60 * 60;

/**
 * Service handling Meta OAuth 2.0 flow and token lifecycle for both:
 * - AUTH_MODE=unified (Facebook Login for Business / Instagram API Unified Login)
 * - AUTH_MODE=instagram_login (Legacy Instagram Login)
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.repos
 * @param {object} deps.metaClient
 */
export function createOAuthService({ config, repos, metaClient, mediaSyncService = null }) {
  /**
   * Generate a random CSRF state value.
   */
  function generateState() {
    return crypto.randomBytes(24).toString('hex');
  }

  /**
   * Build the Meta OAuth authorization URL for the configured AUTH_MODE.
   * @param {string} state
   * @returns {string}
   */
  function buildAuthorizeUrl(state) {
    if (config.authMode === 'unified') {
      const url = new URL('https://www.facebook.com/dialog/oauth');
      url.searchParams.set('client_id', config.metaAppId);
      url.searchParams.set('config_id', config.metaConfigId);
      url.searchParams.set('override_default_response_type', 'true');
      url.searchParams.set('redirect_uri', config.instagramRedirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('state', state);
      url.searchParams.set('prompt', 'login');
      return url.toString();
    }

    const url = new URL('https://api.instagram.com/oauth/authorize');
    url.searchParams.set('enable_fb_login', '0');
    url.searchParams.set('force_authentication', '1');
    url.searchParams.set('client_id', config.instagramAppId);
    url.searchParams.set('redirect_uri', config.instagramRedirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', OAUTH_SCOPES.join(','));
    url.searchParams.set('state', state);
    return url.toString();
  }

  /**
   * Complete OAuth callback for either Unified Login or Instagram Login.
   * @param {string} code
   */
  async function completeOAuthCallback(code) {
    if (config.authMode === 'unified') {
      const tokenData = await metaClient.exchangeUnifiedCodeForToken(code);
      if (!tokenData?.access_token) {
        throw new Error('Failed to obtain Unified Login access token');
      }

      const assigned = await metaClient.getAssignedInstagramAccounts(
        tokenData.access_token
      );
      const igAccount = assigned?.data?.[0];
      if (!igAccount?.id) {
        throw new Error(
          'No Instagram Professional account was assigned during login. Please select your Instagram account in the Meta consent screen.'
        );
      }

      const now = Date.now();
      const expiresInSec = Number(tokenData.expires_in) || 0;
      const expiresAt = expiresInSec > 0 ? now + expiresInSec * 1000 : 0;

      const savedAccount = repos.accounts.upsert({
        ig_user_id: String(igAccount.id),
        username: String(igAccount.username || 'instagram_user'),
        access_token: tokenData.access_token,
        token_type: tokenData.token_type || 'bearer',
        scopes: UNIFIED_SCOPES.join(','),
        obtained_at: now,
        expires_at: expiresAt,
        last_refreshed_at: now,
      });

      metaClient
        .subscribeAppToWebhooks({
          igUserId: savedAccount.ig_user_id,
          accessToken: savedAccount.access_token,
        })
        .catch((err) => {
          console.warn('[OAuth webhook subscribe warning]', err.message);
        });

      if (mediaSyncService) {
        mediaSyncService.syncAccountMedia(savedAccount).catch((err) => {
          console.warn('[OAuth media pre-sync warning]', err.message);
        });
      }

      return savedAccount;
    }

    const shortTokenData = await metaClient.exchangeCodeForShortToken(code);
    if (!shortTokenData?.access_token) {
      throw new Error('Failed to obtain short-lived Instagram access token');
    }

    const longTokenData = await metaClient.exchangeForLongLivedToken(
      shortTokenData.access_token
    );
    if (!longTokenData?.access_token) {
      throw new Error('Failed to exchange for long-lived Instagram token');
    }

    const profile = await metaClient.getMyProfile(longTokenData.access_token);
    const igUserId = String(
      profile?.user_id || profile?.id || shortTokenData.user_id || ''
    );
    const username = String(profile?.username || 'instagram_user');

    if (!igUserId) {
      throw new Error('Instagram profile response did not include user_id');
    }

    const now = Date.now();
    const expiresInSec = Number(longTokenData.expires_in) || SIXTY_DAYS_SECONDS;
    const expiresAt = now + expiresInSec * 1000;

    const savedAccount = repos.accounts.upsert({
      ig_user_id: igUserId,
      username,
      access_token: longTokenData.access_token,
      token_type: longTokenData.token_type || 'bearer',
      scopes: OAUTH_SCOPES.join(','),
      obtained_at: now,
      expires_at: expiresAt,
      last_refreshed_at: now,
    });

    if (mediaSyncService) {
      mediaSyncService.syncAccountMedia(savedAccount).catch((err) => {
        console.warn('[OAuth media pre-sync warning]', err.message);
      });
    }

    return savedAccount;
  }

  /**
   * Refresh long-lived token for a specific ig_user_id (when applicable).
   * @param {string} igUserId
   */
  async function refreshAccountToken(igUserId) {
    const account = repos.accounts.getByIgUserId(igUserId);
    if (!account) {
      throw new Error(`Account ${igUserId} not found`);
    }

    if (config.authMode === 'unified' && Number(account.expires_at) === 0) {
      return account;
    }

    const refreshed = await metaClient.refreshLongLivedToken(
      account.access_token
    );
    if (!refreshed?.access_token) {
      throw new Error('Refresh response did not contain access_token');
    }

    const now = Date.now();
    const expiresInSec = Number(refreshed.expires_in) || SIXTY_DAYS_SECONDS;
    const expiresAt = now + expiresInSec * 1000;

    repos.accounts.updateToken({
      ig_user_id: account.ig_user_id,
      access_token: refreshed.access_token,
      expires_at: expiresAt,
      last_refreshed_at: now,
    });

    return repos.accounts.getByIgUserId(account.ig_user_id);
  }

  /**
   * Refresh any expiring account token older than 40 days.
   */
  async function refreshStaleTokens() {
    if (config.authMode === 'unified') {
      return [];
    }

    const cutoffMs = Date.now() - FORTY_DAYS_MS;
    const staleAccounts = repos.accounts
      .listNeedingRefresh(cutoffMs)
      .filter((acc) => Number(acc.expires_at) > 0);
    const results = [];

    for (const acc of staleAccounts) {
      try {
        const updated = await refreshAccountToken(acc.ig_user_id);
        results.push({
          ig_user_id: acc.ig_user_id,
          username: acc.username,
          status: 'refreshed',
          expires_at: updated.expires_at,
        });
      } catch (err) {
        results.push({
          ig_user_id: acc.ig_user_id,
          username: acc.username,
          status: 'error',
          error: err.message,
        });
      }
    }

    return results;
  }

  return {
    generateState,
    buildAuthorizeUrl,
    completeOAuthCallback,
    refreshAccountToken,
    refreshStaleTokens,
  };
}
