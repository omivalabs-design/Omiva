import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { loadConfig } from './config/env.js';
import { initDatabase } from './db/index.js';
import { createRepositories } from './db/repositories.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { createApiRoutes } from './routes/apiRoutes.js';
import { createAuthRoutes } from './routes/authRoutes.js';
import { createComplianceRoutes } from './routes/complianceRoutes.js';
import { createMediaRoutes } from './routes/mediaRoutes.js';
import { createPageRoutes } from './routes/pageRoutes.js';
import { createWebhookRoutes } from './routes/webhookRoutes.js';
import { createCommentPollerService } from './services/commentPollerService.js';
import { createMediaHostService } from './services/mediaHostService.js';
import { createMediaSyncService } from './services/mediaSyncService.js';
import { createMetaClient } from './services/metaClient.js';
import { createOAuthService } from './services/oauthService.js';
import { createReelPublisherService } from './services/reelPublisherService.js';
import { createWebhookService } from './services/webhookService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');

/**
 * Create and configure the Express application without binding a port.
 */
export function createApp(overrides = {}) {
  const config = overrides.config || loadConfig();
  const db = overrides.db || initDatabase(config.sqliteDbPath);
  const repos = createRepositories(db);

  const metaClient = createMetaClient({
    config,
    fetchFn: overrides.fetchFn,
    sleepFn: overrides.sleepFn,
  });

  const mediaSyncService = createMediaSyncService({ repos, metaClient });
  const oauthService = createOAuthService({
    config,
    repos,
    metaClient,
    mediaSyncService,
  });
  const webhookService = createWebhookService({ config, repos, metaClient });
  const commentPollerService = createCommentPollerService({
    repos,
    metaClient,
    webhookService,
  });
  const mediaHostService = createMediaHostService({ config });
  const reelPublisherService = createReelPublisherService({
    config,
    repos,
    metaClient,
    mediaHostService,
    sleepFn: overrides.sleepFn,
    pollIntervalMs: overrides.pollIntervalMs,
    maxPollAttempts: overrides.maxPollAttempts,
  });

  const requireAuth = createAuthMiddleware({ config, repos });

  const app = express();
  app.set('trust proxy', 1);

  if (config.nodeEnv !== 'test') {
    app.use((req, res, next) => {
      const start = Date.now();
      res.on('finish', () => {
        console.log(
          `[HTTP] ${req.method} ${req.path} -> ${res.statusCode} (${Date.now() - start}ms)`
        );
      });
      next();
    });
  }

  const captureRawBody = (req, _res, buf) => {
    if (buf?.length) {
      req.rawBody = Buffer.from(buf);
    }
  };

  app.use(express.json({ verify: captureRawBody, limit: '2mb' }));
  app.use(
    express.urlencoded({ extended: true, verify: captureRawBody, limit: '2mb' })
  );

  app.use('/public', express.static(publicDir));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      authMode: config.authMode,
      graphHost:
        config.authMode === 'unified'
          ? 'graph.facebook.com'
          : 'graph.instagram.com',
      graphApiVersion: config.graphApiVersion,
      hostMode: config.hostMode,
    });
  });

  app.use('/auth', createAuthRoutes({ config, oauthService }));
  app.use('/webhook', createWebhookRoutes({ config, webhookService }));
  app.use('/temp-media', createMediaRoutes({ mediaHostService }));
  app.use(
    '/api',
    createApiRoutes({
      config,
      repos,
      oauthService,
      mediaSyncService,
      commentPollerService,
      reelPublisherService,
      requireAuth,
    })
  );
  app.use('/', createComplianceRoutes({ config, repos }));
  app.use('/', createPageRoutes({ config, repos, requireAuth }));

  app.use((err, _req, res, _next) => {
    console.error('[Express error]', err);
    res.status(500).json({ error: err.message || 'Internal Server Error' });
  });

  return {
    app,
    config,
    db,
    repos,
    services: {
      metaClient,
      mediaSyncService,
      oauthService,
      webhookService,
      commentPollerService,
      mediaHostService,
      reelPublisherService,
    },
  };
}
