import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), true);
if (!process.env.STEEL_API_KEY?.trim()) throw new Error("Configure STEEL_API_KEY before reconciling cloud browsers.");
const url = process.env.DATABASE_URL?.trim();
if (!url || /placeholder|your_password|your_database/.test(url)) throw new Error("Configure DATABASE_URL before reconciling cloud browsers.");

const outputDirectory = resolve(process.cwd(), ".superpowers", "browser-maintenance");
await mkdir(outputDirectory, { recursive: true });
const outfile = resolve(outputDirectory, "steel-runtime.mjs");
await build({
  stdin: { contents: 'export { reconcileSteelBrowserSessions } from "./lib/browser-runtime"; export { db } from "./db";', resolveDir: process.cwd(), loader: "ts" },
  outfile, bundle: true, format: "esm", platform: "node",
  packages: "external", logLevel: "silent",
  plugins: [{ name: "server-boundary", setup(builder) {
    builder.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "server-boundary" }));
    builder.onLoad({ filter: /.*/, namespace: "server-boundary" }, () => ({ contents: "", loader: "js" }));
  } }],
});
const { reconcileSteelBrowserSessions, db } = await import(pathToFileURL(outfile).href);
try {
  const result = await reconcileSteelBrowserSessions();
  console.log(JSON.stringify(result));
  if (result.failed) process.exitCode = 1;
} finally {
  // The runtime uses the app's shared connection. CLI invocations must release it.
  await db.$client.end();
}
