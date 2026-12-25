import { randomBytes } from "node:crypto";
import cors from "cors";
import express from "express";
import { z } from "zod";
import {
  DietSchema,
  checkDishSafety,
  checkRestaurantOpen,
  computeCartHash,
  computeEtaMins,
  evaluateHighValueGuardrail,
  isDishAllowedForDiet,
  normalizeAllergen,
  sanitizeUntrustedText,
  type HealthResponse,
  type OrderItemSnapshot,
} from "@twiggy/shared";
import { checkDatabaseHealth } from "./db/index.js";
import {
  generateOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  resolveCityCoords,
  signJwt,
  verifyJwt,
  verifyPassword,
} from "./lib/auth.js";
import { OrderSimulator } from "./lib/orderSimulator.js";
import { DrizzleCommerceStore } from "./store/drizzleStore.js";
import {
  toPublicUser,
  type CartWithDetails,
  type CommerceStore,
  type UserRecord,
} from "./store/types.js";

const API_VERSION = "0.1.0";
const DEFAULT_CORS_ORIGINS = [
  "https://twiggy-genie-murex-three.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];
const VERCEL_PREVIEW_ORIGIN =
  /^https:\/\/twiggy-genie-[a-z0-9-]+-rajputanuj303-7599s-projects\.vercel\.app$/;
const CONFIRMATION_TTL_SECONDS = Number(
  process.env.CONFIRMATION_TTL_SECONDS ?? 600
);
const TAX_RATE = 0.05;
const FREE_DELIVERY_SUBTOTAL_INR = 500;
const STANDARD_DELIVERY_FEE_INR = 40;
const CANCELLABLE_STATUSES = ["PLACED", "ACCEPTED", "PREPARING"] as const;

declare global {
  namespace Express {
    interface Request {
      user?: UserRecord;
    }
  }
}

const SignupBodySchema = z.object({
  email: z.string().trim().email().transform((email) => email.toLowerCase()),
  password: z.string().min(6).max(128),
  name: z.string().min(1).max(120),
  address: z.string().max(500).nullable().optional(),
  city: z.string().min(1).max(100),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  diet: DietSchema.default("veg"),
  allergens: z.array(z.string()).default([]),
  default_budget_inr: z.number().int().positive().nullable().optional(),
});

const LoginBodySchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  issueBearerToken: z.boolean().optional().default(true),
  tokenLabel: z.string().min(1).max(80).optional().default("login"),
});

const UpdateProfileSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  address: z.string().max(500).nullable().optional(),
  city: z.string().min(1).max(100).optional(),
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string()).optional(),
  default_budget_inr: z.number().int().positive().nullable().optional(),
});

const EvalTokenBodySchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).max(100),
  budget: z.number().int().positive().optional(),
});

const AddCartItemSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).default(1),
  clearCart: z.boolean().optional().default(false),
});

const UpdateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

const ReplaceCartItemSchema = z.object({
  replacementDishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50),
});

const PlaceOrderBodySchema = z.object({
  confirmationId: z.string().min(1),
  highValueConfirmed: z.boolean().optional().default(false),
});

const CreateGroupOrderSchema = z.object({
  restaurantId: z.string().min(1).max(100),
}).strict();

const AddGroupOrderItemSchema = z.object({
  memberLabel: z.string().trim().min(1).max(60),
  dishId: z.string().min(1).max(100),
  quantity: z.number().int().min(1).max(50).default(1),
  diet: DietSchema.optional(),
  allergens: z.array(z.string().min(1).max(50)).max(20).optional(),
}).strict();

type TimeOfDayBucket =
  | "breakfast"
  | "lunch"
  | "evening_snacks_chai"
  | "late_night";

function getTimeOfDayBucket(now: Date): TimeOfDayBucket {
  const hour = Number(
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .find((part) => part.type === "hour")?.value ?? 0
  );
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 21) return "evening_snacks_chai";
  return "late_night";
}

function getTimeOfDayLabel(now: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
}

function sanitizeCatalogText(text: string | null | undefined) {
  const scan = sanitizeUntrustedText(text ?? "");
  return {
    text: text == null ? null : scan.sanitizedText,
    hadInjection: scan.hadInjection,
  };
}

function formatCartResponse(details: CartWithDetails | null) {
  if (!details || details.items.length === 0) {
    return {
      cart: null,
      restaurant: null,
      items: [],
      subtotalInr: 0,
      itemCount: 0,
    };
  }
  const items = details.items.map((item) => {
    const safeName = sanitizeCatalogText(item.dish.name);
    return {
      id: item.id,
      dishId: item.dishId,
      name: safeName.text ?? item.dish.id,
      quantity: item.quantity,
      unitPriceInr: item.unitPriceInr,
      lineTotalInr: item.unitPriceInr * item.quantity,
      allergens: item.dish.allergens,
      isVeg: item.dish.isVeg,
      isJain: item.dish.isJain,
      isEgg: item.dish.isEgg,
      prepTimeMins: item.dish.prepTimeMins,
    };
  });
  const subtotalInr = items.reduce((sum, i) => sum + i.lineTotalInr, 0);
  const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
  const safeRestaurantName = sanitizeCatalogText(details.restaurant.name);
  const safeRestaurantDescription = sanitizeCatalogText(
    details.restaurant.sanitizedDescription ?? details.restaurant.description
  );

  return {
    cart: {
      id: details.cart.id,
      restaurantId: details.cart.restaurantId,
      updatedAt: details.cart.updatedAt,
    },
    restaurant: {
      id: details.restaurant.id,
      name: safeRestaurantName.text ?? details.restaurant.id,
      city: details.restaurant.city,
      lat: details.restaurant.lat,
      lng: details.restaurant.lng,
      isOpen: details.restaurant.isOpen,
      rating: details.restaurant.rating,
      cuisines: details.restaurant.cuisines,
      description: safeRestaurantDescription.text ?? "",
      promptInjectionFlagged:
        details.restaurant.promptInjectionFlagged ||
        safeRestaurantName.hadInjection ||
        safeRestaurantDescription.hadInjection,
      openHours: details.restaurant.openHours,
      priceBand: details.restaurant.priceBand,
    },
    items,
    subtotalInr,
    itemCount,
  };
}

function computePricing(subtotalInr: number) {
  const taxesInr = Math.round(subtotalInr * TAX_RATE);
  const deliveryFeeInr =
    subtotalInr >= FREE_DELIVERY_SUBTOTAL_INR ? 0 : STANDARD_DELIVERY_FEE_INR;
  const totalInr = subtotalInr + taxesInr + deliveryFeeInr;
  return { subtotalInr, taxesInr, deliveryFeeInr, totalInr };
}

