import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const local = resolve("build/tools/uv/bin", process.platform === "win32" ? "uv.exe" : "uv");
const child = spawn(existsSync(local) ? local : "uv", process.argv.slice(2), {
  cwd: resolve("services/ai"), stdio: "inherit", windowsHide: true,
});
child.once("error", () => {
  console.error("Could not start uv. Install uv and run npm run ai:setup.");
  process.exitCode = 1;
});
child.once("exit", code => { process.exitCode = code ?? 1; });
