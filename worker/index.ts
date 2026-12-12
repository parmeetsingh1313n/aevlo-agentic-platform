import { serve } from "inngest/node";
import { workerConfiguration } from "./config";
import { createWorkerServer } from "./server";

// Worker configuration comes from its process/container, never app .env files.
const config = workerConfiguration();
// The SDK infers development on an otherwise unlabelled Node host. Set cloud
// mode before loading the shared client/functions, only in this worker process.
if (config.jobsEnabled && process.env.NODE_ENV !== "development") process.env.INNGEST_DEV = "0";
const registration = config.jobsEnabled ? await import("./registration") : undefined;
const worker = createWorkerServer({
  ...config,
  ...(registration ? { inngestHandler: serve(registration.options), onShutdown: registration.closeResources } : {}),
});
worker.server.listen(config.port, config.host, () => console.log(JSON.stringify({ service: "aevlo-worker", port: config.port, jobsEnabled: config.jobsEnabled })));

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    void worker.shutdown().then(() => process.exit(0));
  });
}
