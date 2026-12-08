// Core logic tests (no network): state store, filter chain, pipeline dry-run, config.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadConfig } from "../src/config.js";
import { expandTcoLinks } from "../src/formatting.js";
import { FilterChain, VerdictKind } from "../src/filters/chain.js";
import { MediaDownloader } from "../src/media/downloader.js";
import { Pipeline, buildFilterChain } from "../src/pipeline.js";
import { DryRunPublisher } from "../src/publishers/dry-run.js";
import { StateStore, TweetStatus } from "../src/state/store.js";

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "mandrake-"));

function makeTweet(overrides = {}) {
  return {
    tweet_id: "1234567890",
    author_handle: "testuser",
    author_id: "",
    text: "Hello world! This is a test tweet.",
    lang: "en",
    created_at: new Date(),
    url: "https://x.com/testuser/status/1234567890",
    is_retweet: false,
    is_reply: false,
    is_quote: false,
    media: [],
    url_entities: {},
    source_fetcher: "test",
    ...overrides,
  };
}

function makeCfg(dir) {
  const file = path.join(dir, "config.yaml");
  fs.writeFileSync(
    file,
    "target: {handle: testuser}\n" +
      "discord: {dry_run: true, publish_gap_seconds: 0}\n",
  );
  return loadConfig(file);
}

// ---- state store ----

test("state store dedupes and tracks status", () => {
  const dir = tmpDir();
  const store = new StateStore(path.join(dir, "state.db"));
  try {
    assert.equal(store.tryBegin("1"), true);
    assert.equal(store.tryBegin("1"), false);

    store.mark("1", TweetStatus.FAILED, { error: "boom", incAttempt: true });
    const row = store.get("1");
    assert.equal(row.status, "failed");
    assert.equal(row.attempt_count, 1);
    assert.equal(store.retryableFailed(3).length, 1);

    store.mark("1", TweetStatus.PUBLISHED, { resultJson: '{"message_id":"42"}' });
    assert.equal(store.retryableFailed(3).length, 0);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("state store keeps meta and pending rows", () => {
  const dir = tmpDir();
  const store = new StateStore(path.join(dir, "state.db"));
  try {
    assert.equal(store.getMeta("watermark_id"), null);
    store.setMeta("watermark_id", "999");
    assert.equal(store.getMeta("watermark_id"), "999");
    store.tryBegin("2");
    assert.deepEqual(
      store.pendingRows().map((r) => r.tweet_id),
      ["2"],
    );
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- formatting ----

test("expandTcoLinks expands real URLs and removes media links", () => {
  assert.equal(
    expandTcoLinks("check it out https://t.co/9xTe22SEsI", {
      "https://t.co/9xTe22SEsI": "http://doorsgame.wiki",
    }),
    "check it out http://doorsgame.wiki",
  );
  assert.equal(
    expandTcoLinks("cute pic https://t.co/AbCdEfG", {
      "https://t.co/AbCdEfG": "https://pic.twitter.com/AbCdEfG",
    }),
    "cute pic",
  );
  assert.equal(expandTcoLinks("plain text", null), "plain text");
});

// ---- filter chain ----

test("filter chain drops and turns all-abstain into pass", async () => {
  const tweet = makeTweet();
  const drop = {
    name: "drop",
    check: async () => ({ kind: VerdictKind.DROP, rule: "drop", reason: "no" }),
  };
  const abstain = {
    name: "pass",
    check: async () => ({ kind: VerdictKind.ABSTAIN, rule: "pass" }),
  };

  const dropped = await new FilterChain([drop, abstain]).run({
    tweet,
    extras: {},
  });
  assert.equal(dropped.kind, VerdictKind.DROP);

  const passed = await new FilterChain([abstain]).run({ tweet, extras: {} });
  assert.equal(passed.kind, VerdictKind.PASS);
});

// ---- config ----

test("environment variables override YAML", () => {
  const dir = tmpDir();
  const prev = process.env.TARGET_HANDLE;
  process.env.TARGET_HANDLE = "envuser";
  try {
    const cfg = makeCfg(dir); // YAML says testuser
    assert.equal(cfg.target.handle, "envuser");
  } finally {
    if (prev === undefined) delete process.env.TARGET_HANDLE;
    else process.env.TARGET_HANDLE = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("config works from environment variables alone", () => {
  const dir = tmpDir();
  const prevCwd = process.cwd();
  const keys = ["TARGET_HANDLE", "DISCORD_BOT_TOKEN", "DISCORD_CHANNEL_ID"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.chdir(dir);
  process.env.TARGET_HANDLE = "envuser";
  process.env.DISCORD_BOT_TOKEN = "tok";
  process.env.DISCORD_CHANNEL_ID = "123";
  try {
    const cfg = loadConfig();
    assert.equal(cfg.target.handle, "envuser");
    assert.equal(cfg.discord.token, "tok");
    assert.equal(cfg.discord.channel_id, "123");
    assert.equal(cfg.projectRoot, path.resolve(dir));
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    process.chdir(prevCwd);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an explicitly missing config file throws", () => {
  const dir = tmpDir();
  try {
    assert.throws(() => loadConfig(path.join(dir, "nope.yaml")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- pipeline ----

async function runPipeline(cfg) {
  const store = new StateStore(cfg.dbPath);
  const pipeline = new Pipeline(
    cfg,
    store,
    buildFilterChain(cfg),
    new MediaDownloader(cfg.tmpDir),
    new DryRunPublisher(),
  );
  return { outcome: await pipeline.process(makeTweet()), store };
}

test("pipeline publishes a text tweet (dry run)", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    const { outcome, store } = await runPipeline(cfg);
    assert.equal(outcome.status, TweetStatus.PUBLISHED);
    assert.equal(store.get("1234567890").status, "published");
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pipeline drops a blacklisted tweet", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    cfg.filter.keyword_blacklist = ["test tweet"];
    const { outcome, store } = await runPipeline(cfg);
    assert.equal(outcome.status, TweetStatus.FILTERED);
    assert.match(store.get("1234567890").reason, /keyword/);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("pipeline fails a mixed tweet with only an HLS stream", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    const store = new StateStore(cfg.dbPath);
    const pipeline = new Pipeline(
      cfg,
      store,
      buildFilterChain(cfg),
      new MediaDownloader(cfg.tmpDir),
      new DryRunPublisher(),
    );
    const tweet = makeTweet({
      media: [
        { kind: "photo", url: "https://pbs.twimg.com/media/x?name=large" },
        { kind: "video", url: "https://video.twimg.com/x.m3u8" },
      ],
    });
    const outcome = await pipeline.process(tweet);
    assert.equal(outcome.status, TweetStatus.FAILED);
    store.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
