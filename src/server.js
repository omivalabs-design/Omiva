import { createApp } from './app.js';
import { startScheduler } from './jobs/scheduler.js';

const { app, config, db, services } = createApp();

let scheduler = null;
if (config.enableCron) {
  scheduler = startScheduler({
    config,
    oauthService: services.oauthService,
    reelPublisherService: services.reelPublisherService,
    commentPollerService: services.commentPollerService,
  });
}

const server = app.listen(config.port, () => {
  const graphHost =
    config.authMode === 'unified'
      ? 'graph.facebook.com'
      : 'graph.instagram.com';
  console.log(
    `[InstaFlow] Server listening on ${config.publicBaseUrl} (port ${config.port})`
  );
  console.log(
    `[InstaFlow] Auth Mode: ${config.authMode} | Graph API: ${graphHost}/${config.graphApiVersion} | Host Mode: ${config.hostMode}`
  );
  if (scheduler) {
    console.log(
      `[InstaFlow] Cron active: Token refresh (7d) & Daily Reel publish (${config.publishTimeIst} IST)`
    );
  }
});

function shutdown(signal) {
  console.log(`\n[InstaFlow] Received ${signal}, shutting down cleanly...`);
  if (scheduler) scheduler.stopAll();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
