// Nitter RSS parsing tests (no network).
import assert from "node:assert/strict";
import test from "node:test";

import { itemToTweet, parseRss } from "../src/fetchers/nitter.js";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title>Hello &amp; welcome</title>
      <dc:creator>@testuser</dc:creator>
      <description><![CDATA[<p>Hi</p><img src="https://pbs.twimg.com/media/abc.jpg" />]]></description>
      <pubDate>Mon, 07 Dec 2026 20:25:45 GMT</pubDate>
      <guid isPermaLink="false">111</guid>
      <link>https://nitter.example/testuser/status/111#m</link>
    </item>
  </channel>
</rss>`;

test("RSS items become normalized tweets", () => {
  const [item] = parseRss(RSS);
  const tweet = itemToTweet(item);
  assert.equal(tweet.tweet_id, "111");
  assert.equal(tweet.author_handle, "testuser");
  assert.equal(tweet.url, "https://x.com/testuser/status/111");
  assert.equal(tweet.text, "Hello & welcome");
  assert.equal(
    tweet.media[0].url,
    "https://pbs.twimg.com/media/abc.jpg?name=orig",
  );
  assert.ok(tweet.created_at instanceof Date);
});

test("retweets are flagged and video items keep no media", () => {
  const tweet = itemToTweet({
    title: "RT by @a: Some video",
    creator: "@b",
    description:
      '<a href="#"><br>Video<br><img src="https://pbs.twimg.com/amplify_video_thumb/1.jpg" /></a>',
    pubDate: "Mon, 07 Dec 2026 20:25:45 GMT",
    guid: "222",
    link: "https://nitter.example/b/status/222#m",
  });
  assert.equal(tweet.is_retweet, true);
  assert.equal(tweet.media.length, 0);
});

test("card images after <hr> are not treated as tweet media", () => {
  const tweet = itemToTweet({
    title: "Article tweet",
    creator: "@b",
    description:
      "<p>body</p><hr/><b>Link</b><br/><img src=\"https://pbs.twimg.com/card_img/9.jpg\" />",
    pubDate: "Mon, 07 Dec 2026 20:25:45 GMT",
    guid: "333",
    link: "https://nitter.example/b/status/333#m",
  });
  assert.equal(tweet.media.length, 0);
});
