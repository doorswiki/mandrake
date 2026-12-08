// Temporary media directory cleanup.
import fs from "node:fs";
import path from "node:path";

import { logger } from "../logger.js";

export function purgeTweetDir(tmpRoot, tweetId) {
  fs.rmSync(path.join(tmpRoot, tweetId), { recursive: true, force: true });
}

export function purgeOrphans(tmpRoot, keepIds = new Set()) {
  if (!fs.existsSync(tmpRoot)) return;
  for (const child of fs.readdirSync(tmpRoot, { withFileTypes: true })) {
    if (child.isDirectory() && !keepIds.has(child.name)) {
      fs.rmSync(path.join(tmpRoot, child.name), { recursive: true, force: true });
      logger.debug(`cleaned temp directory ${child.name}`);
    }
  }
}
