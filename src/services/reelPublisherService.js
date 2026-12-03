import fs from 'node:fs';
import path from 'node:path';

const QUEUED_FOLDER_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const POSTED_FOLDER_REGEX = /^\d{4}-\d{2}-\d{2}_POSTED/;

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Return today's date string (YYYY-MM-DD) in Asia/Kolkata (IST).
 * @param {Date} [date]
 * @returns {string}
 */
export function getTodayIstDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/**
 * Automated Dated-Folder Reel Publisher (Zero AI).
 * @param {object} deps
 * @param {object} deps.config
 * @param {object} deps.repos
 * @param {object} deps.metaClient
 * @param {object} deps.mediaHostService
 * @param {(ms: number) => Promise<void>} [deps.sleepFn]
 * @param {number} [deps.pollIntervalMs]
 * @param {number} [deps.maxPollAttempts]
 */
export function createReelPublisherService({
  config,
  repos,
  metaClient,
  mediaHostService,
  sleepFn = defaultSleep,
  pollIntervalMs = 20_000,
  maxPollAttempts = 15,
}) {
  /**
   * Ensure the queue root directory exists.
   */
  function ensureQueueDir() {
    if (!fs.existsSync(config.reelsQueueDir)) {
      fs.mkdirSync(config.reelsQueueDir, { recursive: true });
    }
  }

  /**
   * Inspect all dated and posted folders inside REELS_QUEUE_DIR.
   */
  function listQueueFolders() {
    ensureQueueDir();
    const entries = fs.readdirSync(config.reelsQueueDir, {
      withFileTypes: true,
    });

    const queued = [];
    const posted = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const folderPath = path.join(config.reelsQueueDir, entry.name);
      const hasVideo = fs.existsSync(path.join(folderPath, 'video.mp4'));
      const captionPath = path.join(folderPath, 'caption.txt');
      const hasCaption = fs.existsSync(captionPath);
      const dmConfigPath = path.join(folderPath, 'dm_config.json');
      const hasDmConfig = fs.existsSync(dmConfigPath);
      const receiptPath = path.join(folderPath, 'publish_receipt.json');

      let captionPreview = '';
      if (hasCaption) {
        captionPreview = fs
          .readFileSync(captionPath, 'utf8')
          .trim()
          .slice(0, 140);
      }

      let dmConfig = null;
      if (hasDmConfig) {
        try {
          dmConfig = JSON.parse(fs.readFileSync(dmConfigPath, 'utf8'));
        } catch {
          dmConfig = { invalidJson: true };
        }
      }

      let receipt = null;
      if (fs.existsSync(receiptPath)) {
        try {
          receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
        } catch {
          receipt = null;
        }
      }

      const item = {
        folder: entry.name,
        hasVideo,
        hasCaption,
        hasDmConfig,
        ready: hasVideo && hasCaption,
        captionPreview,
        dmConfig,
        receipt,
      };

      if (QUEUED_FOLDER_REGEX.test(entry.name)) {
        queued.push(item);
      } else if (POSTED_FOLDER_REGEX.test(entry.name)) {
        posted.push(item);
      }
    }

    queued.sort((a, b) => a.folder.localeCompare(b.folder));
    posted.sort((a, b) => b.folder.localeCompare(a.folder));

    return {
      todayIst: getTodayIstDate(),
      queueDir: config.reelsQueueDir,
      hostMode: config.hostMode,
      queued,
      posted,
    };
  }

  /**
   * Publish a specific YYYY-MM-DD folder from REELS_QUEUE_DIR.
   * @param {string} folderName
   */
  async function publishFolder(folderName) {
    ensureQueueDir();

    if (!QUEUED_FOLDER_REGEX.test(folderName)) {
      throw new Error(
        `Invalid folder name "${folderName}". Expected YYYY-MM-DD.`
      );
    }

    const folderPath = path.join(config.reelsQueueDir, folderName);
    if (!fs.existsSync(folderPath)) {
      return {
        status: 'not_found',
        folder: folderName,
        message: `No queued folder found for ${folderName}`,
      };
    }

    const videoPath = path.join(folderPath, 'video.mp4');
    const captionPath = path.join(folderPath, 'caption.txt');
    const dmConfigPath = path.join(folderPath, 'dm_config.json');

    if (!fs.existsSync(videoPath)) {
      throw new Error(`Missing required video.mp4 in ${folderName}`);
    }
    if (!fs.existsSync(captionPath)) {
      throw new Error(`Missing required caption.txt in ${folderName}`);
    }

    const account = repos.accounts.getPrimary();
    if (!account) {
      throw new Error(
        'No connected Instagram account found. Connect an account via OAuth first.'
      );
    }

    const caption = fs.readFileSync(captionPath, 'utf8').trim();
    let dmConfig = null;
    if (fs.existsSync(dmConfigPath)) {
      dmConfig = JSON.parse(fs.readFileSync(dmConfigPath, 'utf8'));
    }

    const logId = repos.publishLogs.createPending(
      folderName,
      account.ig_user_id
    );
    let containerId = null;
    let staged = null;

    try {
      staged = await mediaHostService.prepareVideoUrl(videoPath, folderName);

      // Step 1: Create REELS container
      const containerRes = await metaClient.createReelContainer({
        igUserId: account.ig_user_id,
        videoUrl: staged.videoUrl,
        caption,
        shareToFeed: true,
        accessToken: account.access_token,
      });

      containerId = containerRes?.id ? String(containerRes.id) : null;
      if (!containerId) {
        throw new Error('Meta API did not return a container id');
      }

      // Step 2: Poll container status every 20s (max 15 attempts)
      let finished = false;
      let lastStatusCode = 'UNKNOWN';
      for (let attempt = 1; attempt <= maxPollAttempts; attempt++) {
        await sleepFn(pollIntervalMs);
        const statusRes = await metaClient.getMediaContainerStatus(
          containerId,
          account.access_token
        );
        lastStatusCode = String(statusRes?.status_code || 'UNKNOWN').toUpperCase();

        if (lastStatusCode === 'FINISHED') {
          finished = true;
          break;
        }
        if (lastStatusCode === 'ERROR' || lastStatusCode === 'EXPIRED') {
          throw new Error(
            `Reel container ${containerId} failed with status_code=${lastStatusCode} (${statusRes?.status || 'no details'})`
          );
        }
      }

      if (!finished) {
        throw new Error(
          `Reel container ${containerId} did not finish after ${maxPollAttempts} attempts (last status=${lastStatusCode})`
        );
      }

      // Step 3: Publish container
      const publishRes = await metaClient.publishMediaContainer({
        igUserId: account.ig_user_id,
        creationId: containerId,
        accessToken: account.access_token,
      });
      const mediaId = publishRes?.id ? String(publishRes.id) : null;
      if (!mediaId) {
        throw new Error('Meta media_publish did not return a media id');
      }

      // Post-publish 1: Cache newly published Reel in media_items so it shows in Connected Workflows gallery
      try {
        const fetched = await metaClient.getSingleMedia({
          mediaId,
          accessToken: account.access_token,
        });
        repos.media.upsertOne({
          ...fetched,
          id: mediaId,
          ig_user_id: account.ig_user_id,
        });
      } catch {
        repos.media.upsertOne({
          id: mediaId,
          ig_user_id: account.ig_user_id,
          media_type: 'VIDEO',
          media_product_type: 'REELS',
          caption,
          timestamp: new Date().toISOString(),
        });
      }

      // Post-publish 2: Insert Connected Workflow tied to the new media_id if dm_config.json exists
      let createdRule = null;
      if (dmConfig && dmConfig.keyword && dmConfig.dm_link_url) {
        createdRule = repos.rules.create({
          media_id: mediaId,
          name: dmConfig.name || `Reel ${folderName}: ${dmConfig.keyword}`,
          keyword: dmConfig.keyword,
          match_mode: dmConfig.match_mode || 'contains',
          public_reply_text:
            dmConfig.public_reply_text || 'Check your DMs! Sent you the link.',
          consent_prompt_text: dmConfig.consent_prompt_text,
          consent_button_title: dmConfig.consent_button_title,
          dm_link_url: dmConfig.dm_link_url,
          dm_success_text:
            dmConfig.dm_success_text || 'Thanks for following! Here is your link:',
          dm_button_title: dmConfig.dm_button_title || 'Open Link',
          require_follow: dmConfig.require_follow !== false,
          is_active: true,
        });
      }

      // Post-publish 2: Rename folder to YYYY-MM-DD_POSTED and write publish_receipt.json
      const postedFolderName = `${folderName}_POSTED`;
      let postedFolderPath = path.join(config.reelsQueueDir, postedFolderName);
      if (fs.existsSync(postedFolderPath)) {
        postedFolderPath = path.join(
          config.reelsQueueDir,
          `${postedFolderName}_${Date.now()}`
        );
      }
      fs.renameSync(folderPath, postedFolderPath);

      const receipt = {
        folder: folderName,
        posted_folder: path.basename(postedFolderPath),
        ig_user_id: account.ig_user_id,
        username: account.username,
        container_id: containerId,
        media_id: mediaId,
        dm_rule_id: createdRule?.id || null,
        host_mode: staged.mode,
        published_at: new Date().toISOString(),
        caption_preview: caption.slice(0, 140),
      };
      fs.writeFileSync(
        path.join(postedFolderPath, 'publish_receipt.json'),
        JSON.stringify(receipt, null, 2),
        'utf8'
      );

      repos.publishLogs.finish(logId, {
        container_id: containerId,
        media_id: mediaId,
        dm_rule_id: createdRule?.id || null,
        status: 'published',
      });

      return {
        status: 'published',
        ...receipt,
      };
    } catch (err) {
      repos.publishLogs.finish(logId, {
        container_id: containerId,
        media_id: null,
        dm_rule_id: null,
        status: 'failed',
        error_message: err.message,
      });
      throw err;
    } finally {
      if (staged) {
        await staged.cleanup();
      }
    }
  }

  /**
   * Publish today's IST folder (YYYY-MM-DD), if present.
   */
  async function publishTodaysReel() {
    const today = getTodayIstDate();
    return publishFolder(today);
  }

  return {
    listQueueFolders,
    publishFolder,
    publishTodaysReel,
  };
}
