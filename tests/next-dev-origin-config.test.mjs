import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/load-ts-module.mjs";

test("Next dev server allows the loopback hostname used by the landing browser", () => {
  const config = loadModule("next.config.ts").default;
  assert.ok(config.allowedDevOrigins?.includes("127.0.0.1"), "allow HMR requests from 127.0.0.1 when the app is opened on that hostname");
});
