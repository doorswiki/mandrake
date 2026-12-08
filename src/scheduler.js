// Poll scheduling: runOnce for a single round / runForever for continuous polling.
import { ensureRuntimeDirs, resolveTargetHandles } from "./config.js";
import { FetchError, FetcherChain } from "./fetchers/base.js";
import { FxTwitterFetcher } from "./fetchers/fxtwitter.js";
import { NitterFetcher } from "./fetchers/nitter.js";
import { XSsrFetcher } from "./fetchers/x-ssr.js";
import { logger } from "./logger.js";
import { purgeOrphans } from "./media/cleanup.js";
import { MediaDownloader } from "./media/downloader.js";
import { Pipeline, buildFilterChain } from "./pipeline.js";
import { DryRunPublisher } from "./publishers/dry-run.js";
import { StateStore, TweetStatus } from "./state/store.js";
import { makeStopSignal } from "./utils/signals.js";

export const WATERMARK_KEY = "watermark_id";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Per-account watermark key; `watermark_id` (no suffix) is the legacy
// single-account key, kept as a read fallback when only one account is set.
export function watermarkKeyFor(handle) {
  const name = String(handle ?? "")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase();
  return `${WATERMARK_KEY}:${name}`;
}

function readWatermark(store, handle, accountCount) {
  const value = store.getMeta(watermarkKeyFor(handle));
  if (value !== null && value !== undefined && value !== "") return value;
  if (accountCount === 1) {
    const legacy = store.getMeta(WATERMARK_KEY);
    if (legacy !== null && legacy !== undefined && legacy !== "") return legacy;
  }
  return null;
}

export function buildFetcherChain(cfg) {
  const fetchers = [];
  for (const name of cfg.twitter.backend_order) {
    if (name === "x_ssr") {
      fetchers.push(new XSsrFetcher({ proxy: cfg.twitter.proxy }));
    } else if (name === "nitter") {
      fetchers.push(
        new NitterFetcher({
          baseUrl: cfg.twitter.nitter_base_url,
          proxy: cfg.twitter.proxy,
        }),
      );
    } else if (name === "fxtwitter") {
      fetchers.push(new FxTwitterFetcher({ proxy: cfg.twitter.proxy }));
    } else {
      logger.warn(`Unknown fetcher backend: ${name}, ignoring`);
    }
  }
  return new FetcherChain(fetchers);
}

