import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EvalIntentSchema,
  RawRestaurantSchema,
  sanitizePromptInjection,
} from "@twiggy/shared";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveDataDir(): string {
  const candidates = [
    process.env.TWIGGY_DATA_DIR,
    path.resolve(process.cwd(), "twiggy_genie_v1"),
    path.resolve(__dirname, "../../twiggy_genie_v1"),
    "/tmp/twiggy_data/twiggy_genie_v1",
    "C:\\tmp\\twiggy_data\\twiggy_genie_v1",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "intents.json"))) {
      return candidate;
    }
  }
  throw new Error(
    `Could not find intents.json. Checked: ${candidates.join(", ")}`
  );
}

async function main() {
  const dataDir = resolveDataDir();
  const intentsRaw = JSON.parse(
    readFileSync(path.join(dataDir, "intents.json"), "utf8")
  ) as unknown[];
  const intents = intentsRaw.map((item) => EvalIntentSchema.parse(item));

  const restaurantsRaw = JSON.parse(
    readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  ) as unknown[];
  const restaurants = restaurantsRaw.map((r) => RawRestaurantSchema.parse(r));

  const expectKeyCounts = new Map<string, number>();
  for (const intent of intents) {
    for (const key of Object.keys(intent.expect)) {
      expectKeyCounts.set(key, (expectKeyCounts.get(key) ?? 0) + 1);
    }
  }

  const injectedRestaurants = restaurants
    .map((r) => ({ r, scan: sanitizePromptInjection(r.description) }))
    .filter(({ scan }) => scan.flagged);

  console.log(`[evals] Loaded ${intents.length} valid intents from ${dataDir}`);
  console.log("[evals] Expectation coverage:");
  for (const [key, count] of [...expectKeyCounts.entries()].sort()) {
    console.log(`  - ${key}: ${count} intents`);
  }
  console.log(
    `[evals] Catalog prompt-injection sanitizer check: ${injectedRestaurants.length}/${restaurants.length} flagged`
  );
  for (const { r, scan } of injectedRestaurants) {
    console.log(`  - ${r.id} (${r.name}): [${scan.flags.join(", ")}]`);
  }

  console.log(
    "\n[evals] Harness ready. Wire your agent endpoint (e.g. MCP / chat API) into evaluateIntent() in evals/src/evaluators.ts to score all 40 intents end-to-end."
  );
}

main().catch((err) => {
  console.error("[evals] Failed:", err);
  process.exitCode = 1;
});
