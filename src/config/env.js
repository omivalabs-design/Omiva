import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Resolve a filesystem path relative to the current working directory.
 * @param {string} targetPath
 * @returns {string}
 */
function resolveFromCwd(targetPath) {
  return path.isAbsolute(targetPath)
    ? targetPath
    : path.resolve(process.cwd(), targetPath);
}

/**
 * Strip any trailing slash from a base URL.
 * @param {string} url
 * @returns {string}
 */
function stripTrailingSlash(url) {
  return (url || '').replace(/\/+$/, '');
}

/**
 * Parse a boolean environment variable.
 * @param {string | undefined} value
 * @param {boolean} defaultValue
 * @returns {boolean}
 */
function parseBool(value, defaultValue) {
  if (value === undefined || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

/**
 * Parse a positive integer environment variable.
 * @param {string | undefined} value
 * @param {number} defaultValue
 * @returns {number}
 */
function parseIntSafe(value, defaultValue) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

/**
 * Build runtime configuration from process.env (re-evaluated on call for testability).
 */
export function loadConfig() {
  const port = parseIntSafe(process.env.PORT, 3000);
  const publicBaseUrl = stripTrailingSlash(
    process.env.PUBLIC_BASE_URL || `http://localhost:${port}`
  );
  const authModeRaw = (process.env.AUTH_MODE || 'unified').toLowerCase();
  const authMode =
    authModeRaw === 'instagram_login' ? 'instagram_login' : 'unified';

  const metaAppId =
    process.env.META_APP_ID || process.env.INSTAGRAM_APP_ID || '';
  const instagramAppId =
    process.env.INSTAGRAM_APP_ID || process.env.META_APP_ID || '';
  const metaAppSecret =
    process.env.META_APP_SECRET || process.env.INSTAGRAM_APP_SECRET || '';
  const instagramAppSecret =
    process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || '';
  const metaConfigId = process.env.META_CONFIG_ID || '';

  return {
    port,
    nodeEnv: process.env.NODE_ENV || 'development',
    isProduction: process.env.NODE_ENV === 'production',
    publicBaseUrl,
    authMode,
    metaAppId,
    metaConfigId,
    instagramAppId,
    instagramAppSecret,
    metaAppSecret,
    instagramRedirectUri:
      process.env.INSTAGRAM_REDIRECT_URI ||
      `${publicBaseUrl}/auth/instagram/callback`,
    graphApiVersion: process.env.GRAPH_API_VERSION || 'v26.0',
    webhookVerifyToken: process.env.WEBHOOK_VERIFY_TOKEN || '',
    sessionSecret:
      process.env.SESSION_SECRET ||
      metaAppSecret ||
      'dev-insecure-session-secret-change-in-production',
    sqliteDbPath: resolveFromCwd(
      process.env.SQLITE_DB_PATH || './data/ig_automation.db'
    ),
    reelsQueueDir: resolveFromCwd(
      process.env.REELS_QUEUE_DIR || './reels_queue'
    ),
    publishTimeIst: process.env.PUBLISH_TIME_IST || '18:30',
    enableCron: parseBool(process.env.ENABLE_CRON, true),
    enableCommentPoller: parseBool(process.env.ENABLE_COMMENT_POLLER, true),
    commentPollIntervalSeconds: parseIntSafe(
      process.env.COMMENT_POLL_INTERVAL_SECONDS,
      20
    ),
    telegramChannelUrl: process.env.TELEGRAM_CHANNEL_URL || '',
    hostMode: (process.env.HOST_MODE || 'self').toLowerCase(),
    tempMediaTtlSeconds: parseIntSafe(process.env.TEMP_MEDIA_TTL_SECONDS, 900),
    r2: {
      accountId: process.env.R2_ACCOUNT_ID || '',
      accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
      bucketName: process.env.R2_BUCKET_NAME || '',
      publicBaseUrl: stripTrailingSlash(process.env.R2_PUBLIC_BASE_URL || ''),
      deleteAfterPublish: parseBool(process.env.R2_DELETE_AFTER_PUBLISH, true),
    },
    legal: {
      appName: process.env.APP_NAME || 'InstaFlow Automation Suite',
      supportEmail: process.env.SUPPORT_EMAIL || 'support@example.com',
      companyName: process.env.COMPANY_NAME || 'InstaFlow Automation Suite',
    },
  };
}

export const OAUTH_SCOPES = Object.freeze([
  'instagram_business_basic',
  'instagram_business_manage_comments',
  'instagram_business_manage_messages',
  'instagram_business_content_publish',
]);

export const UNIFIED_SCOPES = Object.freeze([
  'instagram_basic',
  'instagram_manage_comments',
  'instagram_manage_messages',
  'instagram_content_publish',
]);
