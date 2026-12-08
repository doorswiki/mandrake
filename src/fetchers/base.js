// Fetcher protocol and multi-backend fallback chain (sticky + circuit breaker).
import { logger } from "../logger.js";

export class FetchError extends Error {}

export class FetcherChain {
  constructor(fetchers, { stickyFailThreshold = 3, cooldownMs = 600_000 } = {}) {
    this.fetchers = fetchers;
    this.threshold = stickyFailThreshold;
    this.cooldownMs = cooldownMs;
    this.sticky = null;
    this.fails = new Map();
    this.openUntil = new Map();
  }

  ordered() {
    const names = new Set(this.fetchers.map((f) => f.name));
    const ordered = [...this.fetchers];
    if (this.sticky && names.has(this.sticky)) {
      ordered.sort((a, b) =>
        a.name === this.sticky ? -1 : b.name === this.sticky ? 1 : 0,
      );
    }
    return ordered;
  }

  available() {
    const now = performance.now();
    return this.ordered().filter(
      (f) => (this.openUntil.get(f.name) ?? 0) <= now,
    );
  }

  recordResult(name, ok) {
    if (ok) {
      this.sticky = name;
      this.fails.set(name, 0);
      this.openUntil.delete(name);
      return;
    }
    const fails = (this.fails.get(name) ?? 0) + 1;
    this.fails.set(name, fails);
    if (fails >= this.threshold) {
      this.openUntil.set(name, performance.now() + this.cooldownMs);
      this.fails.set(name, 0);
      logger.warn(
        `Fetcher[${name}] failed ${this.threshold} times in a row, ` +
          `cooling down for ${this.cooldownMs / 1000}s`,
      );
    }
  }

  async start() {
    for (const f of this.fetchers) {
      try {
        await f.start();
      } catch (e) {
        logger.warn(`Fetcher[${f.name}] failed to start: ${e.message}`);
        this.openUntil.set(f.name, performance.now() + this.cooldownMs);
      }
    }
  }

  async close() {
    for (const f of this.fetchers) {
      try {
        await f.close();
      } catch {
        // ignore
      }
    }
  }

  async fetchUserTimeline({ targetHandle, sinceId = null, limit = 20 }) {
    const errors = [];
    for (const f of this.available()) {
      if (!f.supportsTimeline) continue;
      try {
        const tweets = await f.fetchUserTimeline({
          targetHandle,
          sinceId,
          limit,
        });
        this.recordResult(f.name, true);
        return tweets;
      } catch (e) {
        this.recordResult(f.name, false);
        errors.push(`${f.name}: ${e.message}`);
        logger.warn(
          `Fetcher[${f.name}] timeline failed, trying next backend: ${e.message}`,
        );
      }
    }
    throw new FetchError(
      errors.length
        ? `All available backends failed: ${errors.join("; ")}`
        : "No available backend",
    );
  }

  async fetchTweet(tweetId) {
    const errors = [];
    for (const f of this.available()) {
      try {
        const tweet = await f.fetchTweet(tweetId);
        if (tweet) {
          this.recordResult(f.name, true);
          return tweet;
        }
        // Not found on this backend; try the next one
      } catch (e) {
        this.recordResult(f.name, false);
        errors.push(`${f.name}: ${e.message}`);
        logger.warn(
          `Fetcher[${f.name}] single tweet failed, trying next backend: ${e.message}`,
        );
      }
    }
    if (errors.length) {
      throw new FetchError(`All available backends failed: ${errors.join("; ")}`);
    }
    return null;
  }
}
