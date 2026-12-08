<div align="center">

# Mandrake

**Forward posts from Twitter accounts to a Discord channel**

[![License](https://img.shields.io/badge/License-CC%20BY--SA%204.0-B96C00?style=flat-square)](LICENSE)
[![Node](https://img.shields.io/badge/Node-22.13%2B-2F1B15?style=flat-square)](#requirements)

</div>

Mandrake checks one or more Twitter accounts on a schedule and sends new posts to a Discord channel. It can attach post media, filters posts according to your rules, and stores delivery state in SQLite so it can avoid duplicates and retry failures. Each account is tracked independently, so new posts from any followed account are forwarded; each account's history starts from its first check (no backfill).

It does not translate posts and does not use the paid Twitter API. Twitter fetching uses unofficial/public sources (Nitter RSS, Twitter server-rendered pages, and FxTwitter), which can change or become unavailable.

## Requirements

- Node.js **22.13 or newer** and npm
- A Discord bot added to the server and allowed to post in the destination channel
- Outbound internet access to Discord and at least one configured Twitter-fetching backend

## Set up and run

Run these commands from the repository folder:

```sh
npm install
node main.js init
```

`init` creates `config.yaml` and `.env` from the example templates if they do not already exist. It also creates the `data/` runtime folders. It will not overwrite existing config or environment files.

### 1. Create a Discord bot

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application and add a bot.
2. Copy the bot token from the **Bot** page. Keep it private.
3. Invite the bot to your server using OAuth2 URL Generator. Grant it **View Channel**, **Send Messages**, and **Attach Files** in the destination channel.
4. Turn on Developer Mode in Discord. Right-click the destination channel and choose **Copy Channel ID**.
5. Put the token and channel ID in the generated `.env`:

   ```dotenv
   DISCORD_BOT_TOKEN=your_bot_token
   DISCORD_CHANNEL_ID=your_channel_id
   ```

Do not post the token publicly or commit `.env`. The repository ignores `.env`, `config.yaml`, and `data/`.

### 2. Choose the accounts and review settings

Open `config.yaml` and set the accounts to follow. Use handles without `@`. List several accounts to watch them all in one shared Discord channel:

```yaml
target:
  handles:
    - "account_to_follow"
    - "another_account"
    - "a_third_account"
```

A single account still works with the legacy form `target.handle: "account_to_follow"` (or `handles` with one entry); `target.handles` takes precedence when both are set. Handles are matched case-insensitively and duplicates are ignored.

The generated config already uses `${DISCORD_BOT_TOKEN}` and `${DISCORD_CHANNEL_ID}` to read the values from `.env`. You can instead put the channel ID in `discord.channel_id` in `config.yaml`; keep the bot token in `.env`.

The main settings to review are:

| Setting | What to change |
| --- | --- |
| `target.handles` | Twitter accounts to follow, without `@`; one or more |
| `target.handle` | Legacy single-account form; used when `target.handles` is not set |
| `twitter.backend_order` | Fetcher fallback order: `nitter`, `x_ssr`, and `fxtwitter` |
| `twitter.nitter_base_url` | Nitter instance used when `nitter` is enabled |
| `twitter.proxy` | Optional HTTP(S) proxy for Twitter fetching if direct access fails |
| `filter.skip_retweets`, `skip_replies`, `skip_quotes` | Set to `true` to ignore those post types |
| `filter.keyword_blacklist` | Text to exclude; use `re:...` for a regular-expression pattern |
| `filter.max_images` | Maximum number of images attached to a post |
| `filter.max_video_mb`, `max_video_s` | Video size and duration limits |
| `discord.max_upload_mb` | Per-file upload limit; this must fit the server's Discord upload limit |
| `discord.publish_gap_seconds`, `max_publish_per_round` | Posting delay and per-poll posting cap |
| `poll.interval_seconds` | Time between polling rounds (default: 600 seconds) |
| `paths.data_dir` | Where the SQLite state, logs, and temporary files are stored |

See [`config.example.yaml`](config.example.yaml) for all settings and their defaults. Values in environment variables override matching config values. Common overrides are listed in [`.env.example`](.env.example); for example, `TARGET_HANDLES`, `TARGET_HANDLE`, `DISCORD_CHANNEL_ID`, and `POLL_INTERVAL_SECONDS`. `TARGET_HANDLES` is a comma-separated list of accounts; `TARGET_HANDLE` is a single account (a comma-separated list also works). `TARGET_HANDLES` wins if both are set.

### 3. Check the setup and do a dry run

```sh
node main.js doctor
node main.js once --dry-run
```

`doctor` checks that the config loads and, when credentials are set, verifies the bot and destination channel with Discord. A dry run prints what would be sent without posting.

**The first timeline check for each account only establishes a starting point; it does not backfill old posts.** This applies to dry runs too. After that initial check, Mandrake processes newer posts. To manually process one post, use `node main.js once --tweet-id ID`; add `--force` to skip filters for that post.

### 4. Start continuous polling

```sh
node main.js run
```

Or use `npm start`, which runs the same continuous poller. Leave the process running; stop it with **Ctrl+C**. By default Mandrake polls about every 10 minutes, with a small random variation. It sends at most five posts per round and waits two seconds between successful sends; these limits can be changed in `config.yaml`.

## Commands

| Command | Purpose |
| --- | --- |
| `node main.js init` | Create missing config files and runtime directories |
| `node main.js doctor` | Check config, Discord access, and local state |
| `node main.js once --dry-run` | Run one round without sending to Discord |
| `node main.js once` | Run one round and send eligible new posts |
| `node main.js once --tweet-id ID` | Fetch and process a specific post |
| `node main.js once --tweet-id ID --force` | Process a specific post while bypassing filters |
| `node main.js run` | Poll continuously |
| `node main.js --help` | Show available options |

Add `--config PATH` to use a config file other than `./config.yaml`. `node main.js` with no command also starts continuous polling.

## Running on a server

Run Mandrake as a long-lived worker; it needs outbound network access but does not listen for inbound connections or keep a Discord gateway presence online. Install dependencies, provide `config.yaml` and `.env` (or equivalent environment variables), then use `node main.js run` as the service's start command.

Keep the configured `paths.data_dir` on persistent storage. It contains `state.db`, which tracks per-account polling cursors, processed posts, and retries. If that state is lost, the bot will establish new starting points rather than replay the accounts' history. Keep `.env` and the bot token private on the host as well.

## What gets posted

Each post is sent as a short link to the original post and author. Twitter links are rewritten to `fixupx.com` for Discord embeds; downloaded media is attached as regular Discord files. Posts are forwarded as-is, with no translation.

## Tests

```sh
npm test
```

## License

Released under [CC BY-SA 4.0](LICENSE). Attribution is required, and derivative works must be shared under the same license. Third-party dependencies and referenced materials remain under their respective licenses.
