// Multi-account tests: config normalization + per-account scheduling/watermarks.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadConfig, resolveTargetHandles } from "../src/config.js";
import { runOnce, watermarkKeyFor, WATERMARK_KEY } from "../src/scheduler.js";
import { StateStore } from "../src/state/store.js";

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "mandrake-multi-"));

function makeCfg(dir, targetBlock = "target: {handles: [alice, bob]}") {
  const file = path.join(dir, "config.yaml");
  fs.writeFileSync(
    file,
    `${targetBlock}\n` +
      "discord: {dry_run: true, publish_gap_seconds: 0, max_publish_per_round: 50}\n",
  );
  return loadConfig(file);
}

function makeTweet(id, handle) {
  return {
    tweet_id: String(id),
    author_handle: handle,
    author_id: "",
    text: `tweet ${id} from ${handle}`,
    lang: "en",
    created_at: new Date(),
    url: `https://x.com/${handle}/status/${id}`,
    is_retweet: false,
    is_reply: false,
    is_quote: false,
    media: [],
    url_entities: {},
    source_fetcher: "test",
  };
}

function fakeChain(timelines, { failFor = [] } = {}) {
  const calls = [];
  const failing = new Set(failFor.map((h) => h.toLowerCase()));
  return {
    calls,
    async start() {},
    async close() {},
    async fetchTweet() {
      return null;
    },
    async fetchUserTimeline({ targetHandle, sinceId, limit }) {
      calls.push({ targetHandle, sinceId, limit });
      if (failing.has(targetHandle.toLowerCase())) {
        throw new Error(`cannot fetch @${targetHandle}`);
      }
      return timelines[targetHandle.toLowerCase()] ?? timelines[targetHandle] ?? [];
    },
  };
}

async function runQuiet(cfg, opts) {
  const origLog = console.log;
  console.log = () => {};
  try {
    return await runOnce(cfg, opts);
  } finally {
    console.log = origLog;
  }
}

function readMeta(dbPath, key) {
  const store = new StateStore(dbPath);
  const value = store.getMeta(key);
  store.close();
  return value;
}

function writeMeta(dbPath, key, value) {
  const store = new StateStore(dbPath);
  store.setMeta(key, value);
  store.close();
}

// ---- config normalization ----

test("resolveTargetHandles accepts lists, legacy handle, commas, @, dedupes", () => {
  assert.deepEqual(
    resolveTargetHandles({ handles: ["@Alice", "bob", "alice", " bob "] }),
    ["Alice", "bob"],
  );
  assert.deepEqual(resolveTargetHandles({ handles: "a,b" }), ["a", "b"]);
  assert.deepEqual(resolveTargetHandles({ handles: "a, b ,@c" }), ["a", "b", "c"]);
  assert.deepEqual(resolveTargetHandles({ handle: ["a", "b"] }), ["a", "b"]);
  assert.deepEqual(resolveTargetHandles({ handle: "a" }), ["a"]);
  assert.deepEqual(resolveTargetHandles({ handle: "@a" }), ["a"]);
  assert.deepEqual(resolveTargetHandles({ handles: [] }), []);
  assert.deepEqual(resolveTargetHandles({}), []);
  // `handles` wins over legacy `handle` when both are set
  assert.deepEqual(
    resolveTargetHandles({ handles: ["x"], handle: "y" }),
    ["x"],
  );
});

