import nextEnv from "@next/env";
import { startLocalAi } from "./ai-local.mjs";
import { existsSync } from "node:fs";

if (!process.env.AEVLO_AI_TOKEN?.trim()) {
  if (!process.env.KNOWLEDGE_LOCAL_SEARCH && existsSync("services/ai/.local/minilm-v1/model_quantized.onnx")) {
    process.env.KNOWLEDGE_LOCAL_SEARCH = "1";
  }
  const service = await startLocalAi();
  const settings = { AI_SERVICE_URL: service.url, AEVLO_AI_TOKEN: service.token,
    KNOWLEDGE_LOCAL_SEARCH:process.env.KNOWLEDGE_LOCAL_SEARCH || "0" };
  Object.assign(process.env, settings);
  // Next dev forks its server from the environment captured before loading .env files.
  nextEnv.updateInitialEnv(settings);
  service.closed.then(() => console.error("Python AI service stopped. Restart npm run dev to reconnect."));
  console.log("Local Python AI service ready.");
}
process.argv.splice(2, 0, "dev");
await import("next/dist/bin/next");
