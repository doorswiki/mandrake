// FxTwitter public API backend: unauthenticated single-tweet lookup (no timeline).
import { createFetch } from "../http.js";
import { FetchError } from "./base.js";

const API = "https://api.fxtwitter.com/2/status/{tweet_id}";

export class FxTwitterFetcher {
  name = "fxtwitter";
  supportsTimeline = false; // the public API only supports single lookups

  constructor({ proxy = "", timeoutMs = 20000 } = {}) {
    this.fetch = createFetch(proxy);
    this.timeoutMs = timeoutMs;
  }

  async start() {}

  async close() {}

  async fetchUserTimeline() {
    throw new FetchError("fxtwitter does not support timelines (single lookup only)");
  }

  async fetchTweet(tweetId) {
    let data;
    try {
      const resp = await this.fetch(API.replace("{tweet_id}", tweetId), {
        headers: { "User-Agent": "Mandrake/0.4 (sync bot)" },
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "follow",
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      data = await resp.json();
    } catch (e) {
      throw new FetchError(
        `fxtwitter lookup failed ${tweetId}: ${e.name}: ${e.message}`,
      );
    }
    if (data.code !== 200) {
      throw new FetchError(
        `fxtwitter returned code=${data.code} msg=${data.message}`,
      );
    }
    return this.normalize(data.status ?? {});
  }

  normalize(s) {
    const author = s.author ?? {};
    const handle = author.screen_name ?? "";
    const tweetId = String(s.id);
    let createdAt = new Date();
    if (s.created_at) {
      const parsed = new Date(s.created_at);
      if (!Number.isNaN(parsed.getTime())) createdAt = parsed;
    }

    const media = s.media ?? {};
    const assets = [];
    for (const photo of media.photos ?? []) {
      assets.push({
        kind: "photo",
        url: photo.url ?? "",
        width: photo.width ?? null,
        height: photo.height ?? null,
      });
    }
    for (const video of media.videos ?? []) {
      assets.push({
        kind: video.type === "gif" ? "gif" : "video",
        url: video.url ?? "",
        thumbnail_url: video.thumbnail_url ?? null,
        width: video.width ?? null,
        height: video.height ?? null,
        duration_s: video.duration ?? null,
        bitrate: video.bitrate ?? null,
      });
    }

    return {
      tweet_id: tweetId,
      author_handle: handle,
      author_id: String(author.id ?? ""),
      text: s.text ?? "",
      lang: s.lang ?? null,
      created_at: createdAt,
      url:
        s.url ??
        (handle
          ? `https://x.com/${handle}/status/${tweetId}`
          : `https://x.com/i/status/${tweetId}`),
      is_retweet: Boolean(s.retweeted || s.retweet),
      is_reply: Boolean(s.replying_to),
      is_quote: Boolean(s.quote),
      media: assets,
      url_entities: {},
      source_fetcher: this.name,
    };
  }
}
