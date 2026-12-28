import assert from "node:assert/strict";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const build = fileURLToPath(new URL("../.next/", import.meta.url));

test("deployed API routes can load Playwright's browser registry on startup", {
  skip: !existsSync(resolve(build, "BUILD_ID")) && "Run npm run build to generate production traces",
}, () => {
  const api = resolve(build, "server/app/api");
  const traces = globSync("**/route.js.nft.json", { cwd: api });
  assert.ok(traces.some((file) => resolve(api, file) === resolve(api, "inngest/route.js.nft.json")));
  const missing = [];
  for (const name of traces) {
    const trace = resolve(api, name);
    const { files } = JSON.parse(readFileSync(trace, "utf8"));
    const paths = new Set(files.map((file) => resolve(dirname(trace), file)));
    for (const file of paths) {
      if (/[\\/]playwright-core[\\/]lib[\\/]coreBundle\.js$/.test(file) &&
          !paths.has(resolve(dirname(file), "../browsers.json"))) {
        missing.push(name);
      }
    }
  }
  assert.deepEqual(missing, [], "Playwright needs browsers.json beside its lib directory in each deployment");
});
