// Nitter RSS backend: reads {base_url}/{handle}/rss (no login, no official API).
import { createFetch } from "../http.js";
import { FetchError } from "./base.js";

export const DEFAULT_NITTER_BASE = "https://nitter.net";

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  if (!m) return "";
  const cdata = m[1].match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return decodeEntities(cdata ? cdata[1] : m[1]);
}

function extractRawTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  if (!m) return "";
  const cdata = m[1].match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return cdata ? cdata[1] : m[1];
}

export function parseRss(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const block = m[1];
    return {
      title: extractTag(block, "title"),
      creator: extractTag(block, "dc:creator"),
      description: extractRawTag(block, "description"),
      pubDate: extractTag(block, "pubDate"),
      guid: extractTag(block, "guid"),
      link: extractTag(block, "link"),
    };
  });
}

function normalizePhoto(url) {
  if (!url.includes("pbs.twimg.com/media/")) return null;
  return `${url.split("?")[0]}?name=orig`;
}

export function itemToTweet(item) {
  const linkId = item.link.match(/\/status\/(\d+)/)?.[1];
  const tweetId = /^\d+$/.test(item.guid) ? item.guid : linkId;
  if (!tweetId) return null;

  const author =
    item.link.match(/^https?:\/\/[^/]+\/([^/]+)\/status\//)?.[1] ??
    item.creator.replace(/^@/, "");

  // Only the tweet body (before the first <hr>) holds its own media; card and
  // quote images come after it. Nitter RSS has no direct mp4 URL, so video
  // tweets keep no media (the Discord embed shows the video instead).
  const bodyHtml = item.description.split(/<hr\s*\/?>/)[0];
  const media = [];
  if (!/\bVideo\b/.test(bodyHtml)) {
    for (const m of bodyHtml.matchAll(/<img[^>]+src="([^"]+)"/g)) {
      const url = normalizePhoto(decodeEntities(m[1]));
      if (url) media.push({ kind: "photo", url });
    }
  }

  const createdAt = new Date(item.pubDate);
  return {
    tweet_id: tweetId,
    author_handle: author,
    author_id: "",
    text: item.title,
    lang: null,
    created_at: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
    url: `https://x.com/${author}/status/${tweetId}`,
    is_retweet: item.title.startsWith("RT by "),
    is_reply: item.title.startsWith("R to "),
    is_quote: item.description.includes("<blockquote>"),
    media,
    url_entities: {},
    source_fetcher: "nitter",
  };
}

export class NitterFetcher {
  name = "nitter";
  supportsTimeline = true;

  constructor({ baseUrl = "", proxy = "", timeoutMs = 20000 } = {}) {
    this.baseUrl = (baseUrl || "").replace(/\/+$/, "");
    this.fetch = createFetch(proxy);
    this.timeoutMs = timeoutMs;
  }

  async start() {
    if (!this.baseUrl) {
      throw new FetchError("nitter backend has no base_url configured (disabled)");
    }
  }

  async close() {}

  async fetchUserTimeline({ targetHandle, sinceId = null, limit = 20 }) {
    const handle = targetHandle.replace(/^@/, "");
    let xml;
    try {
      const resp = await this.fetch(`${this.baseUrl}/${handle}/rss`, {
        headers: { "User-Agent": "Mandrake/0.4 (sync bot)" },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "follow",
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      xml = await resp.text();
    } catch (e) {
      throw new FetchError(
        `nitter failed to fetch @${handle} RSS: ${e.name}: ${e.message}`,
      );
    }

    let tweets = parseRss(xml).map(itemToTweet).filter(Boolean);
    if (!tweets.length) {
      throw new FetchError(
        `nitter returned no tweets for @${handle} (instance may be blocked)`,
      );
    }
    if (sinceId && sinceId !== "0") {
      tweets = tweets.filter((t) => Number(t.tweet_id) > Number(sinceId));
    }
    tweets.sort((a, b) => Number(a.tweet_id) - Number(b.tweet_id));
    return tweets.slice(0, limit);
  }

  // Nitter status pages are brittle to parse; return null so the chain falls
  // through to x_ssr / fxtwitter for single tweets.
  async fetchTweet() {
    return null;
  }
}
