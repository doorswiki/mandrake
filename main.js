#!/usr/bin/env node
// Universal entrypoint for hosting platforms: `node main.js` == `node main.js run`.
// Explicit commands and flags are forwarded, e.g. `node main.js once --dry-run`.
import { main } from "./src/cli.js";

const COMMANDS = new Set(["init", "doctor", "once", "run"]);
const args = process.argv.slice(2);
const hasCommand = args.some((arg) => COMMANDS.has(arg));

process.exitCode = await main(hasCommand ? args : ["run", ...args]);
