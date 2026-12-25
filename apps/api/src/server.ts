import "dotenv/config";
import { closeDb } from "./db/index.js";
import { createApp } from "./app.js";
import { OrderSimulator } from "./lib/orderSimulator.js";
import { DrizzleCommerceStore } from "./store/drizzleStore.js";

const port = Number(process.env.PORT ?? process.env.API_PORT ?? 4000);
const store = new DrizzleCommerceStore();
const simulator = new OrderSimulator(store);
const app = createApp({ store, simulator });

const server = app.listen(port, () => {
  console.log(`[api] Twiggy Genie API listening on http://localhost:${port}`);
  console.log(`[api] Healthcheck: http://localhost:${port}/health`);
  if (process.env.ORDER_SIM_DISABLED !== "true") {
    simulator.start();
    console.log(
      `[api] Order simulator started (demoFast=${simulator.demoFast}, stepMs=${simulator.stepDelayMs}, pollMs=${simulator.pollIntervalMs})`
    );
  }
});

async function shutdown() {
  console.log("[api] Shutting down...");
  simulator.stop();
  server.close(async () => {
    await closeDb();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
