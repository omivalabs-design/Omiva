import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

/**
 * Pluggable media hosting service for Meta Reels ingestion.
 * Supports HOST_MODE=self (signed temporary /temp-media route)
 * and HOST_MODE=r2 (Cloudflare R2 S3-compatible upload).
 * @param {object} deps
 * @param {object} deps.config
 */
export function createMediaHostService({ config }) {
  /**
   * Sign an expiring token for a local video file inside REELS_QUEUE_DIR.
   * @param {string} filePath
   * @returns {string}
   */
  function createSignedToken(filePath) {
    const resolved = path.resolve(filePath);
    const exp = Date.now() + config.tempMediaTtlSeconds * 1000;
    const payloadB64 = Buffer.from(
      JSON.stringify({ filePath: resolved, exp }),
      'utf8'
    ).toString('base64url');
    const sigB64 = crypto
      .createHmac('sha256', config.sessionSecret)
      .update(payloadB64)
      .digest('base64url');
    return `${payloadB64}.${sigB64}`;
  }

  /**
   * Verify and decode a /temp-media/:signedToken parameter.
   * Ensures signature validity, non-expiry, and path containment inside REELS_QUEUE_DIR.
   * @param {string} token
   * @returns {{ valid: boolean, filePath?: string, reason?: string }}
   */
  function verifySignedToken(token) {
    if (!token || typeof token !== 'string' || !token.includes('.')) {
      return { valid: false, reason: 'Malformed token' };
    }

    const [payloadB64, sigB64] = token.split('.');
    if (!payloadB64 || !sigB64) {
      return { valid: false, reason: 'Malformed token parts' };
    }

    const expectedSig = crypto
      .createHmac('sha256', config.sessionSecret)
      .update(payloadB64)
      .digest();
    let providedSig;
    try {
      providedSig = Buffer.from(sigB64, 'base64url');
    } catch {
      return { valid: false, reason: 'Invalid signature encoding' };
    }

    if (
      providedSig.length === 0 ||
      providedSig.length !== expectedSig.length ||
      !crypto.timingSafeEqual(providedSig, expectedSig)
    ) {
      return { valid: false, reason: 'Invalid token signature' };
    }

    let decoded;
    try {
      decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    } catch {
      return { valid: false, reason: 'Invalid token payload' };
    }

    if (!decoded?.exp || Date.now() > Number(decoded.exp)) {
      return { valid: false, reason: 'Media token expired' };
    }

    const queueRoot = path.resolve(config.reelsQueueDir);
    const targetPath = path.resolve(String(decoded.filePath || ''));
    const relative = path.relative(queueRoot, targetPath);
    if (
      !relative ||
      relative.startsWith('..') ||
      path.isAbsolute(relative)
    ) {
      return { valid: false, reason: 'Path outside reels queue directory' };
    }

    if (!fs.existsSync(targetPath)) {
      return { valid: false, reason: 'Video file not found' };
    }

    return { valid: true, filePath: targetPath };
  }

  /**
   * Build a Cloudflare R2 S3Client when HOST_MODE=r2.
   */
  function createR2Client() {
    const { accountId, accessKeyId, secretAccessKey, bucketName, publicBaseUrl } =
      config.r2;
    if (!accountId || !accessKeyId || !secretAccessKey || !bucketName || !publicBaseUrl) {
      throw new Error(
        'HOST_MODE=r2 requires R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, and R2_PUBLIC_BASE_URL'
      );
    }

    return new S3Client({
      region: 'auto',
      endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
  }

  /**
   * Prepare a publicly accessible HTTPS video_url for Meta's Reels API.
   * @param {string} videoFilePath
   * @param {string} folderName
   * @returns {Promise<{ videoUrl: string, mode: string, cleanup: () => Promise<void> }>}
   */
  async function prepareVideoUrl(videoFilePath, folderName) {
    if (config.hostMode === 'r2') {
      const s3 = createR2Client();
      const key = `reels/${folderName}/${crypto.randomUUID()}.mp4`;
      const stat = fs.statSync(videoFilePath);

      await s3.send(
        new PutObjectCommand({
          Bucket: config.r2.bucketName,
          Key: key,
          Body: fs.createReadStream(videoFilePath),
          ContentType: 'video/mp4',
          ContentLength: stat.size,
        })
      );

      const videoUrl = `${config.r2.publicBaseUrl}/${key}`;
      return {
        videoUrl,
        mode: 'r2',
        async cleanup() {
          if (config.r2.deleteAfterPublish) {
            try {
              await s3.send(
                new DeleteObjectCommand({
                  Bucket: config.r2.bucketName,
                  Key: key,
                })
              );
            } catch (err) {
              console.warn(`[R2 cleanup] Failed to delete ${key}:`, err.message);
            }
          }
        },
      };
    }

    // Default: HOST_MODE=self
    const token = createSignedToken(videoFilePath);
    const videoUrl = `${config.publicBaseUrl}/temp-media/${token}`;
    return {
      videoUrl,
      mode: 'self',
      async cleanup() {
        // Signed token expires automatically after TEMP_MEDIA_TTL_SECONDS
      },
    };
  }

  return {
    createSignedToken,
    verifySignedToken,
    prepareVideoUrl,
  };
}
