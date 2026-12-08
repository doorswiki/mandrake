// x_ssr page parsing tests (using a DoorsWiki page captured from the server).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractTweetsFromHtml } from "../src/fetchers/x-ssr.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, "fixtures", "doorswiki.html"), "utf8");
const tweets = extractTweetsFromHtml(html, "DoorsWiki");

test("extracts tweets", () => {
  assert.ok(tweets.length >= 4);
});

test("ids are unique and numeric", () => {
  const ids = tweets.map((t) => t.tweet_id);
  assert.equal(ids.length, new Set(ids).size);
  for (const id of ids) assert.match(id, /^\d+$/);
});

test("text content is parsed", () => {
  const texts = tweets.map((t) => t.text).join("\n");
  assert.match(texts, /tier list/);
  assert.match(texts.toLowerCase(), /wiki/);
});

test("author handle is parsed", () => {
  // Most tweets should be by DoorsWiki (quotes/retweets may belong to others)
  assert.ok(tweets.filter((t) => t.author_handle === "DoorsWiki").length >= 1);
});

test("timestamps are parsed", () => {
  for (const t of tweets) {
    assert.ok(t.created_at instanceof Date);
    assert.ok(t.created_at.getUTCFullYear() > 2020);
  }
});

test("photos are extracted as originals", () => {
  const photoTweets = tweets.filter((t) => t.media.length);
  assert.ok(photoTweets.length >= 1);
  for (const t of photoTweets) {
    for (const m of t.media) {
      if (m.kind === "photo") {
        assert.match(m.url, /pbs\.twimg\.com\/media\//);
        assert.match(m.url, /name=orig/);
      }
    }
  }
});

test("tweets are sorted ascending", () => {
  const ids = tweets.map((t) => Number(t.tweet_id));
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
});

test("tweet URLs are built", () => {
  for (const t of tweets) assert.ok(t.url.includes(`/status/${t.tweet_id}`));
});
