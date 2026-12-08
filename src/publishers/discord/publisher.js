// DiscordPublisher: tweet -> one-line message + media attachments -> target channel.
import fs from "node:fs";

import { logger } from "../../logger.js";
import { DiscordApiError, DiscordClient } from "./client.js";
import { buildTweetMessage } from "./message.js";

export const MAX_ATTACHMENTS = 10; // Discord allows at most 10 attachments per message
const TEXT_CHANNEL_TYPES = new Set([0, 5]); // GUILD_TEXT / GUILD_ANNOUNCEMENT

export class DiscordCredentialsMissing extends Error {}

export class DiscordPublisher {
  constructor(client, cfg) {
    this.client = client;
    this.cfg = cfg;
    this.maxUploadBytes = cfg.discord.max_upload_mb * 1024 * 1024;
  }

  static async create(cfg) {
    if (!cfg.discord.token) {
      throw new DiscordCredentialsMissing(
        "Missing Discord bot token: set DISCORD_BOT_TOKEN in .env",
      );
    }
    if (!cfg.discord.channel_id) {
      throw new DiscordCredentialsMissing(
        "Missing discord.channel_id: set the target channel ID in config.yaml",
      );
    }

    const client = new DiscordClient(cfg.discord.token, {
      apiBase: cfg.discord.api_base,
      proxy: cfg.discord.proxy,
    });
    let me;
    let channel;
    try {
      me = await client.getMe();
      channel = await client.getChannel(cfg.discord.channel_id);
    } catch (e) {
      if (e instanceof DiscordApiError) {
        throw new DiscordCredentialsMissing(
          `Invalid Discord credentials or channel (${e.message}); ` +
            "check token and channel_id",
        );
      }
      throw e;
    }

    const name = channel.name ?? "?";
    if (!TEXT_CHANNEL_TYPES.has(channel.type)) {
      logger.warn(
        `Channel #${name} has type ${channel.type}, not a regular text ` +
          "channel; sending may fail",
      );
    }
    logger.info(
      `Discord bot connected: ${me.username ?? "?"} -> #${name} ` +
        `(channel=${cfg.discord.channel_id})`,
    );
    return new DiscordPublisher(client, cfg);
  }

  async close() {
    await this.client.close();
  }

  // ---- Publisher protocol ----

  async publish(bundle) {
    const [files, dropped] = this.selectFiles(bundle.media_files);
    if (dropped) {
      logger.warn(
        `${dropped} media file(s) exceeded Discord's upload limit and were ` +
          `skipped (${bundle.tweet.tweet_id})`,
      );
    }

    const payload = buildTweetMessage(bundle.tweet);
    const message = await this.client.sendMessage(
      this.cfg.discord.channel_id,
      payload,
      files,
    );
    return {
      ok: true,
      kind: "message",
      message_id: message.id ? String(message.id) : null,
      channel_id: String(message.channel_id ?? this.cfg.discord.channel_id),
      error: null,
      dry_run_preview: null,
    };
  }

  selectFiles(paths) {
    // Apply the size and attachment-count limits; returns [kept, dropped].
    const kept = [];
    let dropped = 0;
    for (const p of paths) {
      if (kept.length >= MAX_ATTACHMENTS) {
        dropped += 1;
        continue;
      }
      let stat;
      try {
        stat = fs.statSync(p);
      } catch {
        dropped += 1;
        continue;
      }
      if (stat.size === 0 || stat.size > this.maxUploadBytes) {
        dropped += 1;
        continue;
      }
      kept.push(p);
    }
    return [kept, dropped];
  }
}
