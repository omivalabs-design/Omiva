import fs from 'node:fs';
import express from 'express';

/**
 * Signed expiring media route for HOST_MODE=self.
 * Supports HTTP Range requests for reliable Meta video ingestion.
 */
export function createMediaRoutes({ mediaHostService }) {
  const router = express.Router();

  router.get('/:signedToken', (req, res) => {
    const verification = mediaHostService.verifySignedToken(
      req.params.signedToken
    );
    if (!verification.valid) {
      return res.status(403).json({ error: verification.reason || 'Forbidden' });
    }

    const filePath = verification.filePath;
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = Number.parseInt(parts[0], 10);
      const end = parts[1] ? Number.parseInt(parts[1], 10) : fileSize - 1;

      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start < 0 ||
        end >= fileSize ||
        start > end
      ) {
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        return res.status(416).end();
      }

      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunkSize);
      return fs.createReadStream(filePath, { start, end }).pipe(res);
    }

    res.status(200);
    res.setHeader('Content-Length', fileSize);
    return fs.createReadStream(filePath).pipe(res);
  });

  return router;
}
