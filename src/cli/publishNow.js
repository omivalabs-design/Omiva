import { loadConfig } from '../config/env.js';
import { initDatabase } from '../db/index.js';
import { createRepositories } from '../db/repositories.js';
import { createMediaHostService } from '../services/mediaHostService.js';
import { createMetaClient } from '../services/metaClient.js';
import {
  createReelPublisherService,
  getTodayIstDate,
} from '../services/reelPublisherService.js';

async function main() {
  const targetFolder = process.argv[2] || getTodayIstDate();
  const config = loadConfig();
  const db = initDatabase(config.sqliteDbPath);

  try {
    const repos = createRepositories(db);
    const metaClient = createMetaClient({ config });
    const mediaHostService = createMediaHostService({ config });
    const reelPublisherService = createReelPublisherService({
      config,
      repos,
      metaClient,
      mediaHostService,
    });

    console.log(
      `[publish-now] Checking folder "${targetFolder}" in ${config.reelsQueueDir} (HOST_MODE=${config.hostMode})...`
    );
    const result = await reelPublisherService.publishFolder(targetFolder);
    console.log(JSON.stringify(result, null, 2));

    if (result.status === 'not_found') {
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error('[publish-now error]', err.message);
  process.exit(1);
});
