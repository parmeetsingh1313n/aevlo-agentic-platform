/* eslint-disable @typescript-eslint/no-require-imports -- Node development preloader */
const { existsSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");

function readSettings(filename) {
  if (!existsSync(filename)) return new Map();
  const settings = new Map();
  const source = readFileSync(filename, "utf8");
  for (const match of source.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=([^\r\n]*)/gm)) {
    let value = match[2].trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const closingQuote = value.indexOf(value[0], 1);
      if (closingQuote !== -1) value = value.slice(1, closingQuote);
    } else {
      value = value.split("#", 1)[0].trim();
    }
    settings.set(match[1], value);
  }
  return settings;
}

// Only development needs to recover from inherited scaffold placeholders.
// Keep real shell overrides and the normal production/test environment order.
if (process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test") {
  const directory = process.cwd();
  const examples = readSettings(resolve(directory, ".env.example"));
  const configuredKeys = new Set();
  for (const filename of [".env.development.local", ".env.local", ".env.development", ".env"]) {
    for (const key of readSettings(resolve(directory, filename)).keys()) configuredKeys.add(key);
  }

  for (const [key, placeholder] of examples) {
    if (key !== "NODE_ENV" && placeholder && configuredKeys.has(key) && process.env[key] === placeholder) {
      delete process.env[key];
    }
  }
  if (configuredKeys.has("NEXTAUTH_SECRET") && process.env.NEXTAUTH_SECRET === "default-development-secret-change-in-env") {
    delete process.env.NEXTAUTH_SECRET;
  }

  process.env.NODE_ENV = "development";
  delete process.env.__NEXT_PROCESSED_ENV;
  // Let Next.js handle file precedence, quoting, and variable expansion.
  require("@next/env").loadEnvConfig(directory, true, undefined, true);
}
