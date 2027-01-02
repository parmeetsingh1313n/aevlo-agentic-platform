import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

const cwd = resolve("services/ai");
const python = resolve(cwd, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

export async function startLocalAi({ smoke = false } = {}) {
  if (!existsSync(python)) throw new Error("Run npm run ai:setup to install the Python AI service.");
  const token = randomBytes(32).toString("hex");
  const env = { AEVLO_AI_TOKEN: token, APIXU_API_KEY: smoke ? "synthetic" : process.env.APIXU_API_KEY,
    KNOWLEDGE_EMBEDDING_KEY: smoke ? "synthetic" : process.env.KNOWLEDGE_EMBEDDING_KEY,
    AI_INPUT_USD_PER_M: smoke ? "1" : process.env.AI_INPUT_USD_PER_M,
    AI_OUTPUT_USD_PER_M: smoke ? "2" : process.env.AI_OUTPUT_USD_PER_M,
    AI_EMBED_USD_PER_M: smoke ? "0.1" : process.env.AI_EMBED_USD_PER_M,
    KNOWLEDGE_OCR_LANGUAGES: process.env.KNOWLEDGE_OCR_LANGUAGES,
    KNOWLEDGE_LOCAL_SEARCH: smoke ? "0" : process.env.KNOWLEDGE_LOCAL_SEARCH,
    AGENT_MODEL_API: smoke ? "responses" : process.env.AGENT_MODEL_API };
  for (const key of ["PATH", "SystemRoot", "TEMP", "TMP", "HOME", "USERPROFILE", "SSL_CERT_FILE"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const child = spawn(python, ["-m", smoke ? "tests.smoke_server" : "app.local"], {
    cwd, env, stdio: ["pipe", "pipe", "inherit"], windowsHide: true,
  });
  const stop = () => child.stdin.end();
  const closed = new Promise(resolve => child.once("close", resolve));
  const lines = createInterface({ input: child.stdout });
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Python AI startup timed out.")), 60000);
      lines.once("line", line => { clearTimeout(timer); resolve(line); });
      child.once("error", reject);
      child.once("close", () => { clearTimeout(timer); reject(new Error("Python AI service exited during startup.")); });
    });
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error("Unexpected AI service address.");
    const health = await fetch(url + "/health", { redirect: "error", signal: AbortSignal.timeout(5000) });
    if (!health.ok || (await health.json()).status !== "ok") throw new Error("Python AI health check failed.");
    return { url, token, stop, closed };
  } catch (error) {
    stop();
    throw error;
  } finally {
    lines.close();
  }
}