export async function runOnce(
  cfg,
  { dryRun = false, tweetId = null, force = false, chain = null } = {},
) {
  // One round: resume pending/failed (optional) -> fetch timeline delta -> pipeline.
  ensureRuntimeDirs(cfg);
  const store = new StateStore(cfg.dbPath);
  const stats = {
    fetched: 0,
    published: 0,
    filtered: 0,
    failed: 0,
    deferred: 0,
    notes: [],
  };
  const fetchChain = chain ?? buildFetcherChain(cfg);
  const filters = buildFilterChain(cfg);
  const downloader = new MediaDownloader(cfg.tmpDir, {
    maxVideoMb: Math.min(cfg.filter.max_video_mb, cfg.discord.max_upload_mb),
    maxImages: Math.min(cfg.filter.max_images, 10),
    proxy: cfg.twitter.proxy,
  });

  let publisher;
  if (dryRun || cfg.discord.dry_run) {
    publisher = new DryRunPublisher();
  } else {
    const { DiscordPublisher } = await import("./publishers/discord/publisher.js");
    publisher = await DiscordPublisher.create(cfg);
  }

  const pipeline = new Pipeline(cfg, store, filters, downloader, publisher);
  try {
    await fetchChain.start();

    purgeOrphans(cfg.tmpDir, new Set(store.pendingRows().map((r) => r.tweet_id)));

    // 1) Single tweet (debug / replay / manual forced sync)
    if (tweetId) {
      const tweet = await fetchChain.fetchTweet(tweetId);
      if (!tweet) stats.notes.push(`Tweet ${tweetId} not found`);
      else await processOne(pipeline, cfg, tweet, stats, dryRun, force);
      return stats;
    }

    // 2) Resume: pending (deferred/interrupted) + retryable failed
    const resumeRows = [
      ...store.pendingRows(),
      ...store.retryableFailed(cfg.poll.max_attempts),
    ];
    for (const row of resumeRows) {
      let tweet;
      try {
        tweet = await fetchChain.fetchTweet(row.tweet_id);
      } catch (e) {
        logger.warn(`Failed to re-fetch ${row.tweet_id}: ${e.message}`);
        continue;
      }
      if (tweet) await processOne(pipeline, cfg, tweet, stats, dryRun, false);
    }

    // 3) Timeline delta (one per target account; independent watermarks)
    const handles = resolveTargetHandles(cfg.target);
    if (!handles.length) {
      throw new FetchError(
        "No target accounts configured (target.handles / target.handle is empty)",
      );
    }

    const maxPerRound = cfg.discord.max_publish_per_round;
    const fetchErrors = [];
    let fetchSuccesses = 0;
    let roundLimitNoted = false;

    const noteRoundLimit = () => {
      if (roundLimitNoted) return;
      roundLimitNoted = true;
      stats.notes.push("Round publish limit reached, remaining tweets next round");
    };

    let stopRound = false;
    for (const account of handles) {
      if (stopRound) break;
      if (stats.published >= maxPerRound) {
        noteRoundLimit();
        break;
      }

      const wmKey = watermarkKeyFor(account);
      const sinceId = readWatermark(store, account, handles.length);

      let tweets;
      try {
        tweets = await fetchChain.fetchUserTimeline({
          targetHandle: account,
          sinceId,
          limit: cfg.twitter.page_size,
        });
      } catch (e) {
        // One account failing must not block the others.
        const msg = `@${account}: ${e.message}`;
        fetchErrors.push(msg);
        logger.warn(`Timeline fetch failed for @${account}: ${e.message}`);
        stats.notes.push(`@${account}: fetch failed: ${e.message}`);
        continue;
      }
      fetchSuccesses += 1;

      // Only posts newer than this account's watermark; oldest first.
      let fresh = [...tweets];
      if (sinceId && sinceId !== "0") {
        fresh = fresh.filter((t) => Number(t.tweet_id) > Number(sinceId));
      }
      fresh.sort((a, b) => Number(a.tweet_id) - Number(b.tweet_id));
      stats.fetched += fresh.length;

      if (sinceId === null) {
        // First run for this account: only establish its watermark, no backfill
        const newest = tweets.reduce(
          (max, t) => (Number(t.tweet_id) > Number(max) ? t.tweet_id : max),
          "0",
        );
        store.setMeta(wmKey, newest);
        stats.notes.push(
          handles.length === 1
            ? "First run: watermark established, history not backfilled"
            : `@${account}: First run: watermark established, history not backfilled`,
        );
        continue;
      }

      for (const tweet of fresh) {
        await processOne(pipeline, cfg, tweet, stats, dryRun, false);
        store.setMeta(wmKey, tweet.tweet_id);
        if (stats.published >= maxPerRound) {
          noteRoundLimit();
          stopRound = true;
          break;
        }
      }
    }

    if (fetchErrors.length && !fetchSuccesses) {
      throw new FetchError(
        `All ${fetchErrors.length} target account(s) failed to fetch: ` +
          fetchErrors.join("; "),
      );
    }
    return stats;
  } finally {
    if (typeof publisher.close === "function") {
      try {
        await publisher.close();
      } catch {
        // ignore
      }
    }
    await fetchChain.close();
    store.close();
  }
}

async function processOne(pipeline, cfg, tweet, stats, dryRun, force) {
  const outcome = await pipeline.process(tweet, { force });

  if (outcome.skipped) return; // already terminal: not counted, no publish gap
  if (outcome.status === TweetStatus.PUBLISHED) {
    stats.published += 1;
    if (!(dryRun || cfg.discord.dry_run)) {
      const gap = cfg.discord.publish_gap_seconds;
      if (gap > 0) {
        logger.info(`Waiting ${gap}s between posts (Discord rate limits)`);
        await sleep(gap * 1000);
      }
    }
  } else if (outcome.status === TweetStatus.FILTERED) {
    stats.filtered += 1;
  } else if (outcome.status === TweetStatus.PENDING) {
    stats.deferred += 1;
  } else {
    stats.failed += 1;
  }
}

export async function runForever(cfg, { dryRun = false } = {}) {
  // Poll every interval (±10% jitter); stop after the current round on Ctrl+C.
  const stop = makeStopSignal();
  const accounts = resolveTargetHandles(cfg.target);
  logger.info(
    `Mandrake starting: ${accounts.map((h) => `@${h}`).join(", ") || "(no accounts)"} ` +
      `-> Discord channel ` +
      `${cfg.discord.channel_id || "(not configured)"}` +
      `${dryRun || cfg.discord.dry_run ? " (DRY-RUN)" : ""}, ` +
      `poll interval ${cfg.poll.interval_seconds}s`,
  );
  while (!stop.stopped) {
    try {
      const stats = await runOnce(cfg, { dryRun });
      logger.info(
        `Round done: fetched ${stats.fetched} published ${stats.published} ` +
          `filtered ${stats.filtered} failed ${stats.failed} ` +
          `deferred ${stats.deferred}` +
          (stats.notes.length ? ` | ${stats.notes.join("; ")}` : ""),
      );
    } catch (e) {
      logger.error(`Round failed: ${e.stack ?? e.message}`);
    }

    if (stop.stopped) break;
    const interval = cfg.poll.interval_seconds * (0.9 + Math.random() * 0.2);
    logger.info(`Sleeping ${interval.toFixed(0)}s until the next round (Ctrl+C to quit)`);
    await Promise.race([sleep(interval * 1000), stop.wait()]);
  }
  logger.info("Mandrake stopped");
}
