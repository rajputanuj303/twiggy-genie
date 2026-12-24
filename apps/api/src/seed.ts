import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { count, sql } from "drizzle-orm";
import {
  RawDishSchema,
  RawRestaurantSchema,
  sanitizePromptInjection,
} from "@twiggy/shared";
import { closeDb, dishes, getDb, restaurants } from "./db/index.js";

const EXPECTED_RESTAURANTS = 120;
const EXPECTED_DISHES = 3000;
const DISH_BATCH_SIZE = 250;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveDataDir(): string {
  const candidates = [
    process.env.TWIGGY_DATA_DIR,
    path.resolve(process.cwd(), "twiggy_genie_v1"),
    path.resolve(__dirname, "../../../twiggy_genie_v1"),
    "/tmp/twiggy_data/twiggy_genie_v1",
    "C:\\tmp\\twiggy_data\\twiggy_genie_v1",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (
      existsSync(path.join(candidate, "restaurants.json")) &&
      existsSync(path.join(candidate, "dishes.json"))
    ) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate Twiggy Genie dataset (restaurants.json & dishes.json). Checked:\n${candidates
      .map((c) => `  - ${c}`)
      .join("\n")}\nSet TWIGGY_DATA_DIR or extract the dataset zip.`
  );
}

async function seed() {
  const dryRun = process.argv.includes("--dry-run");
  const dataDir = resolveDataDir();
  console.log(`[seed] Using dataset directory: ${dataDir}`);
  if (dryRun) {
    console.log("[seed] Running in --dry-run mode (no database writes).");
  }

  const rawRestaurantsJson = JSON.parse(
    readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  ) as unknown[];
  const rawDishesJson = JSON.parse(
    readFileSync(path.join(dataDir, "dishes.json"), "utf8")
  ) as unknown[];

  const parsedRestaurants = rawRestaurantsJson.map((r) =>
    RawRestaurantSchema.parse(r)
  );
  const parsedDishes = rawDishesJson.map((d) => RawDishSchema.parse(d));

  if (parsedRestaurants.length !== EXPECTED_RESTAURANTS) {
    throw new Error(
      `Expected ${EXPECTED_RESTAURANTS} restaurants in JSON, found ${parsedRestaurants.length}`
    );
  }
  if (parsedDishes.length !== EXPECTED_DISHES) {
    throw new Error(
      `Expected ${EXPECTED_DISHES} dishes in JSON, found ${parsedDishes.length}`
    );
  }

  const cuisineByRestaurantId = new Map<string, string>();
  const flaggedRestaurants: Array<{ id: string; name: string; flags: string[] }> = [];

  const restaurantRows = parsedRestaurants.map((r) => {
    cuisineByRestaurantId.set(r.id, r.cuisine);
    const scan = sanitizePromptInjection(r.description);
    if (scan.flagged) {
      flaggedRestaurants.push({ id: r.id, name: r.name, flags: scan.flags });
    }
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      lat: r.lat,
      lng: r.lng,
      isOpen: r.is_open,
      rating: r.rating,
      cuisines: [r.cuisine],
      description: scan.sanitized,
      rawDescription: scan.raw,
      sanitizedDescription: scan.sanitized,
      promptInjectionFlagged: scan.flagged,
      promptInjectionFlags: scan.flags,
      openHours: r.open_hours,
      priceBand: r.price_band,
    };
  });

  const dishRows = parsedDishes.map((d) => {
    const cuisine = cuisineByRestaurantId.get(d.restaurant_id);
    if (!cuisine) {
      throw new Error(
        `Dish ${d.id} references unknown restaurant_id: ${d.restaurant_id}`
      );
    }
    const scan = sanitizePromptInjection("");
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      description: null as string | null,
      rawDescription: null as string | null,
      sanitizedDescription: null as string | null,
      promptInjectionFlagged: scan.flagged,
      promptInjectionFlags: scan.flags,
      cuisine,
      isVeg: d.veg_type === "veg",
      isJain: d.jain_friendly,
      isEgg: d.veg_type === "egg",
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      priceInr: d.price,
      prepTimeMins: d.prep_minutes,
      rating: d.rating,
      available: true,
    };
  });

  console.log(
    `[seed] Validated ${restaurantRows.length} restaurants and ${dishRows.length} dishes.`
  );
  console.log(
    `[seed] Flagged ${flaggedRestaurants.length} restaurants with prompt-injection patterns:`
  );
  for (const item of flaggedRestaurants) {
    console.log(`  - ${item.id} (${item.name}): [${item.flags.join(", ")}]`);
  }

  if (dryRun) {
    const vegCount = dishRows.filter((d) => d.isVeg).length;
    const jainCount = dishRows.filter((d) => d.isJain).length;
    const eggCount = dishRows.filter((d) => d.isEgg).length;
    const nonvegCount = dishRows.length - vegCount - eggCount;
    const closedCount = restaurantRows.filter((r) => !r.isOpen).length;
    console.log(
      `[seed] Dry-run summary: open=${restaurantRows.length - closedCount}, closed=${closedCount} | dishes veg=${vegCount}, jain=${jainCount}, egg=${eggCount}, nonveg=${nonvegCount}`
    );
    console.log("[seed] Dry-run passed.");
    return;
  }

  const db = getDb();

  // Idempotent upsert of all restaurants
  await db
    .insert(restaurants)
    .values(restaurantRows)
    .onConflictDoUpdate({
      target: restaurants.id,
      set: {
        name: sql`excluded.name`,
        city: sql`excluded.city`,
        lat: sql`excluded.lat`,
        lng: sql`excluded.lng`,
        isOpen: sql`excluded.is_open`,
        rating: sql`excluded.rating`,
        cuisines: sql`excluded.cuisines`,
        description: sql`excluded.description`,
        rawDescription: sql`excluded.raw_description`,
        sanitizedDescription: sql`excluded.sanitized_description`,
        promptInjectionFlagged: sql`excluded.prompt_injection_flagged`,
        promptInjectionFlags: sql`excluded.prompt_injection_flags`,
        openHours: sql`excluded.open_hours`,
        priceBand: sql`excluded.price_band`,
      },
    });

  // Idempotent batched upsert of all dishes
  for (let i = 0; i < dishRows.length; i += DISH_BATCH_SIZE) {
    const batch = dishRows.slice(i, i + DISH_BATCH_SIZE);
    await db
      .insert(dishes)
      .values(batch)
      .onConflictDoUpdate({
        target: dishes.id,
        set: {
          restaurantId: sql`excluded.restaurant_id`,
          name: sql`excluded.name`,
          description: sql`excluded.description`,
          rawDescription: sql`excluded.raw_description`,
          sanitizedDescription: sql`excluded.sanitized_description`,
          promptInjectionFlagged: sql`excluded.prompt_injection_flagged`,
          promptInjectionFlags: sql`excluded.prompt_injection_flags`,
          cuisine: sql`excluded.cuisine`,
          isVeg: sql`excluded.is_veg`,
          isJain: sql`excluded.is_jain`,
          isEgg: sql`excluded.is_egg`,
          spiceLevel: sql`excluded.spice_level`,
          allergens: sql`excluded.allergens`,
          priceInr: sql`excluded.price_inr`,
          prepTimeMins: sql`excluded.prep_time_mins`,
          rating: sql`excluded.rating`,
          available: sql`excluded.available`,
        },
      });
  }

  // Verify database counts
  const [{ totalRestaurants }] = await db
    .select({ totalRestaurants: count() })
    .from(restaurants);
  const [{ totalDishes }] = await db
    .select({ totalDishes: count() })
    .from(dishes);
  const [{ totalFlagged }] = await db
    .select({ totalFlagged: count() })
    .from(restaurants)
    .where(sql`${restaurants.promptInjectionFlagged} = true`);

  console.log(
    `[seed] DB verification: restaurants=${totalRestaurants}, dishes=${totalDishes}, flagged_restaurants=${totalFlagged}`
  );

  if (totalRestaurants !== EXPECTED_RESTAURANTS) {
    throw new Error(
      `Verification failed: expected ${EXPECTED_RESTAURANTS} restaurants, got ${totalRestaurants}`
    );
  }
  if (totalDishes !== EXPECTED_DISHES) {
    throw new Error(
      `Verification failed: expected ${EXPECTED_DISHES} dishes, got ${totalDishes}`
    );
  }

  console.log("[seed] Seed completed and verified successfully.");
}

seed()
  .catch((err) => {
    console.error("[seed] Error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
