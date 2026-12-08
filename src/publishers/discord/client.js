// Discord REST client (Bot token): send messages, read channels, handle 429 rate limits.
import fs from "node:fs";
import path from "node:path";

import { createFetch } from "../../http.js";
import { logger } from "../../logger.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class DiscordApiError extends Error {
  constructor(status, message, code = null) {
    super(`Discord API ${status}: ${message}`);
    this.status = status;
    this.code = code;
  }
}

export class DiscordClient {
  constructor(
    token,
    {
      apiBase = "https://discord.com/api/v10",
      proxy = "",
      timeoutMs = 60000,
      maxAttempts = 5,
      fetchImpl = null,
    } = {},
  ) {
    this.apiBase = apiBase.replace(/\/+$/, "");
    this.token = token;
    this.maxAttempts = maxAttempts;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl ?? createFetch(proxy);
  }

  async close() {}

  headers() {
    return {
      Authorization: `Bot ${this.token}`,
      "User-Agent": "DiscordBot (https://github.com/mandrake, 0.4.0)",
    };
  }

  // ---- reads ----

  getMe() {
    return this.request("GET", "/users/@me");
  }

  getChannel(channelId) {
    return this.request("GET", `/channels/${channelId}`);
  }

  // ---- writes ----

  async sendMessage(channelId, payload, files = []) {
    if (!files.length) {
      return this.request("POST", `/channels/${channelId}/messages`, {
        json: payload,
      });
    }
    return this.request("POST", `/channels/${channelId}/messages`, {
      makeBody: async () => {
        const form = new FormData();
        form.append("payload_json", JSON.stringify(payload));
        for (const [i, file] of files.entries()) {
          let blob;
          if (typeof fs.openAsBlob === "function") {
            blob = await fs.openAsBlob(file);
          } else {
            blob = new Blob([fs.readFileSync(file)]);
          }
          form.append(`files[${i}]`, blob, path.basename(file));
        }
        return { body: form };
      },
    });
  }

  // ---- internals ----

  async request(method, path, { json, makeBody } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      const headers = this.headers();
      const init = {
        method,
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      };
      if (json !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(json);
      } else if (makeBody) {
        Object.assign(init, await makeBody());
      }

      let resp;
      try {
        resp = await this.fetch(`${this.apiBase}${path}`, init);
      } catch (e) {
        lastError = e;
        logger.warn(
          `Discord request network error (${attempt}/${this.maxAttempts}): ${e.message}`,
        );
        await sleep(Math.min(2 ** attempt * 1000, 16000));
        continue;
      }

      if (resp.status === 429) {
        const wait = await retryAfter(resp);
        logger.warn(`Discord 429 rate limited, retrying in ${wait.toFixed(1)}s`);
        await sleep(wait * 1000);
        lastError = new DiscordApiError(429, "rate limited");
        continue;
      }
      if (resp.status >= 500) {
        lastError = new DiscordApiError(resp.status, (await resp.text()).slice(0, 200));
        await sleep(Math.min(2 ** attempt * 1000, 16000));
        continue;
      }
      if (resp.status >= 400) {
        throw await errorFrom(resp);
      }

      const text = await resp.text();
      return text ? JSON.parse(text) : {};
    }
    throw new DiscordApiError(
      0,
      `request retries exhausted (${this.maxAttempts}): ${lastError?.message}`,
    );
  }
}

async function retryAfter(resp) {
  const raw = await resp.text();
  try {
    const body = JSON.parse(raw);
    if (typeof body.retry_after === "number") {
      return Math.min(Math.max(body.retry_after, 0), 120);
    }
  } catch {
    // fall through to the header
  }
  const header = Number(resp.headers.get("retry-after") ?? 5);
  return Number.isFinite(header) ? Math.min(Math.max(header, 0), 120) : 5;
}

async function errorFrom(resp) {
  const raw = await resp.text();
  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    // not JSON
  }
  const message = String(body.message ?? raw ?? resp.statusText);
  return new DiscordApiError(
    resp.status,
    message.slice(0, 500),
    typeof body.code === "number" ? body.code : null,
  );
}
