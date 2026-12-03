import cron from 'node-cron';

/**
 * Parse HH:MM string into { hour, minute } with fallback to 18:30.
 * @param {string} timeStr
 */
function parseIstTime(timeStr) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(timeStr || '').trim());
  if (!match) {
    return { hour: 18, minute: 30 };
  }
  return {
    hour: Number.parseInt(match[1], 10),
    minute: Number.parseInt(match[2], 10),
  };
}

/**
 * Start background schedules:
 * 1) Every 7 days: refresh Instagram tokens older than 40 days.
 * 2) Daily at PUBLISH_TIME_IST (Asia/Kolkata): publish today's dated Reel folder.
 * 3) Every COMMENT_POLL_INTERVAL_SECONDS: poll recent comments as a webhook backstop.
 */
export function startScheduler({
  config,
  oauthService,
  reelPublisherService,
  commentPollerService,
}) {
  const tasks = [];
  const intervals = [];

  // 1) Token refresher every 7 days at 03:00 UTC
  const tokenTask = cron.schedule(
    '0 3 */7 * *',
    async () => {
      try {
        const results = await oauthService.refreshStaleTokens();
        if (results.length > 0) {
          console.log('[Cron:TokenRefresher]', JSON.stringify(results));
        }
      } catch (err) {
        console.error('[Cron:TokenRefresher error]', err);
      }
    },
    { timezone: 'UTC' }
  );
  tasks.push(tokenTask);

  // 2) Daily Reel publisher at PUBLISH_TIME_IST
  const { hour, minute } = parseIstTime(config.publishTimeIst);
  const reelCronExpr = `${minute} ${hour} * * *`;
  const reelTask = cron.schedule(
    reelCronExpr,
    async () => {
      try {
        const result = await reelPublisherService.publishTodaysReel();
        console.log('[Cron:ReelPublisher]', JSON.stringify(result));
      } catch (err) {
        console.error('[Cron:ReelPublisher error]', err);
      }
    },
    { timezone: 'Asia/Kolkata' }
  );
  tasks.push(reelTask);

  // 3) Comment polling backstop (catches comments if Meta suppresses webhooks in Dev Mode)
  if (config.enableCommentPoller && commentPollerService) {
    const intervalMs = Math.max(config.commentPollIntervalSeconds || 20, 10) * 1000;
    const pollerHandle = setInterval(() => {
      commentPollerService
        .pollActiveComments()
        .then((res) => {
          if (res?.triggered > 0) {
            console.log('[CommentPoller] Triggered:', JSON.stringify(res));
          }
        })
        .catch((err) => {
          console.error('[CommentPoller error]', err.message);
        });
    }, intervalMs);
    pollerHandle.unref?.();
    intervals.push(pollerHandle);
  }

  return {
    reelCronExpr,
    stopAll() {
      for (const task of tasks) {
        task.stop();
      }
      for (const handle of intervals) {
        clearInterval(handle);
      }
    },
  };
}
