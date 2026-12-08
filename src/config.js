// Config loading: config.yaml (${ENV_VAR} expansion) + .env + env overrides.
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import YAML from "yaml";

export class ConfigError extends Error {}

const DEFAULTS = {
  target: { handle: "", handles: [] },
  twitter: {
    backend_order: ["x_ssr", "fxtwitter"],
    proxy: "",
    page_size: 20,
    nitter_base_url: "",
  },
  filter: {
    skip_retweets: false,
    skip_replies: false,
    skip_quotes: false,
    keyword_blacklist: [],
    max_images: 9,
    max_video_mb: 512,
    max_video_s: 1800,
  },
  discord: {
    token: "",
    channel_id: "",
    dry_run: false,
    proxy: "",
    api_base: "https://discord.com/api/v10",
    publish_gap_seconds: 2,
    max_publish_per_round: 5,
    max_upload_mb: 25,
  },
  poll: { interval_seconds: 600, max_attempts: 3 },
  paths: { data_dir: "data" },
};

const ENV_PAT = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const isPlainObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// ---- target accounts ----

// Normalize one account name: trim, drop a leading "@", keep original case.
export function normalizeHandleName(value) {
  return String(value ?? "")
    .trim()
    .replace(/^@+/, "")
    .trim();
}

function splitHandles(value) {
  // Accept a list, or a single / comma-separated string, of account names.
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.flatMap((v) => splitHandles(v));
  return String(value)
    .split(",")
    .map(normalizeHandleName)
    .filter(Boolean);
}

// Resolve every X account to follow from a `target` mapping.
// `target.handles` (list) wins; legacy `target.handle` (single or list) is the
// fallback. Accounts are de-duplicated case-insensitively (X handles are).
export function resolveTargetHandles(target = {}) {
  if (!isPlainObject(target)) return [];
  const explicit = splitHandles(target.handles);
  const legacy = splitHandles(target.handle);
  const pool = explicit.length ? explicit : legacy;
  const seen = new Set();
  const out = [];
  for (const handle of pool) {
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(handle);
  }
  return out;
}

export function deepMerge(base, extra) {
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (isPlainObject(value) && isPlainObject(base[key])) {
      deepMerge(base[key], value);
    } else {
      base[key] = value;
    }
  }
  return base;
}

function expandEnv(value) {
  if (typeof value === "string") {
    return value.replace(ENV_PAT, (_, name) => process.env[name] ?? "");
  }
  if (Array.isArray(value)) return value.map(expandEnv);
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = expandEnv(v);
    return out;
  }
  return value;
}

function setPath(obj, keys, value) {
  let node = obj;
  for (const key of keys.slice(0, -1)) {
    if (!isPlainObject(node[key])) node[key] = {};
    node = node[key];
  }
  node[keys.at(-1)] = value;
}

function envConfigJson() {
  const raw = (process.env.BX_CONFIG_JSON ?? "").trim();
  if (!raw) return {};
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new ConfigError(`BX_CONFIG_JSON is not valid JSON: ${e.message}`);
  }
  if (!isPlainObject(data)) {
    throw new ConfigError("BX_CONFIG_JSON must be a JSON object");
  }
  return data;
}

