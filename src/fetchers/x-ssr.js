// X profile SSR fetcher: parses tweet JSON server-rendered on x.com profile pages.
//
// How it works: for logged-out visitors, x.com server-renders recent tweets into
// the profile HTML (React Flight style `id:"VHdlZXRSZXN1bHRzOj..."` object
// literals), so no transaction signing, guest token or official API is needed.
// Downside: a page only holds the most recent few tweets, with no pagination.
import { createFetch } from "../http.js";
import { expandTcoLinks } from "../formatting.js";
import { FetchError } from "./base.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// Tweet object marker: id:"<base64 with 'TweetResults:' prefix>"
const TWEET_MARKER = /id:"(VHdlZXRSZXN1bHRz[A-Za-z0-9+/=]*)"/g;
const STR = '"((?:[^"\\\\]|\\\\.)*)"';

function unescapeStr(s) {
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return s;
  }
}

function decodeTweetId(b64) {
  try {
    const raw = Buffer.from(b64 + "==", "base64").toString("utf8");
    const m = raw.match(/(\d+)$/); // "TweetResults:<digits>"
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

const allMatches = (text, re) => [...text.matchAll(re)];

export function extractTweetsFromHtml(html, fallbackHandle = "") {
  const markers = allMatches(html, TWEET_MARKER);
  const out = [];
  const seen = new Set();

  markers.forEach((m, i) => {
    const start = m.index;
    const end =
      i + 1 < markers.length
        ? markers[i + 1].index
        : Math.min(start + 30000, html.length);
    const block = html.slice(start, end);

    // Tweet ID: decode the marker's base64, falling back to the following rest_id
    let tweetId = decodeTweetId(m[1]);
    if (!tweetId) {
      const rm = block.match(new RegExp(`rest_id:${STR}`));
      tweetId = rm ? unescapeStr(rm[1]) : "";
    }
    if (!tweetId || !/^\d+$/.test(tweetId) || seen.has(tweetId)) return;

    // Text (required)
    const textM = block.match(new RegExp(`full_text:${STR}`));
    if (!textM) return;
    let text = unescapeStr(textM[1]);

    // t.co short link -> real URL (entities.urls: expanded_url sits next to url)
    const urlEntities = {};
    for (const em of allMatches(block, new RegExp(`expanded_url:${STR}`, "g"))) {
      const expanded = unescapeStr(em[1]);
      const window = block.slice(em.index + em[0].length, em.index + em[0].length + 250);
      const um = window.match(/url:"(https:\/\/t\.co\/[^"]+)"/);
      if (um) urlEntities[unescapeStr(um[1])] = expanded;
    }
    text = expandTcoLinks(text, urlEntities);

    // Time: created_at_ms (millisecond timestamp)
    let createdAt = new Date();
    const tsM = block.match(/created_at_ms:(\d{10,13})/);
    if (tsM) {
      let ts = Number(tsM[1]);
      if (ts > 10 ** 12) ts = Math.floor(ts / 1000);
      createdAt = new Date(ts * 1000);
    }

    // Author: first screen_name in the block (core.user_results sorts before
    // entities.mentions alphabetically)
    let handle = fallbackHandle;
    const snM = block.match(new RegExp(`screen_name:${STR}`));
    if (snM) handle = unescapeStr(snM[1]) || fallbackHandle;

    // Photos: only /media/ paths count (video thumbnails go through thumb)
    const photos = [];
    for (const raw of allMatches(block, new RegExp(`media_url_https:${STR}`, "g"))) {
      const url = unescapeStr(raw[1]);
      if (url.includes("pbs.twimg.com/media/")) {
        const base = url.split("?")[0];
        photos.push({ kind: "photo", url: `${base}?name=orig` });
      }
    }

    // Video: best-bitrate mp4 (keys are alphabetical, bitrate precedes url,
    // so look back 80 characters)
    let thumb = null;
    for (const raw of allMatches(block, new RegExp(`media_url_https:${STR}`, "g"))) {
      const u = unescapeStr(raw[1]);
      if (
        u.includes("amplify_video_thumb") ||
        u.includes("ext_tw_video") ||
        u.includes("tweet_video_thumb")
      ) {
        thumb = u;
        break;
      }
    }
    let bestMp4 = "";
    let bestBr = 0;
    for (const vm of allMatches(block, new RegExp(`url:${STR}`, "g"))) {
      const url = unescapeStr(vm[1]);
      if (!(url.startsWith("https://video.twimg.com/") && url.includes(".mp4"))) {
        continue;
      }
      const lookback = block.slice(Math.max(0, vm.index - 80), vm.index);
      const brMatches = [...lookback.matchAll(/bitrate:(\d+)/g)];
      const br = brMatches.length ? Number(brMatches.at(-1)[1]) : 0;
      if (br >= bestBr) {
        bestMp4 = url;
        bestBr = br;
      }
    }

    const media = [...photos];
    if (bestMp4) {
      const isGif = block.includes('type:"animated_gif"');
      media.push({
        kind: isGif ? "gif" : "video",
        url: bestMp4,
        thumbnail_url: thumb,
        duration_s: null,
        bitrate: bestBr || null,
      });
    }

    seen.add(tweetId);
    out.push({
      tweet_id: tweetId,
      author_handle: handle,
      author_id: "",
      text,
      lang: null,
      created_at: createdAt,
      url: handle
        ? `https://x.com/${handle}/status/${tweetId}`
        : `https://x.com/i/status/${tweetId}`,
      is_retweet: block.includes("retweeted_status_result"),
      is_reply: /in_reply_to_status_id_str:"\d+"/.test(block),
      is_quote: block.includes("quoted_status_result"),
      media,
      url_entities: urlEntities,
      source_fetcher: "x_ssr",
    });
  });

  out.sort((a, b) => Number(a.tweet_id) - Number(b.tweet_id));
  return out;
}

export class XSsrFetcher {
  name = "x_ssr";
  supportsTimeline = true;

  constructor({ proxy = "", timeoutMs = 25000 } = {}) {
    this.fetch = createFetch(proxy);
    this.timeoutMs = timeoutMs;
  }

  async start() {}

  async close() {}

  async fetchUserTimeline({ targetHandle, sinceId = null, limit = 20 }) {
    let html;
    try {
      const resp = await this.fetch(`https://x.com/${targetHandle}`, {
        headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "follow",
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      html = await resp.text();
    } catch (e) {
      throw new FetchError(
        `x_ssr failed to fetch @${targetHandle} page: ${e.name}: ${e.message}`,
      );
    }

    let tweets = extractTweetsFromHtml(html, targetHandle);
    if (!tweets.length) {
      throw new FetchError(
        `x_ssr could not parse tweets from @${targetHandle} page ` +
          "(page structure may have changed)",
      );
    }
    if (sinceId && sinceId !== "0") {
      tweets = tweets.filter((t) => Number(t.tweet_id) > Number(sinceId));
    }
    return tweets.slice(0, limit);
  }

  async fetchTweet(tweetId) {
    let html;
    try {
      const resp = await this.fetch(`https://x.com/i/status/${tweetId}`, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "follow",
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      html = await resp.text();
    } catch (e) {
      throw new FetchError(
        `x_ssr failed to fetch tweet ${tweetId} page: ${e.name}: ${e.message}`,
      );
    }
    const tweets = extractTweetsFromHtml(html);
    return tweets.find((t) => t.tweet_id === tweetId) ?? tweets[0] ?? null;
  }
}
