// SQLite state store: tweet_id dedupe + processing state machine + watermark.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export const TweetStatus = Object.freeze({
  PENDING: "pending",
  FILTERED: "filtered",
  PUBLISHED: "published",
  FAILED: "failed",
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tweets (
  tweet_id      TEXT PRIMARY KEY,
  status        TEXT NOT NULL,
  media_kind    TEXT,
  reason        TEXT,
  attempt_count INTEGER DEFAULT 0,
  last_error    TEXT,
  result_json   TEXT,
  created_at    TEXT,
  updated_at    TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
`;

const now = () => new Date().toISOString().slice(0, 19) + "Z";

export class StateStore {
  constructor(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode=WAL");
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  // ---- dedupe and state ----

  tryBegin(tweetId) {
    const ts = now();
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO tweets
         (tweet_id, status, attempt_count, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?)`,
      )
      .run(tweetId, TweetStatus.PENDING, ts, ts);
    return res.changes === 1;
  }

  get(tweetId) {
    return (
      this.db.prepare("SELECT * FROM tweets WHERE tweet_id = ?").get(tweetId) ??
      null
    );
  }

  mark(
    tweetId,
    status,
    { reason, error, resultJson, mediaKind, incAttempt = false } = {},
  ) {
    const sets = ["status = ?", "updated_at = ?"];
    const args = [status, now()];
    if (reason !== undefined && reason !== null) {
      sets.push("reason = ?");
      args.push(reason);
    }
    if (error !== undefined && error !== null) {
      sets.push("last_error = ?");
      args.push(error);
    }
    if (resultJson !== undefined && resultJson !== null) {
      sets.push("result_json = ?");
      args.push(resultJson);
    }
    if (mediaKind !== undefined && mediaKind !== null) {
      sets.push("media_kind = ?");
      args.push(mediaKind);
    }
    if (incAttempt) sets.push("attempt_count = attempt_count + 1");
    args.push(tweetId);
    this.db.prepare(`UPDATE tweets SET ${sets.join(", ")} WHERE tweet_id = ?`).run(
      ...args,
    );
  }

  retryableFailed(maxAttempts) {
    return this.db
      .prepare(
        "SELECT * FROM tweets WHERE status = ? AND attempt_count < ? ORDER BY tweet_id",
      )
      .all(TweetStatus.FAILED, maxAttempts);
  }

  pendingRows() {
    return this.db
      .prepare("SELECT * FROM tweets WHERE status = ? ORDER BY tweet_id")
      .all(TweetStatus.PENDING);
  }

  counts() {
    const rows = this.db
      .prepare("SELECT status, COUNT(*) AS n FROM tweets GROUP BY status")
      .all();
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  // ---- watermark / meta ----

  getMeta(key) {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }
}
