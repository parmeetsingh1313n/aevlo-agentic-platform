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
  packages: "external", alias: { "@": root }, outExtension: { ".js": ".mjs" },
  chunkNames: "chunks/[name]-[hash]", metafile: true,
  // Preserve real package directories: Playwright and sharp need their assets,
  // native binaries, and package-relative imports in the runtime node_modules.
  plugins: [{ name: "worker-server-boundary", setup(builder) {
    builder.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "worker-server-boundary" }));
    builder.onLoad({ filter: /.*/, namespace: "worker-server-boundary" }, () => ({ contents: "", loader: "js" }));
  } }],
});
// Local aliases must never be treated as runtime npm packages. In particular,
// a jobs-disabled smoke test won't import a missing registration chunk.
for (const [file, output] of Object.entries(result.metafile.outputs)) {
  for (const dependency of output.imports) {
    if (dependency.external && dependency.path.startsWith("@/")) {
      throw new Error(`Unresolved worker source ${dependency.path} in ${file}. Check the Docker build context.`);
    }
  }
}
await writeFile(resolve(outdir, "metafile.json"), JSON.stringify(result.metafile, null, 2));
console.log("Worker built at build/worker/index.mjs; retain production node_modules beside build/.");