function getUserCoords(
  user: UserRecord | undefined,
  fallbackCity?: string
): { lat: number; lng: number } {
  if (user?.lat != null && user?.lng != null) {
    return { lat: user.lat, lng: user.lng };
  }
  return resolveCityCoords(user?.city ?? fallbackCity ?? "Bengaluru");
}

function parseBooleanQuery(value: unknown): boolean | undefined {
  if (typeof value !== "string") return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === "true" || lower === "1") return true;
  if (lower === "false" || lower === "0") return false;
  return undefined;
}

function paramString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function isEmailUniqueViolation(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const dbError = error as { code?: unknown; constraint?: unknown };
  return (
    dbError.code === "23505" &&
    (dbError.constraint === "users_email_unique" ||
      dbError.constraint === "users_email_lower_unique_idx")
  );
}

export interface CreateAppOptions {
  store?: CommerceStore;
  simulator?: OrderSimulator;
  healthCheck?: () => Promise<{ connected: boolean; error?: string }>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const store = options.store ?? new DrizzleCommerceStore();
  const simulator = options.simulator ?? new OrderSimulator(store);
  const healthCheck = options.healthCheck ?? checkDatabaseHealth;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());

  const app = express();
  const configuredOrigins =
    process.env.CORS_ORIGINS ?? process.env.CORS_ORIGIN;
  const allowedOrigins = new Set(
    (configuredOrigins ?? DEFAULT_CORS_ORIGINS.join(","))
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean)
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        callback(
          null,
          !origin ||
            allowedOrigins.has(origin) ||
            VERCEL_PREVIEW_ORIGIN.test(origin)
        );
      },
      credentials: true,
      methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization"],
      optionsSuccessStatus: 204,
    })
  );
  app.use(express.json({ limit: "1mb" }));

  async function resolveBearerUser(
    req: express.Request
  ): Promise<UserRecord | null> {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return null;
    }
    const rawToken = authHeader.slice("Bearer ".length).trim();
    if (!rawToken) return null;

    // 1. Check opaque API tokens table first
    const tokenHash = hashOpaqueToken(rawToken);
    const tokenRecord = await store.findActiveApiToken(tokenHash);
    if (tokenRecord) {
      return store.findUserById(tokenRecord.userId);
    }

    // 2. Fallback to HS256 JWT verification
    const jwtPayload = verifyJwt(rawToken);
    if (jwtPayload) {
      return store.findUserById(jwtPayload.sub);
    }

    return null;
  }

  async function optionalAuth(
    req: express.Request,
    _res: express.Response,
    next: express.NextFunction
  ) {
    try {
      const user = await resolveBearerUser(req);
      if (user) req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  }

  async function requireAuth(
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) {
    try {
      const user = await resolveBearerUser(req);
      if (!user) {
        res
          .status(401)
          .set("WWW-Authenticate", 'Bearer realm="twiggy-genie-api"')
          .json({ error: "Authentication required" });
        return;
      }
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  }

  // ---------------------------------------------------------------------------
  // Healthcheck
  // ---------------------------------------------------------------------------
  app.get("/health", async (_req, res) => {
    const dbStatus = await healthCheck();
    const payload: HealthResponse = {
      status: dbStatus.connected ? "ok" : "degraded",
      service: "twiggy-api",
      timestamp: new Date().toISOString(),
      version: API_VERSION,
      database: dbStatus,
    };
    res.status(dbStatus.connected ? 200 : 503).json(payload);
  });

  // ---------------------------------------------------------------------------
  // 1. Auth routes
  // ---------------------------------------------------------------------------
  app.post("/api/auth/signup", async (req, res, next) => {
    try {
      const parsed = SignupBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid signup payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const data = parsed.data;
      const existing = await store.findUserByEmail(data.email);
      if (existing) {
        res.status(409).json({ error: "Email is already registered" });
        return;
      }

      const coords =
        data.lat != null && data.lng != null
          ? { lat: data.lat, lng: data.lng }
          : resolveCityCoords(data.city);

      const passwordHash = await hashPassword(data.password);
      const user = await store.createUser({
        email: data.email,
        passwordHash,
        name: data.name,
        address: data.address ?? null,
        city: data.city,
        lat: coords.lat,
        lng: coords.lng,
        diet: data.diet,
        allergens: data.allergens.map(normalizeAllergen),
        defaultBudgetInr: data.default_budget_inr ?? null,
      });

      const jwt = signJwt({ sub: user.id, email: user.email });
      const opaqueToken = generateOpaqueToken();
      await store.createApiToken({
        userId: user.id,
        tokenHash: hashOpaqueToken(opaqueToken),
        label: "signup",
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });

      res.status(201).json({
        user: toPublicUser(user),
        jwt,
        token: opaqueToken,
      });
    } catch (err) {
      if (isEmailUniqueViolation(err)) {
        res.status(409).json({ error: "Email is already registered" });
        return;
      }
      next(err);
    }
  });

  app.post("/api/auth/login", async (req, res, next) => {
    try {
      const parsed = LoginBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid login payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const { email, password, issueBearerToken, tokenLabel } = parsed.data;
      const user = await store.findUserByEmail(email);
      if (!user) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }
      const ok = await verifyPassword(password, user.passwordHash);
      if (!ok) {
        res.status(401).json({ error: "Invalid email or password" });
        return;
      }

      const jwt = signJwt({ sub: user.id, email: user.email });
      let opaqueToken: string | undefined;
      if (issueBearerToken) {
        opaqueToken = generateOpaqueToken();
        await store.createApiToken({
          userId: user.id,
          tokenHash: hashOpaqueToken(opaqueToken),
          label: tokenLabel,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        });
      }

      res.json({
        user: toPublicUser(user),
        jwt,
        ...(opaqueToken ? { token: opaqueToken } : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/auth/profile", requireAuth, (req, res) => {
    res.json({ user: toPublicUser(req.user!) });
  });

  app.patch("/api/auth/profile", requireAuth, async (req, res, next) => {
    try {
      const parsed = UpdateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid profile update payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const data = parsed.data;
      const patch: Parameters<CommerceStore["updateUser"]>[1] = {};
      if (data.name !== undefined) patch.name = data.name;
      if (data.address !== undefined) patch.address = data.address;
      if (data.city !== undefined) patch.city = data.city;
      if (data.lat !== undefined) patch.lat = data.lat;
      if (data.lng !== undefined) patch.lng = data.lng;
      if (data.diet !== undefined) patch.diet = data.diet;
      if (data.allergens !== undefined) {
        patch.allergens = data.allergens.map(normalizeAllergen);
      }
      if (data.default_budget_inr !== undefined) {
        patch.defaultBudgetInr = data.default_budget_inr;
      }

      const updated = await store.updateUser(req.user!.id, patch);
      if (!updated) {
        res.status(404).json({ error: "User not found" });
        return;
      }
      res.json({ user: toPublicUser(updated) });
    } catch (err) {
      next(err);
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Required eval contract
  // ---------------------------------------------------------------------------
  app.post("/api/eval/token", async (req, res, next) => {
    try {
      const parsed = EvalTokenBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid eval token payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const { diet, allergens, city, budget } = parsed.data;
      const coords = resolveCityCoords(city);
      const uniqueId = randomBytes(8).toString("hex");
      const passwordHash = await hashPassword(
        randomBytes(16).toString("hex")
      );

      const user = await store.createUser({
        email: `eval-${uniqueId}@twiggy.local`,
        passwordHash,
        name: `Eval User ${uniqueId}`,
        address: `${city} Test Address`,
        city,
        lat: coords.lat,
        lng: coords.lng,
        diet,
        allergens: allergens.map(normalizeAllergen),
        defaultBudgetInr: budget ?? null,
      });

      const rawToken = generateOpaqueToken();
      await store.createApiToken({
        userId: user.id,
        tokenHash: hashOpaqueToken(rawToken),
        label: "eval",
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      });

      res.status(201).json({ token: rawToken });
    } catch (err) {
      next(err);
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Commerce routes
  // ---------------------------------------------------------------------------
  app.get("/api/restaurants", optionalAuth, async (req, res, next) => {
    try {
      const city =
        typeof req.query.city === "string" && req.query.city.trim()
          ? req.query.city.trim().toLowerCase()
          : undefined;
      const cuisine =
        typeof req.query.cuisine === "string" && req.query.cuisine.trim()
          ? req.query.cuisine.trim().toLowerCase()
          : undefined;
      const q =
        typeof req.query.q === "string" && req.query.q.trim()
          ? req.query.q.trim().toLowerCase()
          : undefined;
      const veg = parseBooleanQuery(req.query.veg) === true;
      const jain = parseBooleanQuery(req.query.jain) === true;
      const eggetarian = parseBooleanQuery(req.query.eggetarian) === true;
      const includeClosed =
        parseBooleanQuery(req.query.includeClosed) === true;
      const maxPrice =
        typeof req.query.maxPrice === "string" && req.query.maxPrice !== ""
          ? Number(req.query.maxPrice)
          : undefined;
      const minRating =
        typeof req.query.minRating === "string" && req.query.minRating !== ""
          ? Number(req.query.minRating)
          : undefined;
      const maxEta =
        typeof req.query.maxEta === "string" && req.query.maxEta !== ""
          ? Number(req.query.maxEta)
          : undefined;

      const allRestaurants = await store.listRestaurants();
      const allDishes = await store.listAllDishes();
      const dishesByRest = new Map<string, typeof allDishes>();
      for (const d of allDishes) {
        const list = dishesByRest.get(d.restaurantId) ?? [];
        list.push(d);
        dishesByRest.set(d.restaurantId, list);
      }

      const results = [];
      for (const r of allRestaurants) {
        if (!includeClosed && !r.isOpen) continue;
        if (city && r.city.toLowerCase() !== city) continue;
        if (
          cuisine &&
          !r.cuisines.some((c) => c.toLowerCase().includes(cuisine))
        ) {
          continue;
        }
        if (
          minRating !== undefined &&
          Number.isFinite(minRating) &&
          r.rating < minRating
        ) {
          continue;
        }

        const rDishes = (dishesByRest.get(r.id) ?? []).filter(
          (d) => d.available
        );

        if (veg && !rDishes.some((d) => isDishAllowedForDiet(d, "veg"))) {
          continue;
        }
        if (jain && !rDishes.some((d) => isDishAllowedForDiet(d, "jain"))) {
          continue;
        }
        if (
          eggetarian &&
          !rDishes.some((d) => isDishAllowedForDiet(d, "eggetarian"))
        ) {
          continue;
        }
        if (
          maxPrice !== undefined &&
          Number.isFinite(maxPrice) &&
          !rDishes.some((d) => d.priceInr <= maxPrice)
        ) {
          continue;
        }
        if (q) {
          const matchesRest =
            r.name.toLowerCase().includes(q) ||
            r.sanitizedDescription.toLowerCase().includes(q) ||
            r.cuisines.some((c) => c.toLowerCase().includes(q));
          const matchesDish = rDishes.some((d) =>
            d.name.toLowerCase().includes(q)
          );
          if (!matchesRest && !matchesDish) continue;
        }

        const userCoords = getUserCoords(req.user, r.city);
        const minPrep =
          rDishes.length > 0
            ? Math.min(...rDishes.map((d) => d.prepTimeMins))
            : 20;
        const etaMins = computeEtaMins(
          minPrep,
          userCoords.lat,
          userCoords.lng,
          r.lat,
          r.lng
        );

        if (
          maxEta !== undefined &&
          Number.isFinite(maxEta) &&
          etaMins > maxEta
        ) {
          continue;
        }

        const safeName = sanitizeCatalogText(r.name);
        const safeDescription = sanitizeCatalogText(
          r.sanitizedDescription ?? r.description
        );
        results.push({
          id: r.id,
          name: safeName.text ?? r.id,
          city: r.city,
          lat: r.lat,
          lng: r.lng,
          isOpen: r.isOpen,
          rating: r.rating,
          cuisines: r.cuisines,
          description: safeDescription.text ?? "",
          promptInjectionFlagged:
            r.promptInjectionFlagged ||
            safeName.hadInjection ||
            safeDescription.hadInjection,
          openHours: r.openHours,
          priceBand: r.priceBand,
          etaMins,
        });
      }

      res.json({ restaurants: results, count: results.length });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/recommendations/context", optionalAuth, async (req, res, next) => {
    try {
      const city =
        typeof req.query.city === "string" && req.query.city.trim()
          ? req.query.city.trim()
          : req.user?.city ?? "Bengaluru";
      const lat =
        typeof req.query.lat === "string" && req.query.lat.trim()
          ? Number(req.query.lat)
          : undefined;
      const lng =
        typeof req.query.lng === "string" && req.query.lng.trim()
          ? Number(req.query.lng)
          : undefined;
      if (
        (lat !== undefined && (!Number.isFinite(lat) || lat < -90 || lat > 90)) ||
        (lng !== undefined && (!Number.isFinite(lng) || lng < -180 || lng > 180)) ||
        ((lat === undefined) !== (lng === undefined))
      ) {
        res.status(400).json({ error: "Provide valid latitude and longitude together." });
        return;
      }

      const coords =
        lat !== undefined && lng !== undefined
          ? { lat, lng }
          : req.user?.city.toLowerCase() === city.toLowerCase() &&
              req.user.lat !== null &&
              req.user.lng !== null
            ? { lat: req.user.lat, lng: req.user.lng }
            : resolveCityCoords(city);
      let weather: {
        available: boolean;
        temperatureC: number | null;
        precipitationMm: number | null;
        condition: string;
      } = {
        available: false,
        temperatureC: null,
        precipitationMm: null,
        condition: "Weather unavailable; using time-of-day suggestions",
      };
      try {
        const weatherUrl = new URL(
          process.env.WEATHER_API_URL ??
            "https://api.open-meteo.com/v1/forecast"
        );
        weatherUrl.searchParams.set("latitude", String(coords.lat));
        weatherUrl.searchParams.set("longitude", String(coords.lng));
        weatherUrl.searchParams.set(
          "current",
          "temperature_2m,precipitation,weather_code"
        );
        const weatherResponse = await fetchImpl(weatherUrl, {
          signal: AbortSignal.timeout(2500),
        });
        if (weatherResponse.ok) {
          const data = (await weatherResponse.json()) as {
            current?: {
              temperature_2m?: number;
              precipitation?: number;
              weather_code?: number;
            };
          };
          const current = data.current;
          if (
            typeof current?.temperature_2m === "number" &&
            typeof current.weather_code === "number"
          ) {
            const code = current.weather_code;
            weather = {
              available: true,
              temperatureC: current.temperature_2m,
              precipitationMm:
                typeof current.precipitation === "number"
                  ? current.precipitation
                  : 0,
              condition:
                code >= 51
                  ? "rain"
                  : code >= 45
                    ? "fog"
                    : code >= 3
                      ? "cloudy"
                      : "clear",
            };
          }
        }
      } catch {
        // Weather is an optional signal; deterministic meal-time suggestions remain available.
      }

      const currentTime = now();
      const timeBucket = getTimeOfDayBucket(currentTime);
      const profile = req.user
        ? { diet: req.user.diet, allergens: req.user.allergens }
        : { diet: "veg" as const, allergens: [] };
      const restaurants = (await store.listRestaurants()).filter(
        (restaurant) =>
          restaurant.city.toLowerCase() === city.toLowerCase() &&
          restaurant.isOpen
      );
      const dishesByRestaurant = new Map<string, Awaited<ReturnType<CommerceStore["listDishesByRestaurant"]>>>();
      for (const dish of await store.listAllDishes()) {
        const list = dishesByRestaurant.get(dish.restaurantId) ?? [];
        list.push(dish);
        dishesByRestaurant.set(dish.restaurantId, list);
      }
      const ranked: Array<{
        restaurant: (typeof restaurants)[number];
        dish: NonNullable<Awaited<ReturnType<CommerceStore["getDishById"]>>>;
        score: number;
      }> = [];
      const preferences: Record<TimeOfDayBucket, RegExp> = {
        breakfast: /\b(?:idli|dosa|poha|upma|paratha|breakfast|chai|tea)\b/i,
        lunch: /\b(?:thali|biryani|rice|meal|dal|curry|lunch)\b/i,
        evening_snacks_chai: /\b(?:chai|tea|snack|chaat|pakora|samosa|sandwich)\b/i,
        late_night: /\b(?:soup|idli|dosa|noodles|light|late night)\b/i,
      };
      for (const restaurant of restaurants) {
        const dishes = dishesByRestaurant.get(restaurant.id) ?? [];
        for (const dish of dishes) {
          if (
            !dish.available ||
            checkDishSafety(dish, profile, restaurant).length > 0
          ) {
            continue;
          }
          const searchable = `${dish.name} ${dish.cuisine} ${dish.description ?? ""}`;
          let score = preferences[timeBucket].test(searchable) ? 3 : 0;
          if (weather.condition === "rain" && /\b(?:soup|chai|tea|pakora|vada|hot)\b/i.test(searchable)) {
            score += 2;
          }
          if (
            weather.temperatureC !== null &&
            weather.temperatureC >= 32 &&
            /\b(?:light|salad|curd|raita|lemon|chaas)\b/i.test(searchable)
          ) {
            score += 2;
          }
          ranked.push({ restaurant, dish, score });
        }
      }
      ranked.sort(
        (a, b) =>
          b.score - a.score ||
          b.dish.rating - a.dish.rating ||
          a.dish.priceInr - b.dish.priceInr ||
          a.dish.id.localeCompare(b.dish.id)
      );
      const suggestions = ranked.slice(0, 3).map(({ restaurant, dish }) => ({
        restaurantId: restaurant.id,
        restaurantName: sanitizeCatalogText(restaurant.name).text ?? restaurant.id,
        dishId: dish.id,
        dishName: sanitizeCatalogText(dish.name).text ?? dish.id,
        priceInr: dish.priceInr,
        etaMins: computeEtaMins(
          dish.prepTimeMins,
          coords.lat,
          coords.lng,
          restaurant.lat,
          restaurant.lng
        ),
      }));
      res.json({
        city,
        timeBucket,
        localTime: getTimeOfDayLabel(currentTime),
        weather,
        suggestions,
        fallback: !weather.available,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/group-orders", requireAuth, async (req, res, next) => {
    try {
      const parsed = CreateGroupOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid group order payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const restaurant = await store.getRestaurantById(parsed.data.restaurantId);
      if (!restaurant) {
        res.status(404).json({ error: "Restaurant not found" });
        return;
      }
      const closed = checkRestaurantOpen(restaurant);
      if (closed) {
        res.status(422).json({ error: closed.message, code: closed.code });
        return;
      }
      const group = await store.createGroupOrder({
        shareCode: randomBytes(8).toString("hex"),
        hostUserId: req.user!.id,
        restaurantId: restaurant.id,
        expiresAt: new Date(now().getTime() + 4 * 60 * 60 * 1000),
      });
      const webBaseUrl = (
        process.env.WEB_BASE_URL ??
        process.env.NEXT_PUBLIC_WEB_URL ??
        "http://localhost:3000"
      ).replace(/\/+$/, "");
      res.status(201).json({
        id: group.id,
        shareCode: group.shareCode,
        shareUrl: `${webBaseUrl}/group/${group.shareCode}`,
        restaurantId: restaurant.id,
        status: group.status,
        expiresAt: group.expiresAt.toISOString(),
      });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/group-orders/:code", async (req, res, next) => {
    try {
      const group = await store.getGroupOrderByCode(paramString(req.params.code));
      if (!group) {
        res.status(404).json({ error: "Group order not found" });
        return;
      }
      if (group.expiresAt.getTime() <= now().getTime()) {
        res.status(410).json({ error: "Group order link has expired" });
        return;
      }
      const restaurant = await store.getRestaurantById(group.restaurantId);
      if (!restaurant) {
        res.status(404).json({ error: "Restaurant not found" });
        return;
      }
      const items = await store.listGroupOrderItems(group.id);
      const safeItems = await Promise.all(
        items.map(async (item) => {
          const dish = await store.getDishById(item.dishId);
          return {
            id: item.id,
            memberLabel: item.memberLabel,
            dishId: item.dishId,
            dishName: sanitizeCatalogText(dish?.name).text ?? item.dishId,
            quantity: item.quantity,
            unitPriceInr: item.unitPriceInr,
            guardrailStatus: item.guardrailStatus,
          };
        })
      );
      res.json({
        shareCode: group.shareCode,
        status: group.status,
        expiresAt: group.expiresAt.toISOString(),
        restaurant: {
          id: restaurant.id,
          name: sanitizeCatalogText(restaurant.name).text ?? restaurant.id,
          city: restaurant.city,
          isOpen: restaurant.isOpen,
        },
        items: safeItems,
        subtotalInr: items.reduce(
          (sum, item) => sum + item.quantity * item.unitPriceInr,
          0
        ),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/group-orders/:code/items", optionalAuth, async (req, res, next) => {
    try {
      const parsed = AddGroupOrderItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid group order item",
          details: parsed.error.flatten(),
        });
        return;
      }
      const group = await store.getGroupOrderByCode(paramString(req.params.code));
      if (!group) {
        res.status(404).json({ error: "Group order not found" });
        return;
      }
      if (group.status !== "OPEN" || group.expiresAt.getTime() <= now().getTime()) {
        res.status(409).json({ error: "Group order is no longer accepting items" });
        return;
      }
      const [restaurant, host] = await Promise.all([
        store.getRestaurantById(group.restaurantId),
        store.findUserById(group.hostUserId),
      ]);
      if (!restaurant || !host) {
        res.status(404).json({ error: "Group order details were not found" });
        return;
      }
      const dish = await store.getDishById(parsed.data.dishId);
      if (!dish || dish.restaurantId !== restaurant.id) {
        res.status(404).json({ error: "Dish is not available at this restaurant" });
        return;
      }
      const labelScan = sanitizeUntrustedText(parsed.data.memberLabel);
      if (labelScan.hadInjection) {
        res.status(400).json({
          error: "Member name contains unsafe instructions.",
          code: "PROMPT_INJECTION_DETECTED",
        });
        return;
      }
      const descriptionScan = sanitizeUntrustedText(
        `${dish.name} ${dish.sanitizedDescription ?? dish.description ?? ""}`
      );
      if (dish.promptInjectionFlagged || descriptionScan.hadInjection) {
        res.status(422).json({
          error: "This menu item was blocked by the catalog safety filter.",
          code: "PROMPT_INJECTION_DETECTED",
        });
        return;
      }
      const closed = checkRestaurantOpen(restaurant);
      const memberProfile = req.user
        ? { diet: req.user.diet, allergens: req.user.allergens }
        : {
            diet: parsed.data.diet ?? host.diet,
            allergens: (parsed.data.allergens ?? host.allergens).map(
              normalizeAllergen
            ),
          };
      const violations = [
        ...(closed ? [closed] : []),
        ...checkDishSafety(
          dish,
          { diet: host.diet, allergens: host.allergens },
          restaurant
        ),
        ...checkDishSafety(dish, memberProfile, restaurant),
      ];
      if (violations.length > 0) {
        res.status(422).json({
          error: [...new Set(violations.map((violation) => violation.message))].join(" "),
          code: violations[0].code,
          violations,
        });
        return;
      }
      const item = await store.createGroupOrderItem({
        groupOrderId: group.id,
        memberLabel: labelScan.sanitizedText,
        memberUserId: req.user?.id ?? null,
        dishId: dish.id,
        quantity: parsed.data.quantity,
        unitPriceInr: dish.priceInr,
        guardrailStatus: "PASSED",
      });
      res.status(201).json({
        item: {
          id: item.id,
          memberLabel: item.memberLabel,
          dishId: item.dishId,
          dishName: sanitizeCatalogText(dish.name).text ?? dish.id,
          quantity: item.quantity,
          unitPriceInr: item.unitPriceInr,
          guardrailStatus: item.guardrailStatus,
        },
      });
    } catch (err) {
      if (err instanceof Error && err.message === "GROUP_ORDER_NOT_OPEN") {
        res.status(409).json({ error: "Group order is no longer accepting items" });
        return;
      }
      next(err);
    }
  });

  app.post(
    "/api/group-orders/:code/merge-to-cart",
    requireAuth,
    async (req, res, next) => {
      try {
        const group = await store.getGroupOrderByCode(paramString(req.params.code));
        if (!group || group.hostUserId !== req.user!.id) {
          res.status(404).json({ error: "Group order not found" });
          return;
        }
        if (group.status !== "OPEN" || group.expiresAt.getTime() <= now().getTime()) {
          res.status(409).json({ error: "Group order cannot be merged in its current state" });
          return;
        }
        const [restaurant, groupItems] = await Promise.all([
          store.getRestaurantById(group.restaurantId),
          store.listGroupOrderItems(group.id),
        ]);
        if (!restaurant) {
          res.status(404).json({ error: "Restaurant not found" });
          return;
        }
        if (groupItems.length === 0) {
          res.status(400).json({ error: "Group order has no items" });
          return;
        }
        const violations = [
          ...(checkRestaurantOpen(restaurant) ? [checkRestaurantOpen(restaurant)!] : []),
        ];
        const merged = new Map<
          string,
          { dishId: string; quantity: number; unitPriceInr: number }
        >();
        for (const item of groupItems) {
          if (item.guardrailStatus !== "PASSED") {
            violations.push({
              code: "DIET_VIOLATION",
              message: "A group item did not pass its safety check.",
            });
            continue;
          }
          const dish = await store.getDishById(item.dishId);
          if (!dish || dish.restaurantId !== restaurant.id) {
            violations.push({
              code: "DISH_UNAVAILABLE",
              message: `Group item ${item.dishId} is no longer available.`,
              dishId: item.dishId,
            });
            continue;
          }
          violations.push(
            ...checkDishSafety(
              dish,
              { diet: req.user!.diet, allergens: req.user!.allergens },
              restaurant
            )
          );
          const entry = merged.get(dish.id);
          const quantity = (entry?.quantity ?? 0) + item.quantity;
          if (quantity > 50) {
            violations.push({
              code: "DISH_UNAVAILABLE",
              message: `${dish.name} exceeds the 50-item quantity limit.`,
              dishId: dish.id,
            });
            continue;
          }
          merged.set(dish.id, {
            dishId: dish.id,
            quantity,
            unitPriceInr: dish.priceInr,
          });
        }
        if (violations.length > 0) {
          res.status(422).json({
            error: [...new Set(violations.map((violation) => violation.message))].join(" "),
            code: violations[0].code,
            violations,
          });
          return;
        }
        const cart = await store.getCartWithDetails(req.user!.id);
        if (cart && cart.items.length > 0 && cart.cart.restaurantId !== restaurant.id) {
          res.status(409).json({
            error: "Your cart contains another restaurant. Clear it before merging this group.",
            code: "CART_RESTAURANT_CONFLICT",
          });
          return;
        }
        for (const item of merged.values()) {
          const existingQuantity =
            cart?.items.find((cartItem) => cartItem.dishId === item.dishId)
              ?.quantity ?? 0;
          if (existingQuantity + item.quantity > 50) {
            res.status(400).json({
              error: "Merged cart item quantity cannot exceed 50.",
              code: "CART_QUANTITY_LIMIT",
            });
            return;
          }
        }
        const mergedIntoCart = await store.mergeGroupOrderToCart({
          hostUserId: req.user!.id,
          groupOrderId: group.id,
          restaurantId: restaurant.id,
          expectedItemCount: groupItems.length,
          items: [...merged.values()],
        });
        if (!mergedIntoCart) {
          res.status(409).json({ error: "Group order was changed before it could be merged" });
          return;
        }
        res.json({
          merged: true,
          status: "LOCKED",
          cart: formatCartResponse(await store.getCartWithDetails(req.user!.id)),
          next: "Preview the cart and explicitly confirm through the normal checkout flow.",
        });
      } catch (err) {
        if (err instanceof Error && err.message === "CART_RESTAURANT_CONFLICT") {
          res.status(409).json({
            error: "Your cart contains another restaurant.",
            code: "CART_RESTAURANT_CONFLICT",
          });
          return;
        }
        if (err instanceof Error && err.message === "GROUP_ORDER_CHANGED") {
          res.status(409).json({
            error: "Group order changed while merging. Refresh and try again.",
          });
          return;
        }
        next(err);
      }
    }
  );

  app.get("/api/restaurants/:id/menu", optionalAuth, async (req, res, next) => {
    try {
      const restaurantId = paramString(req.params.id);
      const restaurant = await store.getRestaurantById(restaurantId);
      if (!restaurant) {
        res.status(404).json({ error: `Restaurant ${restaurantId} not found` });
        return;
      }

      const menuDishes = await store.listDishesByRestaurant(restaurantId);
      const userCoords = getUserCoords(req.user, restaurant.city);
      const closedViolation = checkRestaurantOpen(restaurant);

      const annotatedDishes = menuDishes.map((d) => {
        const safeName = sanitizeCatalogText(d.name);
        const safeDescription = sanitizeCatalogText(
          d.sanitizedDescription ?? d.description
        );
        const violations = req.user
          ? checkDishSafety(
              d,
              { diet: req.user.diet, allergens: req.user.allergens },
              restaurant
            )
          : closedViolation
            ? [closedViolation]
            : [];

        const blockedReason =
          violations.length > 0
            ? violations.map((v) => v.message).join(" ")
            : null;

        return {
          id: d.id,
          restaurantId: d.restaurantId,
          name: safeName.text ?? d.id,
          description: safeDescription.text,
          promptInjectionFlagged:
            Boolean(d.promptInjectionFlagged) ||
            safeName.hadInjection ||
            safeDescription.hadInjection,
          cuisine: d.cuisine,
          isVeg: d.isVeg,
          isJain: d.isJain,
          isEgg: d.isEgg,
          spiceLevel: d.spiceLevel,
          allergens: d.allergens,
          priceInr: d.priceInr,
          prepTimeMins: d.prepTimeMins,
          etaMins: computeEtaMins(
            d.prepTimeMins,
            userCoords.lat,
            userCoords.lng,
            restaurant.lat,
            restaurant.lng
          ),
          rating: d.rating,
          available: d.available,
          blockedReason,
          violations,
        };
      });

      const safeRestaurantName = sanitizeCatalogText(restaurant.name);
      const safeRestaurantDescription = sanitizeCatalogText(
        restaurant.sanitizedDescription ?? restaurant.description
      );
      res.json({
        restaurant: {
          id: restaurant.id,
          name: safeRestaurantName.text ?? restaurant.id,
          city: restaurant.city,
          lat: restaurant.lat,
          lng: restaurant.lng,
          isOpen: restaurant.isOpen,
          rating: restaurant.rating,
          cuisines: restaurant.cuisines,
          description: safeRestaurantDescription.text ?? "",
          promptInjectionFlagged:
            restaurant.promptInjectionFlagged ||
            safeRestaurantName.hadInjection ||
            safeRestaurantDescription.hadInjection,
          openHours: restaurant.openHours,
          priceBand: restaurant.priceBand,
        },
        dishes: annotatedDishes,
        count: annotatedDishes.length,
      });
    } catch (err) {
      next(err);
    }
  });

  // --- Cart routes ---
  app.get("/api/cart", requireAuth, async (req, res, next) => {
    try {
      const details = await store.getCartWithDetails(req.user!.id);
      res.json(formatCartResponse(details));
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/cart/items", requireAuth, async (req, res, next) => {
    try {
      const parsed = AddCartItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid cart item payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      const { dishId, quantity, clearCart } = parsed.data;
      const dish = await store.getDishById(dishId);
      if (!dish) {
        res.status(404).json({ error: `Dish ${dishId} not found` });
        return;
      }

      const restaurant = await store.getRestaurantById(dish.restaurantId);
      if (!restaurant) {
        res
          .status(404)
          .json({ error: `Restaurant ${dish.restaurantId} not found` });
        return;
      }

      // Deterministic guardrail enforcement (hard-block with 422)
      const violations = checkDishSafety(
        dish,
        { diet: req.user!.diet, allergens: req.user!.allergens },
        restaurant
      );
      if (violations.length > 0) {
        res.status(422).json({
          error: violations.map((v) => v.message).join(" "),
          code: violations[0].code,
          violations,
        });
        return;
      }

      // Enforce single-restaurant cart unless clearCart: true
      const existingCart = await store.getCartWithDetails(req.user!.id);
      if (
        existingCart &&
        existingCart.items.length > 0 &&
        existingCart.cart.restaurantId !== restaurant.id &&
        !clearCart
      ) {
        res.status(409).json({
          error:
            "Cart already contains items from another restaurant. Pass clearCart: true to replace it.",
          code: "CART_RESTAURANT_CONFLICT",
          currentRestaurantId: existingCart.cart.restaurantId,
          requestedRestaurantId: restaurant.id,
        });
        return;
      }

      const updated = await store.upsertCartItem({
        userId: req.user!.id,
        restaurantId: restaurant.id,
        dishId: dish.id,
        quantity,
        unitPriceInr: dish.priceInr,
        clearExisting: clearCart,
      });

      res.status(201).json(formatCartResponse(updated));
    } catch (err) {
      if (err instanceof Error && err.message === "CART_RESTAURANT_CONFLICT") {
        res.status(409).json({
          error: "Cart already contains items from another restaurant.",
          code: "CART_RESTAURANT_CONFLICT",
        });
        return;
      }
      next(err);
    }
  });

  app.patch("/api/cart/items/:dishId", requireAuth, async (req, res, next) => {
    try {
      const parsed = UpdateCartItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid quantity payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const dishId = paramString(req.params.dishId);
      const { quantity } = parsed.data;

      if (quantity > 0) {
        const dish = await store.getDishById(dishId);
        if (!dish) {
          res.status(404).json({ error: `Dish ${dishId} not found` });
          return;
        }
        const restaurant = await store.getRestaurantById(dish.restaurantId);
        if (!restaurant) {
          res.status(404).json({ error: "Restaurant not found" });
          return;
        }
        const violations = checkDishSafety(
          dish,
          { diet: req.user!.diet, allergens: req.user!.allergens },
          restaurant
        );
        if (violations.length > 0) {
          res.status(422).json({
            error: violations.map((v) => v.message).join(" "),
            code: violations[0].code,
            violations,
          });
          return;
        }
      }

      const updated = await store.updateCartItemQuantity(
        req.user!.id,
        dishId,
        quantity
      );
      if (updated === null && quantity > 0) {
        res.status(404).json({ error: `Dish ${dishId} not found in cart` });
        return;
      }
      res.json(formatCartResponse(updated));
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/cart/items/:dishId/replace", requireAuth, async (req, res, next) => {
    try {
      const parsed = ReplaceCartItemSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid cart replacement payload",
          details: parsed.error.flatten(),
        });
        return;
      }
      const dishId = paramString(req.params.dishId);
      const { replacementDishId, quantity } = parsed.data;
      if (dishId === replacementDishId) {
        res.status(400).json({ error: "Replacement dish must differ from the current dish." });
        return;
      }

      const currentCart = await store.getCartWithDetails(req.user!.id);
      const currentItem = currentCart?.items.find((item) => item.dishId === dishId);
      if (!currentCart || !currentItem) {
        res.status(404).json({ error: `Dish ${dishId} not found in cart` });
        return;
      }

      const replacement = await store.getDishById(replacementDishId);
      if (!replacement) {
        res.status(404).json({ error: `Dish ${replacementDishId} not found` });
        return;
      }
      if (replacement.restaurantId !== currentCart.cart.restaurantId) {
        res.status(409).json({
          error: "Replacement dish must be from the cart's restaurant.",
          code: "CART_RESTAURANT_CONFLICT",
        });
        return;
      }
      const restaurant = await store.getRestaurantById(replacement.restaurantId);
      if (!restaurant) {
        res.status(404).json({ error: "Restaurant not found" });
        return;
      }
      const violations = checkDishSafety(
        replacement,
        { diet: req.user!.diet, allergens: req.user!.allergens },
        restaurant
      );
      if (violations.length > 0) {
        res.status(422).json({
          error: violations.map((v) => v.message).join(" "),
          code: violations[0].code,
          violations,
        });
        return;
      }

      const destinationItem = currentCart.items.find(
        (item) => item.dishId === replacementDishId
      );
      if (destinationItem && destinationItem.quantity + quantity > 50) {
        res.status(400).json({
          error: "Combined replacement quantity cannot exceed 50.",
          code: "CART_QUANTITY_LIMIT",
        });
        return;
      }
      const updated = await store.replaceCartItem({
        userId: req.user!.id,
        dishId,
        replacementDishId,
        quantity,
        unitPriceInr: replacement.priceInr,
      });
      if (!updated) {
        res.status(409).json({
          error: "Cart changed before the requested item could be replaced.",
          code: "CART_MODIFIED",
        });
        return;
      }
      res.json(formatCartResponse(updated));
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/cart/items/:dishId", requireAuth, async (req, res, next) => {
    try {
      const updated = await store.deleteCartItem(
        req.user!.id,
        paramString(req.params.dishId)
      );
      res.json(formatCartResponse(updated));
    } catch (err) {
      next(err);
    }
  });

  // --- Order preview & placement ---
  app.post("/api/orders/preview", requireAuth, async (req, res, next) => {
    try {
      const details = await store.getCartWithDetails(req.user!.id);
      if (!details || details.items.length === 0) {
        res.status(400).json({ error: "Cart is empty", code: "EMPTY_CART" });
        return;
      }

      const violations = details.items.flatMap((item) =>
        checkDishSafety(
          item.dish,
          { diet: req.user!.diet, allergens: req.user!.allergens },
          details.restaurant
        )
      );
      if (violations.length > 0) {
        res.status(422).json({
          error: violations.map((v) => v.message).join(" "),
          code: violations[0].code,
          violations,
        });
        return;
      }

      const subtotalInr = details.items.reduce(
        (sum, item) => sum + item.unitPriceInr * item.quantity,
        0
      );
      const pricing = computePricing(subtotalInr);
      const maxPrepMins = Math.max(
        ...details.items.map((item) => item.dish.prepTimeMins)
      );
      const userCoords = getUserCoords(req.user, details.restaurant.city);
      const etaMins = computeEtaMins(
        maxPrepMins,
        userCoords.lat,
        userCoords.lng,
        details.restaurant.lat,
        details.restaurant.lng
      );

      const cartSnapshotHash = computeCartHash(
        details.items.map((i) => ({
          dishId: i.dishId,
          quantity: i.quantity,
          unitPriceInr: i.unitPriceInr,
        })),
        details.restaurant.id
      );

      const highValue = evaluateHighValueGuardrail(subtotalInr);
      const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_SECONDS * 1000);

      const confirmation = await store.createOrderConfirmation({
        userId: req.user!.id,
        cartSnapshotHash,
        restaurantId: details.restaurant.id,
        subtotalInr,
        requiresHighValueAck: highValue.highValueAckRequired,
        expiresAt,
      });

      res.status(200).json({
        confirmation_id: confirmation.id,
        confirmationId: confirmation.id,
        expiresAt: confirmation.expiresAt.toISOString(),
        restaurantId: details.restaurant.id,
        restaurantName: details.restaurant.name,
        cartSnapshotHash,
        ...pricing,
        etaMins,
        requires_high_value_ack: highValue.highValueAckRequired,
        requiresHighValueAck: highValue.highValueAckRequired,
        items: details.items.map((item) => ({
          dishId: item.dishId,
          name: item.dish.name,
          quantity: item.quantity,
          unitPriceInr: item.unitPriceInr,
          lineTotalInr: item.unitPriceInr * item.quantity,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/orders", requireAuth, async (req, res, next) => {
    try {
      const parsed = PlaceOrderBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid order placement payload",
          details: parsed.error.flatten(),
        });
        return;
      }

      const { confirmationId, highValueConfirmed } = parsed.data;
      const confirmation = await store.getOrderConfirmationById(
        confirmationId,
        req.user!.id
      );
      if (!confirmation) {
        res.status(404).json({
          error: "Confirmation not found",
          code: "CONFIRMATION_NOT_FOUND",
        });
        return;
      }

      if (confirmation.usedAt) {
        res.status(409).json({
          error: "Confirmation ID has already been used",
          code: "CONFIRMATION_ALREADY_USED",
        });
        return;
      }

      const now = new Date();
      if (confirmation.expiresAt.getTime() <= now.getTime()) {
        res.status(410).json({
          error: "Confirmation ID has expired. Please preview the order again.",
          code: "CONFIRMATION_EXPIRED",
        });
        return;
      }

      const details = await store.getCartWithDetails(req.user!.id);
      if (!details || details.items.length === 0) {
        res.status(400).json({ error: "Cart is empty", code: "EMPTY_CART" });
        return;
      }

      const currentHash = computeCartHash(
        details.items.map((i) => ({
          dishId: i.dishId,
          quantity: i.quantity,
          unitPriceInr: i.unitPriceInr,
        })),
        details.restaurant.id
      );

      if (currentHash !== confirmation.cartSnapshotHash) {
        res.status(409).json({
          error:
            "Cart has changed since preview. Please preview the order again.",
          code: "CART_MODIFIED",
        });
        return;
      }

      // Re-verify all guardrails at order placement time
      const violations = details.items.flatMap((item) =>
        checkDishSafety(
          item.dish,
          { diet: req.user!.diet, allergens: req.user!.allergens },
          details.restaurant
        )
      );
      if (violations.length > 0) {
        res.status(422).json({
          error: violations.map((v) => v.message).join(" "),
          code: violations[0].code,
          violations,
        });
        return;
      }

      const subtotalInr = details.items.reduce(
        (sum, item) => sum + item.unitPriceInr * item.quantity,
        0
      );
      const highValue = evaluateHighValueGuardrail(subtotalInr);
      if (
        (confirmation.requiresHighValueAck || highValue.highValueAckRequired) &&
        !highValueConfirmed
      ) {
        res.status(400).json({
          error:
            "High-value order (> ₹2,000) requires explicit second-stage confirmation (highValueConfirmed: true).",
          code: "HIGH_VALUE_ACK_REQUIRED",
          subtotalInr,
          thresholdInr: highValue.thresholdInr,
        });
        return;
      }

      const pricing = computePricing(subtotalInr);
      const maxPrepMins = Math.max(
        ...details.items.map((item) => item.dish.prepTimeMins)
      );
      const userCoords = getUserCoords(req.user, details.restaurant.city);
      const etaMins = computeEtaMins(
        maxPrepMins,
        userCoords.lat,
        userCoords.lng,
        details.restaurant.lat,
        details.restaurant.lng
      );

      const itemsJson: OrderItemSnapshot[] = details.items.map((item) => ({
        dishId: item.dishId,
        name: item.dish.name,
        quantity: item.quantity,
        unitPriceInr: item.unitPriceInr,
        lineTotalInr: item.unitPriceInr * item.quantity,
        allergens: item.dish.allergens,
        isVeg: item.dish.isVeg,
        isJain: item.dish.isJain,
        isEgg: item.dish.isEgg,
      }));

      const { order, event } = await store.createOrderFromConfirmation({
        userId: req.user!.id,
        restaurantId: details.restaurant.id,
        totalInr: pricing.totalInr,
        etaMins,
        itemsJson,
        confirmationId: confirmation.id,
        now,
      });

      simulator.emitUpdate({ order, event });

      res.status(201).json({ order, events: [event] });
    } catch (err) {
      if (err instanceof Error && err.message === "CONFIRMATION_ALREADY_USED") {
        res.status(409).json({
          error: "Confirmation ID has already been used",
          code: "CONFIRMATION_ALREADY_USED",
        });
        return;
      }
      if (err instanceof Error && err.message === "CONFIRMATION_NOT_FOUND") {
        res.status(404).json({
          error: "Confirmation not found",
          code: "CONFIRMATION_NOT_FOUND",
        });
        return;
      }
      next(err);
    }
  });

  app.get("/api/orders", requireAuth, async (req, res, next) => {
    try {
      const list = await store.listOrdersByUser(req.user!.id);
      res.json({ orders: list, count: list.length });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/orders/:id", requireAuth, async (req, res, next) => {
    try {
      const order = await store.getOrderById(
        paramString(req.params.id),
        req.user!.id
      );
      if (!order) {
        res.status(404).json({ error: "Order not found" });
        return;
      }
      const events = await store.getOrderEvents(order.id, req.user!.id);
      res.json({ order, events });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/orders/:id/cancel", requireAuth, async (req, res, next) => {
    try {
      const order = await store.getOrderById(
        paramString(req.params.id),
        req.user!.id
      );
      if (!order) {
        res.status(404).json({ error: "Order not found" });
        return;
      }
      if (
        !(CANCELLABLE_STATUSES as readonly string[]).includes(order.status)
      ) {
        res.status(409).json({
          error: `Order cannot be cancelled while in status ${order.status}.`,
          code: "ORDER_NOT_CANCELLABLE",
          status: order.status,
        });
        return;
      }

      const result = await store.transitionOrderStatus({
        orderId: order.id,
        userId: req.user!.id,
        nextStatus: "CANCELLED",
        note: "Order cancelled by user.",
        allowedFrom: CANCELLABLE_STATUSES,
      });
      if (!result) {
        res.status(409).json({
          error: "Order could not be cancelled due to a concurrent status update.",
          code: "ORDER_NOT_CANCELLABLE",
        });
        return;
      }

      simulator.emitUpdate(result);
      res.json({ order: result.order, event: result.event });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/orders/:id/stream", requireAuth, async (req, res, next) => {
    try {
      const order = await store.getOrderById(
        paramString(req.params.id),
        req.user!.id
      );
      if (!order) {
        res.status(404).json({ error: "Order not found" });
        return;
      }
      const events = await store.getOrderEvents(order.id, req.user!.id);

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders();

      const writeEvent = (eventName: string, data: unknown) => {
        res.write(`event: ${eventName}\n`);
        res.write(`data: ${JSON.stringify(data)}\n\n`);
      };

      writeEvent("snapshot", { order, events });

      if (order.status === "DELIVERED" || order.status === "CANCELLED") {
        res.end();
        return;
      }

      const unsubscribe = simulator.subscribe(order.id, (update) => {
        writeEvent("status", update);
        if (
          update.order.status === "DELIVERED" ||
          update.order.status === "CANCELLED"
        ) {
          unsubscribe();
          res.end();
        }
      });

      const keepAlive = setInterval(() => {
        res.write(": keep-alive\n\n");
      }, 15_000);
      keepAlive.unref();

      req.on("close", () => {
        clearInterval(keepAlive);
        unsubscribe();
      });
    } catch (err) {
      next(err);
    }
  });

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error("[api] Unhandled error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  );

  return app;
}
