import nextEnv from "@next/env";
import { startLocalAi } from "./ai-local.mjs";

if (!process.env.AEVLO_AI_TOKEN?.trim()) {
  const service = await startLocalAi();
  const settings = { AI_SERVICE_URL: service.url, AEVLO_AI_TOKEN: service.token };
  Object.assign(process.env, settings);
  // Next dev forks its server from the environment captured before loading .env files.
  nextEnv.updateInitialEnv(settings);
  service.closed.then(() => console.error("Python AI service stopped. Restart npm run dev to reconnect."));
  console.log("Local Python AI service ready.");
}
process.argv.splice(2, 0, "dev");
await import("next/dist/bin/next");
