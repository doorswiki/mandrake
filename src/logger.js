// Logging: console (stderr) + size-rotated file log.
import fs from "node:fs";
import path from "node:path";

const LEVELS = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 };
const MAX_BYTES = 10 * 1024 * 1024;
const KEEP = 7;

let minLevel = LEVELS.INFO;
let filePath = null;

export function setupLogging(logsDir, level = "INFO") {
  fs.mkdirSync(logsDir, { recursive: true });
  filePath = path.join(logsDir, "mandrake.log");
  minLevel = LEVELS[String(level).toUpperCase()] ?? LEVELS.INFO;
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
const shortTime = (d) =>
  `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const fullTime = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
  `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

function rotateIfNeeded() {
  if (!filePath) return;
  let size;
  try {
    size = fs.statSync(filePath).size;
  } catch {
    return;
  }
  if (size < MAX_BYTES) return;
  for (let i = KEEP - 1; i >= 1; i--) {
    const from = `${filePath}.${i}`;
    if (fs.existsSync(from)) fs.renameSync(from, `${filePath}.${i + 1}`);
  }
  fs.renameSync(filePath, `${filePath}.1`);
}

function write(level, message) {
  if ((LEVELS[level] ?? 20) < minLevel) return;
  const now = new Date();
  // stderr keeps stdout clean for dry-run payload output
  console.error(`${shortTime(now)} | ${level.padEnd(7)} | ${message}`);
  if (!filePath) return;
  try {
    rotateIfNeeded();
    fs.appendFileSync(
      filePath,
      `${fullTime(now)} | ${level.padEnd(7)} | ${message}\n`,
      "utf8",
    );
  } catch {
    // Logging must never crash the bot
  }
}

export const logger = {
  debug: (m) => write("DEBUG", m),
  info: (m) => write("INFO", m),
  warn: (m) => write("WARN", m),
  error: (m) => write("ERROR", m),
};