function applyEnvOverrides(raw) {
  const simple = [
    ["DISCORD_BOT_TOKEN", ["discord", "token"], String],
    ["DISCORD_CHANNEL_ID", ["discord", "channel_id"], String],
    ["DISCORD_PROXY", ["discord", "proxy"], String],
    ["TWITTER_PROXY", ["twitter", "proxy"], String],
    ["NITTER_BASE_URL", ["twitter", "nitter_base_url"], String],
    ["POLL_INTERVAL_SECONDS", ["poll", "interval_seconds"], Number],
    ["DATA_DIR", ["paths", "data_dir"], String],
  ];
  for (const [envName, keys, cast] of simple) {
    const value = (process.env[envName] ?? "").trim();
    if (!value) continue;
    const castValue = cast(value);
    if (cast === Number && Number.isNaN(castValue)) {
      throw new ConfigError(`${envName} has an invalid value ${JSON.stringify(value)}`);
    }
    setPath(raw, keys, castValue);
  }

  // Target accounts: TARGET_HANDLES (comma-separated) or legacy TARGET_HANDLE
  // (single account, or comma-separated list). TARGET_HANDLES wins if both are
  // set. Either one replaces accounts from config.yaml.
  const targetHandle = (process.env.TARGET_HANDLE ?? "").trim();
  const targetHandles = (process.env.TARGET_HANDLES ?? "").trim();
  if (targetHandles) {
    setPath(raw, ["target", "handles"], splitHandles(targetHandles));
  } else if (targetHandle) {
    setPath(raw, ["target", "handle"], targetHandle);
    if (isPlainObject(raw.target)) delete raw.target.handles;
  }

  const order = (process.env.TWITTER_BACKEND_ORDER ?? "").trim();
  if (order) {
    setPath(
      raw,
      ["twitter", "backend_order"],
      order.split(",").map((p) => p.trim()).filter(Boolean),
    );
  }

  const dry = (process.env.DRY_RUN ?? "").trim().toLowerCase();
  if (dry) {
    setPath(raw, ["discord", "dry_run"], ["1", "true", "yes", "on"].includes(dry));
  }
  return raw;
}

function loadDotenv() {
  const file = path.resolve(".env");
  if (!fs.existsSync(file)) return;
  try {
    const parsed = parseEnv(fs.readFileSync(file, "utf8"));
    for (const [key, value] of Object.entries(parsed)) {
      // Real environment variables win over .env
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // Malformed .env: ignore it, the platform env vars still work
  }
}

export function loadConfig(configPath = null) {
  loadDotenv();
  const file = path.resolve(configPath ?? process.env.BX_CONFIG ?? "config.yaml");

  let raw = {};
  if (fs.existsSync(file)) {
    try {
      raw = YAML.parse(fs.readFileSync(file, "utf8")) ?? {};
    } catch (e) {
      throw new ConfigError(`Failed to parse ${file}: ${e.message}`);
    }
    if (!isPlainObject(raw)) {
      throw new ConfigError(`${file} must contain a YAML mapping`);
    }
  } else if (configPath) {
    throw new ConfigError(`Config file not found: ${file}`);
  }

  raw = deepMerge(raw, envConfigJson());
  raw = applyEnvOverrides(raw);
  raw = expandEnv(raw);

  const cfg = deepMerge(structuredClone(DEFAULTS), raw);

  const targets = resolveTargetHandles(isPlainObject(cfg.target) ? cfg.target : {});
  if (!targets.length) {
    throw new ConfigError(
      "target.handle is required (or target.handles for multiple accounts)\n" +
        "Hint: set target.handles in config.yaml (list of X accounts), " +
        "or TARGET_HANDLES / TARGET_HANDLE in the environment.",
    );
  }
  cfg.target = {
    ...(isPlainObject(cfg.target) ? cfg.target : {}),
    handles: targets,
    handle: targets[0], // legacy single-account alias (first account)
  };

  const projectRoot = path.dirname(file);
  const dataDir = path.resolve(projectRoot, cfg.paths.data_dir);
  return {
    ...cfg,
    projectRoot,
    dataDir,
    cookiesDir: path.join(dataDir, "cookies"),
    tmpDir: path.join(dataDir, "tmp"),
    logsDir: path.join(dataDir, "logs"),
    dbPath: path.join(dataDir, "state.db"),
    xCookiesPath: path.join(dataDir, "cookies", "x_cookies.json"),
  };
}

export function ensureRuntimeDirs(cfg) {
  for (const dir of [cfg.dataDir, cfg.cookiesDir, cfg.tmpDir, cfg.logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