test("config loads target.handles for multiple accounts", () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(
      dir,
      'target: {handles: ["@alice", "bob", "ALICE", "carol"]}',
    );
    assert.deepEqual(cfg.target.handles, ["alice", "bob", "carol"]);
    assert.equal(cfg.target.handle, "alice"); // legacy alias: first account
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy target.handle still works for a single account", () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir, "target: {handle: alice}");
    assert.deepEqual(cfg.target.handles, ["alice"]);
    assert.equal(cfg.target.handle, "alice");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("target.handle may itself list several accounts", () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir, 'target: {handle: ["a", "b"]}');
    assert.deepEqual(cfg.target.handles, ["a", "b"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("at least one account is required", () => {
  const dir = tmpDir();
  try {
    assert.throws(() => makeCfg(dir, "target: {}"), /target\.handle.*required/);
    assert.throws(() => makeCfg(dir, "target: {handles: []}"));
    assert.throws(() => makeCfg(dir, 'target: {handles: [""]}'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TARGET_HANDLES env var (comma-separated) overrides config", () => {
  const dir = tmpDir();
  const keys = ["TARGET_HANDLES", "TARGET_HANDLE"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.TARGET_HANDLES = "a, b ,@c,b";
  delete process.env.TARGET_HANDLE;
  try {
    const cfg = makeCfg(dir, "target: {handles: [x]}");
    assert.deepEqual(cfg.target.handles, ["a", "b", "c"]);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TARGET_HANDLE env var overrides config target.handles", () => {
  const dir = tmpDir();
  const keys = ["TARGET_HANDLES", "TARGET_HANDLE"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.TARGET_HANDLE = "envuser";
  delete process.env.TARGET_HANDLES;
  try {
    const cfg = makeCfg(dir, "target: {handles: [x, y]}");
    assert.deepEqual(cfg.target.handles, ["envuser"]);
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- per-account watermarks / scheduling ----

test("watermark keys are per account (case-insensitive, @ stripped)", () => {
  assert.equal(watermarkKeyFor("Alice"), `${WATERMARK_KEY}:alice`);
  assert.equal(watermarkKeyFor("@Alice"), `${WATERMARK_KEY}:alice`);
  assert.notEqual(watermarkKeyFor("alice"), watermarkKeyFor("bob"));
  assert.equal(WATERMARK_KEY, "watermark_id");
});

test("multiple accounts are checked in one round with independent watermarks", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    writeMeta(cfg.dbPath, watermarkKeyFor("alice"), "100");
    writeMeta(cfg.dbPath, watermarkKeyFor("bob"), "200");

    const chain = fakeChain({
      alice: [makeTweet(101, "alice")],
      bob: [makeTweet(201, "bob")],
    });
    const stats = await runQuiet(cfg, { dryRun: true, chain });

    assert.equal(stats.published, 2);
    assert.equal(stats.failed, 0);

    const calls = chain.calls.filter((c) =>
      ["alice", "bob"].includes(c.targetHandle),
    );
    const aliceCall = calls.find((c) => c.targetHandle === "alice");
    const bobCall = calls.find((c) => c.targetHandle === "bob");
    assert.ok(aliceCall, "alice was checked");
    assert.ok(bobCall, "bob was checked");
    assert.equal(aliceCall.sinceId, "100");
    assert.equal(bobCall.sinceId, "200");

    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("alice")), "101");
    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("bob")), "201");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("first run is per account; no backfill; separate watermarks", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    const chain = fakeChain({
      alice: [makeTweet(1, "alice"), makeTweet(3, "alice")],
      bob: [makeTweet(2, "bob"), makeTweet(4, "bob")],
    });
    const stats = await runQuiet(cfg, { dryRun: true, chain });

    assert.equal(stats.published, 0);
    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("alice")), "3");
    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("bob")), "4");
    assert.ok(stats.notes.some((n) => n.includes("@alice")));
    assert.ok(stats.notes.some((n) => n.includes("@bob")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tweets older than an account's watermark are not re-posted", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir, "target: {handles: [alice]}");
    writeMeta(cfg.dbPath, watermarkKeyFor("alice"), "100");
    const chain = fakeChain({
      alice: [makeTweet(50, "alice"), makeTweet(101, "alice"), makeTweet(99, "alice")],
    });
    const stats = await runQuiet(cfg, { dryRun: true, chain });
    assert.equal(stats.published, 1);
    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("alice")), "101");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("posts are processed oldest-first per account", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir, "target: {handles: [alice]}");
    writeMeta(cfg.dbPath, watermarkKeyFor("alice"), "0");
    const chain = fakeChain({
      alice: [makeTweet(3, "alice"), makeTweet(1, "alice"), makeTweet(2, "alice")],
    });
    await runQuiet(cfg, { dryRun: true, chain });
    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("alice")), "3");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("one account failing does not block the others", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    writeMeta(cfg.dbPath, watermarkKeyFor("bob"), "0");
    const chain = fakeChain(
      { bob: [makeTweet(1, "bob")] },
      { failFor: ["alice"] },
    );
    const stats = await runQuiet(cfg, { dryRun: true, chain });

    assert.equal(stats.published, 1);
    assert.ok(stats.notes.some((n) => n.includes("@alice") && n.includes("fetch failed")));
    // bob still checked after alice failed
    assert.ok(chain.calls.some((c) => c.targetHandle === "bob"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("round fails only when every account fails to fetch", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir);
    const chain = fakeChain({}, { failFor: ["alice", "bob"] });
    await assert.rejects(
      runQuiet(cfg, { dryRun: true, chain }),
      /All 2 target account\(s\) failed/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("publish cap per round is shared across accounts", async () => {
  const dir = tmpDir();
  try {
    const file = path.join(dir, "config.yaml");
    fs.writeFileSync(
      file,
      "target: {handles: [alice, bob]}\n" +
        "discord: {dry_run: true, publish_gap_seconds: 0, max_publish_per_round: 2}\n",
    );
    const cfg = loadConfig(file);
    writeMeta(cfg.dbPath, watermarkKeyFor("alice"), "0");
    writeMeta(cfg.dbPath, watermarkKeyFor("bob"), "0");

    const chain = fakeChain({
      alice: [makeTweet(1, "alice"), makeTweet(2, "alice")],
      bob: [makeTweet(3, "bob")],
    });
    const stats = await runQuiet(cfg, { dryRun: true, chain });
    assert.equal(stats.published, 2);
    assert.ok(stats.notes.some((n) => n.includes("Round publish limit")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("single account reads legacy watermark_id and writes per-account key", async () => {
  const dir = tmpDir();
  try {
    const cfg = makeCfg(dir, "target: {handle: alice}");
    writeMeta(cfg.dbPath, WATERMARK_KEY, "100"); // legacy key from single-account runs

    const chain = fakeChain({ alice: [makeTweet(101, "alice")] });
    const stats = await runQuiet(cfg, { dryRun: true, chain });

    assert.equal(stats.published, 1);
    const call = chain.calls.find((c) => c.targetHandle === "alice");
    assert.equal(call.sinceId, "100");
    assert.equal(readMeta(cfg.dbPath, watermarkKeyFor("alice")), "101");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
