import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const outdir = resolve(root, "build", "worker");
await mkdir(outdir, { recursive: true });
const result = await build({
  absWorkingDir: root, entryPoints: ["worker/index.ts"], outdir,
  bundle: true, splitting: true, format: "esm", platform: "node", target: "node22",
  packages: "external", outExtension: { ".js": ".mjs" },
  chunkNames: "chunks/[name]-[hash]", metafile: true,
  // Preserve real package directories: Playwright and sharp need their assets,
  // native binaries, and package-relative imports in the runtime node_modules.
  plugins: [{ name: "worker-server-boundary", setup(builder) {
    builder.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "worker-server-boundary" }));
    builder.onLoad({ filter: /.*/, namespace: "worker-server-boundary" }, () => ({ contents: "", loader: "js" }));
  } }],
});
await writeFile(resolve(outdir, "metafile.json"), JSON.stringify(result.metafile, null, 2));
console.log("Worker built at build/worker/index.mjs; retain production node_modules beside build/.");
