// Per-tweet stage orchestration: filter -> media -> publish -> persist state.
import { KeywordFilter } from "./filters/keyword.js";
import { MediaRuleFilter } from "./filters/media.js";
import { StructuralFilter } from "./filters/structural.js";
import { FilterChain, VerdictKind } from "./filters/chain.js";
import { logger } from "./logger.js";
import { mediaKind } from "./media/downloader.js";
import { purgeTweetDir } from "./media/cleanup.js";
import { TweetStatus } from "./state/store.js";

const TERMINAL = new Set([TweetStatus.PUBLISHED, TweetStatus.FILTERED]);

export class Pipeline {
  constructor(cfg, store, filters, downloader, publisher) {
    this.cfg = cfg;
    this.store = store;
    this.filters = filters;
    this.downloader = downloader;
    this.publisher = publisher;
  }

  async process(tweet, { force = false } = {}) {
    // Process one tweet; never throws (state is persisted either way).
    const tid = tweet.tweet_id;
    const row = this.store.get(tid);
    if (row && TERMINAL.has(row.status) && !force) {
      logger.info(`Tweet ${tid} is already terminal (${row.status}), skipping`);
      return { status: row.status, reason: "already terminal, skipped", skipped: true };
    }
    if (!row && !this.store.tryBegin(tid)) {
      return { status: TweetStatus.PENDING, reason: "concurrent insert, skipped", skipped: false };
    }

    try {
      return await this.runStages(tweet, force);
    } catch (e) {
      logger.error(`Failed to process tweet ${tid}: ${e.stack ?? e.message}`);
      this.store.mark(tid, TweetStatus.FAILED, {
        error: e.message,
        mediaKind: mediaKind(tweet),
        incAttempt: true,
      });
      return { status: TweetStatus.FAILED, reason: e.message, skipped: false };
    }
  }

  async runStages(tweet, force) {
    const tid = tweet.tweet_id;

    // 1) Filter chain (skipped with --force for a manual sync)
    const ctx = { tweet, extras: {} };
    let verdict;
    if (force) {
      logger.info(`FORCE mode: skipping the filter chain for ${tid}`);
      verdict = { kind: VerdictKind.PASS, rule: "force", reason: "" };
    } else {
      verdict = await this.filters.run(ctx);
    }
    if (verdict.kind === VerdictKind.DEFER) {
      // Temporary failure: stay pending without consuming an attempt
      return { status: TweetStatus.PENDING, reason: `deferred: ${verdict.reason}`, skipped: false };
    }
    if (verdict.kind === VerdictKind.DROP) {
      this.store.mark(tid, TweetStatus.FILTERED, {
        reason: `${verdict.rule}: ${verdict.reason}`,
        mediaKind: mediaKind(tweet),
      });
      return { status: TweetStatus.FILTERED, reason: verdict.reason, skipped: false };
    }

    // 2) Media download (failure = retry next round; 0 photos = text-only message)
    let mediaFiles = [];
    if (mediaKind(tweet) !== "none") {
      mediaFiles = await this.downloader.downloadTweetMedia(tweet, {
        truncateImages: ctx.extras.truncateImages ?? null,
      });
      if (!mediaFiles.length && mediaKind(tweet) === "photo") {
        logger.warn(`${tid} all images failed to download, falling back to text only`);
      }
    }

    // 3) Publish
    const result = await this.publisher.publish({ tweet, media_files: mediaFiles });
    if (!result.ok) throw new Error(result.error || "publish failed");

    this.store.mark(tid, TweetStatus.PUBLISHED, {
      reason: result.kind,
      mediaKind: mediaKind(tweet),
      resultJson: JSON.stringify({
        message_id: result.message_id,
        channel_id: result.channel_id,
      }),
    });
    purgeTweetDir(this.cfg.tmpDir, tid);
    return { status: TweetStatus.PUBLISHED, reason: result.kind, skipped: false };
  }
}

export function buildFilterChain(cfg) {
  return new FilterChain([
    new StructuralFilter(cfg.filter),
    new KeywordFilter(cfg.filter),
    new MediaRuleFilter(cfg.filter),
  ]);
}
