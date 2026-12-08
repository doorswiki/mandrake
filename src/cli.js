// CLI entry point: init / doctor / once / run.
import fs from "node:fs";
import path from "node:path";

import {
  ConfigError,
  ensureRuntimeDirs,
  loadConfig,
  resolveTargetHandles,
} from "./config.js";
import { logger, setupLogging } from "./logger.js";

export const VERSION = "0.4.0";
const COMMANDS = new Set(["init", "doctor", "once", "run"]);

function printHelp() {
  console.log(`Usage: mandrake <command> [options]

Commands:
  init      create the config.yaml/.env/data skeleton
  doctor    check environment and credentials
  once      run one sync round (fetch -> filter -> send)
  run       poll continuously

Options:
  --config PATH   config file path (default: ./config.yaml)
  --tweet-id ID   process only this tweet (once)
  --force         skip content filters (once)
  --dry-run       do not send to Discord, print the payload
  -h, --help      show this help
  --version       show the version`);
}

function parseArgs(argv) {
  const opts = {
    command: null,
    config: null,
    tweetId: null,
    force: false,
    dryRun: false,
    help: false,
    version: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--config") opts.config = argv[++i];
    else if (arg === "--tweet-id") opts.tweetId = argv[++i];
    else if (arg === "--force") opts.force = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--version") opts.version = true;
    else if (!arg.startsWith("-")) {
      if (!opts.command) opts.command = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(e.message);
    printHelp();
    return 2;
  }

  if (opts.version) {
    console.log(`mandrake ${VERSION}`);
    return 0;
  }
  if (opts.help) {
    printHelp();
    return 0;
  }
  if (!opts.command) {
    printHelp();
    return 2;
  }
  if (!COMMANDS.has(opts.command)) {
    console.error(`Unknown command: ${opts.command}`);
    printHelp();
    return 2;
  }
  if (opts.command === "init") return cmdInit(opts);

  let cfg;
  try {
    cfg = loadConfig(opts.config);
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`Config error: ${e.message}`);
      return 2;
    }
    throw e;
  }
  ensureRuntimeDirs(cfg);
  setupLogging(cfg.logsDir);

  if (opts.command === "doctor") return cmdDoctor(cfg);
  if (opts.command === "once") return cmdOnce(cfg, opts);
  if (opts.command === "run") return cmdRun(cfg, opts);
  return 1;
}

// ---- init (no config needed) ----

function cmdInit(opts) {
  const root = opts.config
    ? path.dirname(path.resolve(opts.config))
    : process.cwd();
  const created = [];
  for (const [src, dst] of [
    ["config.example.yaml", "config.yaml"],
    [".env.example", ".env"],
  ]) {
    const s = path.join(root, src);
    const d = path.join(root, dst);
    if (fs.existsSync(d)) {
      console.log(`Skipped (exists): ${d}`);
    } else if (!fs.existsSync(s)) {
      console.log(`Missing template: ${s}`);
    } else {
      fs.copyFileSync(s, d);
      created.push(d);
      console.log(`Created: ${d}`);
    }
  }
  for (const dir of ["data", "data/cookies", "data/tmp", "data/logs"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  console.log(`\nData directory ready: ${path.join(root, "data")}`);
  if (created.length) {
    console.log(
      "Edit config.yaml (target accounts, Discord channel) and .env " +
        "(DISCORD_BOT_TOKEN), then run `node main.js doctor`",
    );
  }
  return 0;
}

// ---- doctor ----

async function cmdDoctor(cfg) {
  const accounts = resolveTargetHandles(cfg.target);
  const accountList =
    accounts.map((h) => `@${h}`).join(", ") || "(no accounts)";
  console.log(`-- Mandrake doctor (accounts: ${accountList}) --`);
  let ok = true;

  console.log(
    `[${accounts.length ? "OK" : "FAIL"}] Config loaded ` +
      `(data directory ${cfg.dataDir})`,
  );

  const { DiscordApiError, DiscordClient } = await import(
    "./publishers/discord/client.js"
  );
  if (!cfg.discord.token) {
    console.log("[WARN] DISCORD_BOT_TOKEN is not set; fill it in .env");
  } else {
    const client = new DiscordClient(cfg.discord.token, {
      apiBase: cfg.discord.api_base,
      proxy: cfg.discord.proxy,
    });
    try {
      const me = await client.getMe();
      console.log(`[OK] Discord bot: ${me.username ?? "?"} (id=${me.id ?? "?"})`);
      if (cfg.discord.channel_id) {
        const ch = await client.getChannel(cfg.discord.channel_id);
        console.log(
          `[OK] Target channel: #${ch.name ?? "?"} ` +
            `(id=${ch.id ?? "?"}, type=${ch.type ?? "?"})`,
        );
      } else {
        console.log("[WARN] discord.channel_id is empty; cannot send messages");
      }
    } catch (e) {
      if (e instanceof DiscordApiError) {
        ok = false;
        console.log(`[FAIL] Discord connection failed: ${e.message}`);
      } else {
        throw e;
      }
    }
  }

  const { StateStore } = await import("./state/store.js");
  const { WATERMARK_KEY, watermarkKeyFor } = await import("./scheduler.js");
  const store = new StateStore(cfg.dbPath);
  const counts = store.counts();
  const watermarks = accounts.map((handle) => {
    const perAccount = store.getMeta(watermarkKeyFor(handle));
    const legacy =
      accounts.length === 1 ? store.getMeta(WATERMARK_KEY) : null;
    return `@${handle}=${perAccount ?? legacy ?? "not set"}`;
  });
  store.close();
  console.log(
    `[OK] State store ${path.basename(cfg.dbPath)}: ` +
      `${Object.keys(counts).length ? JSON.stringify(counts) : "empty"} ` +
      `watermarks=${watermarks.length ? watermarks.join(", ") : "not set"}`,
  );

  console.log(`\nResult: ${ok ? "all good" : "issues need fixing"}`);
  return ok ? 0 : 1;
}

// ---- once / run ----

async function cmdOnce(cfg, opts) {
  const { FetchError } = await import("./fetchers/base.js");
  const { DiscordCredentialsMissing } = await import(
    "./publishers/discord/publisher.js"
  );
  const { runOnce } = await import("./scheduler.js");

  let stats;
  try {
    stats = await runOnce(cfg, {
      dryRun: opts.dryRun,
      tweetId: opts.tweetId,
      force: opts.force,
    });
  } catch (e) {
    if (e instanceof FetchError || e instanceof DiscordCredentialsMissing) {
      console.log(`Run failed: ${e.message}`);
      console.log(
        "Hint: check DISCORD_BOT_TOKEN in .env and discord.channel_id in " +
          "config.yaml, or set twitter.proxy; add --dry-run for local debugging",
      );
      return 1;
    }
    throw e;
  }
  console.log(
    `Round done: fetched ${stats.fetched} published ${stats.published} ` +
      `filtered ${stats.filtered} failed ${stats.failed} ` +
      `deferred ${stats.deferred}`,
  );
  for (const note of stats.notes) console.log(`  - ${note}`);
  return 0;
}

async function cmdRun(cfg, opts) {
  const { runForever } = await import("./scheduler.js");
  await runForever(cfg, { dryRun: opts.dryRun });
  return 0;
}
