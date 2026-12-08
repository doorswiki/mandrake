// Discord message layer tests (no network): content format and REST client.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DiscordApiError, DiscordClient } from "../src/publishers/discord/client.js";
import {
  attachmentNames,
  buildTweetMessage,
  tweetEmbedUrl,
} from "../src/publishers/discord/message.js";

function makeTweet(overrides = {}) {
  return {
    tweet_id: "1",
    author_handle: "tester",
    text: "Hello world",
    created_at: new Date("2025-01-02T03:04:00Z"),
    url: "https://x.com/tester/status/1",
    ...overrides,
  };
}

const jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

// ---- message builder ----

test("message content matches the expected format", () => {
  assert.equal(
    buildTweetMessage(makeTweet()).content,
    "New [tweet](https://fixupx.com/tester/status/1) " +
      "from [@tester](<https://x.com/tester>) ⤵",
  );
});

test("twitter.com links are rewritten too", () => {
  assert.equal(
    tweetEmbedUrl("https://twitter.com/u/status/2"),
    "https://fixupx.com/u/status/2",
  );
});

test("non-Twitter URLs are untouched", () => {
  const url = "https://example.com/u/status/2";
  assert.equal(tweetEmbedUrl(url), url);
});

test("@ prefix in the handle is normalized", () => {
  const payload = buildTweetMessage(makeTweet({ author_handle: "@tester" }));
  assert.ok(payload.content.includes("[@tester](<https://x.com/tester>)"));
});

test("attachment names", () => {
  assert.deepEqual(
    attachmentNames([path.join("a", "image_00.jpg"), path.join("a", "video.mp4")]),
    ["image_00.jpg", "video.mp4"],
  );
});

// ---- REST client ----

test("sendMessage sends JSON with bot auth", async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return jsonResponse(200, { id: "42", channel_id: "7" });
  };
  const client = new DiscordClient("tok", { fetchImpl });
  const msg = await client.sendMessage("7", { content: "hello" });

  assert.equal(msg.id, "42");
  assert.equal(captured.init.headers.Authorization, "Bot tok");
  assert.deepEqual(JSON.parse(captured.init.body), { content: "hello" });
});

test("429 responses are retried", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(429, { retry_after: 0.01 });
    return jsonResponse(200, { id: "1" });
  };
  const client = new DiscordClient("tok", { fetchImpl });
  const msg = await client.sendMessage("7", { content: "hi" });
  assert.equal(msg.id, "1");
  assert.equal(calls, 2);
});

test("4xx responses raise DiscordApiError", async () => {
  const fetchImpl = async () =>
    jsonResponse(403, { message: "Missing Permissions", code: 50013 });
  const client = new DiscordClient("tok", { fetchImpl });
  await assert.rejects(
    () => client.getChannel("7"),
    (e) => e instanceof DiscordApiError && e.status === 403 && e.code === 50013,
  );
});

test("sendMessage uploads files as multipart form data", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mandrake-"));
  const file = path.join(dir, "image_00.jpg");
  fs.writeFileSync(file, "JPEGDATA");

  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = init;
    return jsonResponse(200, { id: "9" });
  };
  try {
    const client = new DiscordClient("tok", { fetchImpl });
    const msg = await client.sendMessage("7", { content: "hi" }, [file]);

    assert.equal(msg.id, "9");
    assert.ok(captured.body instanceof FormData);
    assert.equal(
      captured.body.get("payload_json"),
      JSON.stringify({ content: "hi" }),
    );
    const uploaded = captured.body.get("files[0]");
    assert.ok(uploaded instanceof Blob);
    assert.equal(uploaded.name, "image_00.jpg");
    assert.equal(Buffer.from(await uploaded.arrayBuffer()).toString(), "JPEGDATA");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
