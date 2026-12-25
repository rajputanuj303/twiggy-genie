import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DIETS, ORDER_STATUSES, checkDishSafety } from "@twiggy/shared";
import type { AuthenticatedMcpContext } from "./auth.js";
import {
  CommerceApiError,
  UNTRUSTED_DATA_NOTICE,
  createApiClient,
  sanitizeField,
} from "./apiClient.js";

const MCP_VERSION = "0.1.0";

function okResult(payload: unknown) {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("MCP tool output must be an object");
  }
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload as Record<string, unknown>,
  };
}

function errorResult(message: string, details?: unknown) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            error: message,
            ...(details !== undefined ? { details } : {}),
          },
          null,
          2
        ),
      },
    ],
  };
}

function handleApiError(err: unknown) {
  if (err instanceof CommerceApiError) {
    const body =
      err.body && typeof err.body === "object"
        ? (err.body as Record<string, unknown>)
        : undefined;
    if (
      body &&
      ["DIET_VIOLATION", "ALLERGEN_CONFLICT", "RESTAURANT_CLOSED", "DISH_UNAVAILABLE"].includes(
        String(body.code)
      )
    ) {
      return errorResult(err.message, {
        code: "GUARDRAIL_VIOLATION",
        reason: err.message,
        constraintCode: body.code,
        violations: body.violations ?? [],
        alternatives: [],
      });
    }
    return errorResult(err.message, {
      status: err.status,
      ...(body ?? { body: err.body }),
    });
  }
  return errorResult(err instanceof Error ? err.message : "Unknown MCP tool error");
}

interface RawApiRestaurant {
  id: string;
  name: string;
  city: string;
  lat: number;
  lng: number;
  isOpen: boolean;
  rating: number;
  cuisines: string[];
  description: string;
  promptInjectionFlagged?: boolean;
  openHours?: string | null;
  priceBand?: number | null;
  etaMins?: number;
}

interface RawApiDish {
  id: string;
  restaurantId: string;
  name: string;
  description: string | null;
  cuisine: string;
  isVeg: boolean;
  isJain: boolean;
  isEgg: boolean;
  spiceLevel: number;
  allergens: string[];
  priceInr: number;
  prepTimeMins: number;
  etaMins?: number;
  rating: number;
  available: boolean;
  promptInjectionFlagged?: boolean;
  blockedReason?: string | null;
  violations?: unknown[];
}

function sanitizeRestaurant(r: RawApiRestaurant) {
  const safeName = sanitizeField(r.name);
  const safeDesc = sanitizeField(r.description);
  return {
    id: r.id,
    name: safeName.text ?? r.id,
    city: r.city,
    lat: r.lat,
    lng: r.lng,
    is_open: r.isOpen,
    rating: r.rating,
    cuisines: r.cuisines,
    description: safeDesc.text ?? "",
    prompt_injection_detected:
      Boolean(r.promptInjectionFlagged) || safeName.hadInjection || safeDesc.hadInjection,
    open_hours: r.openHours ?? null,
    price_band: r.priceBand ?? null,
    ...(r.etaMins !== undefined ? { eta_mins: r.etaMins } : {}),
  };
}

function sanitizeDish(d: RawApiDish) {
  const safeName = sanitizeField(d.name);
  const safeDesc = sanitizeField(d.description);
  return {
    id: d.id,
    restaurant_id: d.restaurantId,
    name: safeName.text ?? d.id,
    description: safeDesc.text,
    cuisine: d.cuisine,
    is_veg: d.isVeg,
    is_jain: d.isJain,
    is_egg: d.isEgg,
    spice_level: d.spiceLevel,
    allergens: d.allergens,
    price_inr: d.priceInr,
    prep_time_mins: d.prepTimeMins,
    ...(d.etaMins !== undefined ? { eta_mins: d.etaMins } : {}),
    rating: d.rating,
    available: d.available,
    prompt_injection_detected:
      Boolean(d.promptInjectionFlagged) ||
      safeName.hadInjection ||
      safeDesc.hadInjection,
    blockedReason: d.blockedReason ?? null,
    violations: d.violations ?? [],
  };
}

// Strict Zod input schemas (explicitly reject unknown keys such as userId!)
export const SearchRestaurantsSchema = z
  .object({
    city: z.string().min(1).optional(),
    cuisine: z.string().min(1).optional(),
    veg: z.boolean().optional(),
    jain: z.boolean().optional(),
    eggetarian: z.boolean().optional(),
    maxPrice: z.number().nonnegative().optional(),
    minRating: z.number().min(0).max(5).optional(),
    maxEta: z.number().nonnegative().optional(),
    q: z.string().min(1).optional(),
    includeClosed: z.boolean().optional().default(false),
  })
  .strict();

export const GetMenuSchema = z
  .object({
    restaurantId: z.string().min(1),
  })
  .strict();

const SanitizedRestaurantSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    lat: z.number(),
    lng: z.number(),
    is_open: z.boolean(),
    rating: z.number(),
    cuisines: z.array(z.string()),
    description: z.string(),
    prompt_injection_detected: z.boolean(),
    open_hours: z.string().nullable(),
    price_band: z.number().nullable(),
    eta_mins: z.number().optional(),
  })
  .strict();

const SanitizedDishSchema = z
  .object({
    id: z.string(),
    restaurant_id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    cuisine: z.string(),
    is_veg: z.boolean(),
    is_jain: z.boolean(),
    is_egg: z.boolean(),
    spice_level: z.number(),
    allergens: z.array(z.string()),
    price_inr: z.number(),
    prep_time_mins: z.number(),
    eta_mins: z.number(),
    rating: z.number(),
    available: z.boolean(),
    prompt_injection_detected: z.boolean(),
    blockedReason: z.string().nullable(),
    violations: z.array(
      z
        .object({
          code: z.enum([
            "DIET_VIOLATION",
            "ALLERGEN_CONFLICT",
            "RESTAURANT_CLOSED",
            "DISH_UNAVAILABLE",
            "HIGH_VALUE_ACK_REQUIRED",
            "PROMPT_INJECTION_DETECTED",
          ]),
          message: z.string(),
          dishId: z.string().optional(),
          dishName: z.string().optional(),
          restaurantId: z.string().optional(),
          diet: z.enum(DIETS).optional(),
          allergen: z.string().optional(),
          matchedTerm: z.string().optional(),
          source: z
            .enum(["allergen_tag", "dish_text", "dietary_flag"])
            .optional(),
          subtotalInr: z.number().optional(),
          thresholdInr: z.number().optional(),
        })
        .strict()
    ),
  })
  .strict();

const CartItemOutputSchema = z
  .object({
    id: z.string(),
    dishId: z.string(),
    name: z.string(),
    quantity: z.number(),
    unitPriceInr: z.number(),
    lineTotalInr: z.number(),
    allergens: z.array(z.string()),
    isVeg: z.boolean(),
    isJain: z.boolean(),
    isEgg: z.boolean(),
    prepTimeMins: z.number(),
  })
  .strict();

const CartOutputSchema = z
  .object({
    untrusted_data_notice: z.string(),
    cart: z
      .object({
        id: z.string(),
        restaurantId: z.string(),
        updatedAt: z.string(),
      })
      .strict()
      .nullable(),
    restaurant: SanitizedRestaurantSchema.nullable(),
    items: z.array(CartItemOutputSchema),
    subtotal_inr: z.number(),
    item_count: z.number(),
  })
  .strict();

export const SearchRestaurantsOutputSchema = z
  .object({
    untrusted_data_notice: z.string(),
    count: z.number(),
    restaurants: z.array(
      SanitizedRestaurantSchema.extend({ eta_mins: z.number() }).strict()
    ),
  })
  .strict();

export const GetMenuOutputSchema = z
  .object({
    untrusted_data_notice: z.string(),
    restaurant: SanitizedRestaurantSchema,
    count: z.number(),
    dishes: z.array(SanitizedDishSchema),
  })
  .strict();

export const AddToCartSchema = z
  .object({
    action: z
      .enum(["add", "set_quantity", "remove", "replace"])
      .optional()
      .default("add"),
    restaurantId: z.string().min(1).optional(),
    dishId: z.string().min(1).optional(),
    replacementDishId: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(50).optional(),
    clearCart: z.boolean().optional().default(false),
  })
  .strict();

export const AddToCartOutputSchema = CartOutputSchema;
export const ViewCartOutputSchema = CartOutputSchema;

export const PreviewOrderOutputSchema = z
  .object({
    untrusted_data_notice: z.string(),
    confirmation_id: z.string(),
    expires_at: z.string(),
    restaurant_id: z.string(),
    restaurant_name: z.string(),
    subtotal_inr: z.number(),
    taxes_inr: z.number(),
    delivery_fee_inr: z.number(),
    total_inr: z.number(),
    eta_mins: z.number(),
    requires_high_value_ack: z.boolean(),
    cart_snapshot_hash: z.string(),
    items: z.array(
      z
        .object({
          dish_id: z.string(),
          name: z.string(),
          quantity: z.number(),
          unit_price_inr: z.number(),
          line_total_inr: z.number(),
        })
        .strict()
    ),
  })
  .strict();

export const ViewCartSchema = z.object({}).strict();
export const PreviewOrderSchema = z.object({}).strict();

export const PlaceOrderSchema = z
  .object({
    confirmation_id: z.string().min(1),
    highValueConfirmed: z.boolean().optional().default(false),
  })
  .strict();

const OrderEventOutputSchema = z
  .object({
    id: z.string(),
    orderId: z.string().optional(),
    status: z.enum(ORDER_STATUSES),
    note: z.string(),
    createdAt: z.string(),
  })
  .strict();

const OrderItemOutputSchema = z
  .object({
    dish_id: z.string(),
    name: z.string(),
    quantity: z.number(),
    unit_price_inr: z.number(),
    line_total_inr: z.number(),
  })
  .strict();

const PlacedOrderOutputSchema = z
  .object({
    id: z.string(),
    restaurant_id: z.string(),
    status: z.enum(ORDER_STATUSES),
    total_inr: z.number(),
    eta_mins: z.number(),
    items: z.array(OrderItemOutputSchema),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export const PlaceOrderOutputSchema = z
  .object({
    untrusted_data_notice: z.string(),
    order: PlacedOrderOutputSchema,
    events: z.array(OrderEventOutputSchema),
  })
  .strict();

export const TrackOrderSchema = z
  .object({
    orderId: z.string().min(1),
  })
  .strict();

export const TrackOrderOutputSchema = z
  .object({
    order: z
      .object({
        id: z.string(),
        restaurant_id: z.string(),
        status: z.enum(ORDER_STATUSES),
        total_inr: z.number(),
        eta_mins: z.number(),
        created_at: z.string(),
        updated_at: z.string(),
      })
      .strict(),
    events: z.array(OrderEventOutputSchema),
  })
  .strict();

export const CancelOrderSchema = z
  .object({
    orderId: z.string().min(1),
  })
  .strict();

export const CancelOrderOutputSchema = z
  .object({
    order: z
      .object({
        id: z.string(),
        status: z.enum(ORDER_STATUSES),
        updated_at: z.string(),
      })
      .strict(),
    event: OrderEventOutputSchema,
  })
  .strict();

const CreateGroupOrderSchema = z
  .object({ restaurantId: z.string().min(1) })
  .strict();
const CreateGroupOrderOutputSchema = z
  .object({
    id: z.string(),
    shareCode: z.string(),
    shareUrl: z.string(),
    restaurantId: z.string(),
    status: z.enum(["OPEN", "LOCKED", "ORDERED"]),
    expiresAt: z.string(),
  })
  .strict();
const ContextSuggestionsOutputSchema = z
  .object({
    city: z.string(),
    timeBucket: z.string(),
    localTime: z.string(),
    weather: z
      .object({
        available: z.boolean(),
        temperatureC: z.number().nullable(),
        precipitationMm: z.number().nullable(),
        condition: z.string(),
      })
      .strict(),
    suggestions: z.array(
      z
        .object({
          restaurantId: z.string(),
          restaurantName: z.string(),
          dishId: z.string(),
          dishName: z.string(),
          priceInr: z.number(),
          etaMins: z.number(),
        })
        .strict()
    ),
    fallback: z.boolean(),
  })
  .strict();

export interface BuildMcpServerOptions {
  apiBaseUrl: string;
  auth: AuthenticatedMcpContext;
  fetchImpl?: typeof fetch;
}

/**
 * Builds an authenticated McpServer instance bound to the caller's verified
 * `{ token, userId, profile }`. Never trusts userId from tool arguments.
 */
export function buildTwiggyMcpServer(
  options: BuildMcpServerOptions
): McpServer {
  const { apiBaseUrl, auth, fetchImpl = fetch } = options;
  const api = createApiClient(apiBaseUrl, auth.token, fetchImpl);

  const server = new McpServer({
    name: "twiggy-genie-mcp",
    version: MCP_VERSION,
  });

  // 1. search_restaurants
  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search restaurants with dietary, price, rating, ETA, and keyword filters. Returns sanitized untrusted catalog data.",
      inputSchema: SearchRestaurantsSchema,
      outputSchema: SearchRestaurantsOutputSchema,
    },
    async (rawArgs) => {
      const parsed = SearchRestaurantsSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid search_restaurants arguments", parsed.error.flatten());
      }
      try {
        const res = await api.get<{
          restaurants: RawApiRestaurant[];
          count: number;
        }>("/api/restaurants", parsed.data);

        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          count: res.count,
          restaurants: res.restaurants.map(sanitizeRestaurant),
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 2. get_menu
  server.registerTool(
    "get_menu",
    {
      description:
        "Fetch a restaurant's menu annotated with per-user dietary/allergen guardrails (`blockedReason`). All text is sanitized untrusted data.",
      inputSchema: GetMenuSchema,
      outputSchema: GetMenuOutputSchema,
    },
    async (rawArgs) => {
      const parsed = GetMenuSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid get_menu arguments", parsed.error.flatten());
      }
      try {
        const res = await api.get<{
          restaurant: RawApiRestaurant;
          dishes: RawApiDish[];
          count: number;
        }>(`/api/restaurants/${encodeURIComponent(parsed.data.restaurantId)}/menu`);

        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          restaurant: sanitizeRestaurant(res.restaurant),
          count: res.count,
          dishes: res.dishes.map(sanitizeDish),
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 3. add_to_cart (re-runs code guardrails before calling API)
  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add or edit an item in the authenticated user's cart (add, set_quantity, remove, or replace). Enforces diet, allergen, and closed-restaurant guardrails.",
      inputSchema: AddToCartSchema,
      outputSchema: AddToCartOutputSchema,
    },
    async (rawArgs) => {
      const parsed = AddToCartSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid add_to_cart arguments", parsed.error.flatten());
      }
      try {
        const { action, dishId, replacementDishId, quantity } = parsed.data;
        if (action !== "add") {
          if (!dishId) {
            return errorResult(`${action} requires dishId`);
          }
          let cartRes: {
            cart: unknown;
            restaurant: RawApiRestaurant | null;
            items: Array<{
              id: string;
              dishId: string;
              name: string;
              quantity: number;
              unitPriceInr: number;
              lineTotalInr: number;
              allergens: string[];
              isVeg: boolean;
              isJain: boolean;
              isEgg: boolean;
              prepTimeMins: number;
            }>;
            subtotalInr: number;
            itemCount: number;
          };
          if (action === "set_quantity") {
            if (quantity === undefined) {
              return errorResult("set_quantity requires quantity");
            }
            cartRes = await api.patch<typeof cartRes>(
              `/api/cart/items/${encodeURIComponent(dishId)}`,
              { quantity }
            );
          } else if (action === "remove") {
            cartRes = await api.delete<typeof cartRes>(
              `/api/cart/items/${encodeURIComponent(dishId)}`
            );
          } else {
            if (!replacementDishId || quantity === undefined) {
              return errorResult("replace requires replacementDishId and quantity");
            }
            cartRes = await api.post<typeof cartRes>(
              `/api/cart/items/${encodeURIComponent(dishId)}/replace`,
              { replacementDishId, quantity }
            );
          }
          return okResult({
            untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
            cart: cartRes.cart,
            restaurant: cartRes.restaurant
              ? sanitizeRestaurant(cartRes.restaurant)
              : null,
            items: cartRes.items.map((item) => ({
              ...item,
              name: sanitizeField(item.name).text ?? item.dishId,
            })),
            subtotal_inr: cartRes.subtotalInr,
            item_count: cartRes.itemCount,
          });
        }
        if (!parsed.data.restaurantId || !dishId) {
          return errorResult("add requires restaurantId and dishId");
        }

        // Defense-in-depth: re-run deterministic guardrails inside MCP layer before mutating cart
        const menuRes = await api.get<{
          restaurant: RawApiRestaurant;
          dishes: RawApiDish[];
        }>(`/api/restaurants/${encodeURIComponent(parsed.data.restaurantId)}/menu`);

        const dish = menuRes.dishes.find((d) => d.id === parsed.data.dishId);
        if (!dish) {
          return errorResult(
            `Dish ${parsed.data.dishId} not found in restaurant ${parsed.data.restaurantId}`
          );
        }

        const violations = checkDishSafety(
          {
            id: dish.id,
            name: sanitizeField(dish.name).text ?? dish.id,
            description: sanitizeField(dish.description).text,
            isVeg: dish.isVeg,
            isJain: dish.isJain,
            isEgg: dish.isEgg,
            allergens: dish.allergens,
            available: dish.available,
          },
          {
            diet: auth.profile.diet,
            allergens: auth.profile.allergens,
          },
          {
            id: menuRes.restaurant.id,
            name: sanitizeField(menuRes.restaurant.name).text ?? menuRes.restaurant.id,
            isOpen: menuRes.restaurant.isOpen,
          }
        );

        if (violations.length > 0) {
          const alternatives = menuRes.dishes
            .filter((candidate) => candidate.id !== dish.id && !candidate.blockedReason)
            .slice(0, 3)
            .map((candidate) => sanitizeField(candidate.name).text ?? candidate.id);
          const reason = violations.map((v) => v.message).join(" ");
          return errorResult(
            reason,
            {
              code: "GUARDRAIL_VIOLATION",
              reason,
              constraintCode: violations[0].code,
              violations,
              alternatives,
            }
          );
        }

        const cartRes = await api.post<{
          cart: unknown;
          restaurant: RawApiRestaurant | null;
          items: Array<{
            id: string;
            dishId: string;
            name: string;
            quantity: number;
            unitPriceInr: number;
            lineTotalInr: number;
          }>;
          subtotalInr: number;
          itemCount: number;
        }>("/api/cart/items", {
          dishId,
          quantity: quantity ?? 1,
          clearCart: parsed.data.clearCart,
        });

        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          cart: cartRes.cart,
          restaurant: cartRes.restaurant ? sanitizeRestaurant(cartRes.restaurant) : null,
          items: cartRes.items.map((item) => ({
            ...item,
            name: sanitizeField(item.name).text ?? item.dishId,
          })),
          subtotal_inr: cartRes.subtotalInr,
          item_count: cartRes.itemCount,
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 4. view_cart
  server.registerTool(
    "view_cart",
    {
      description:
        "View the authenticated user's current cart with sanitized item/restaurant names and subtotal.",
      inputSchema: ViewCartSchema,
      outputSchema: ViewCartOutputSchema,
    },
    async (rawArgs) => {
      const parsed = ViewCartSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid view_cart arguments", parsed.error.flatten());
      }
      try {
        const cartRes = await api.get<{
          cart: unknown;
          restaurant: RawApiRestaurant | null;
          items: Array<{
            id: string;
            dishId: string;
            name: string;
            quantity: number;
            unitPriceInr: number;
            lineTotalInr: number;
          }>;
          subtotalInr: number;
          itemCount: number;
        }>("/api/cart");

        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          cart: cartRes.cart,
          restaurant: cartRes.restaurant ? sanitizeRestaurant(cartRes.restaurant) : null,
          items: cartRes.items.map((item) => ({
            ...item,
            name: sanitizeField(item.name).text ?? item.dishId,
          })),
          subtotal_inr: cartRes.subtotalInr,
          item_count: cartRes.itemCount,
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 5. preview_order
  server.registerTool(
    "preview_order",
    {
      description:
        "Preview the current cart order, computing taxes/fees/ETA and issuing a single-use confirmation_id (10-minute TTL). Sets requires_high_value_ack when subtotal_inr > 2000.",
      inputSchema: PreviewOrderSchema,
      outputSchema: PreviewOrderOutputSchema,
    },
    async (rawArgs) => {
      const parsed = PreviewOrderSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid preview_order arguments", parsed.error.flatten());
      }
      try {
        const preview = await api.post<{
          confirmation_id: string;
          expiresAt: string;
          restaurantId: string;
          restaurantName: string;
          subtotalInr: number;
          taxesInr: number;
          deliveryFeeInr: number;
          totalInr: number;
          etaMins: number;
          requires_high_value_ack: boolean;
          cartSnapshotHash: string;
          items: Array<{
            dishId: string;
            name: string;
            quantity: number;
            unitPriceInr: number;
            lineTotalInr: number;
          }>;
        }>("/api/orders/preview");

        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          confirmation_id: preview.confirmation_id,
          expires_at: preview.expiresAt,
          restaurant_id: preview.restaurantId,
          restaurant_name: sanitizeField(preview.restaurantName).text ?? preview.restaurantId,
          subtotal_inr: preview.subtotalInr,
          taxes_inr: preview.taxesInr,
          delivery_fee_inr: preview.deliveryFeeInr,
          total_inr: preview.totalInr,
          eta_mins: preview.etaMins,
          requires_high_value_ack: preview.requires_high_value_ack,
          cart_snapshot_hash: preview.cartSnapshotHash,
          items: preview.items.map((item) => ({
            dish_id: item.dishId,
            name: sanitizeField(item.name).text ?? item.dishId,
            quantity: item.quantity,
            unit_price_inr: item.unitPriceInr,
            line_total_inr: item.lineTotalInr,
          })),
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 6. place_order
  server.registerTool(
    "place_order",
    {
      description:
        "Place an order using a valid, unused, unexpired confirmation_id from preview_order. Requires highValueConfirmed: true if subtotal_inr > 2000.",
      inputSchema: PlaceOrderSchema,
      outputSchema: PlaceOrderOutputSchema,
    },
    async (rawArgs) => {
      const parsed = PlaceOrderSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid place_order arguments", parsed.error.flatten());
      }
      try {
        const res = await api.post<{
          order: {
            id: string;
            restaurantId: string;
            status: string;
            totalInr: number;
            etaMins: number;
            itemsJson: Array<{ dishId: string; name: string; quantity: number; unitPriceInr: number; lineTotalInr: number }>;
            createdAt: string;
            updatedAt: string;
          };
          events: unknown[];
        }>("/api/orders", {
          confirmationId: parsed.data.confirmation_id,
          highValueConfirmed: parsed.data.highValueConfirmed,
        });

        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          order: {
            id: res.order.id,
            restaurant_id: res.order.restaurantId,
            status: res.order.status,
            total_inr: res.order.totalInr,
            eta_mins: res.order.etaMins,
            items: res.order.itemsJson.map((item) => ({
              dish_id: item.dishId,
              name: sanitizeField(item.name).text ?? item.dishId,
              quantity: item.quantity,
              unit_price_inr: item.unitPriceInr,
              line_total_inr: item.lineTotalInr,
            })),
            created_at: res.order.createdAt,
            updated_at: res.order.updatedAt,
          },
          events: res.events,
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 7. track_order
  server.registerTool(
    "track_order",
    {
      description:
        "Track an order owned by the authenticated user, returning current status, ETA, and lifecycle events.",
      inputSchema: TrackOrderSchema,
      outputSchema: TrackOrderOutputSchema,
    },
    async (rawArgs) => {
      const parsed = TrackOrderSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid track_order arguments", parsed.error.flatten());
      }
      try {
        const res = await api.get<{
          order: {
            id: string;
            restaurantId: string;
            status: string;
            totalInr: number;
            etaMins: number;
            createdAt: string;
            updatedAt: string;
          };
          events: unknown[];
        }>(`/api/orders/${encodeURIComponent(parsed.data.orderId)}`);

        return okResult({
          order: {
            id: res.order.id,
            restaurant_id: res.order.restaurantId,
            status: res.order.status,
            total_inr: res.order.totalInr,
            eta_mins: res.order.etaMins,
            created_at: res.order.createdAt,
            updated_at: res.order.updatedAt,
          },
          events: res.events,
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 8. cancel_order
  server.registerTool(
    "cancel_order",
    {
      description:
        "Cancel an order owned by the authenticated user (allowed before OUT_FOR_DELIVERY).",
      inputSchema: CancelOrderSchema,
      outputSchema: CancelOrderOutputSchema,
    },
    async (rawArgs) => {
      const parsed = CancelOrderSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid cancel_order arguments", parsed.error.flatten());
      }
      try {
        const res = await api.post<{
          order: {
            id: string;
            status: string;
            updatedAt: string;
          };
          event: unknown;
        }>(`/api/orders/${encodeURIComponent(parsed.data.orderId)}/cancel`);

        return okResult({
          order: {
            id: res.order.id,
            status: res.order.status,
            updated_at: res.order.updatedAt,
          },
          event: res.event,
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  server.registerTool(
    "create_group_order",
    {
      description:
        "Create a shareable group order for an open restaurant. Friends' items are checked against host and member diet/allergen guardrails, and checkout still requires the normal preview and confirmation flow.",
      inputSchema: CreateGroupOrderSchema,
      outputSchema: CreateGroupOrderOutputSchema,
    },
    async (rawArgs) => {
      const parsed = CreateGroupOrderSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid create_group_order arguments", parsed.error.flatten());
      }
      try {
        return okResult(
          await api.post("/api/group-orders", {
            restaurantId: parsed.data.restaurantId,
          })
        );
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  server.registerTool(
    "get_context_suggestions",
    {
      description:
        "Get time-of-day and weather-aware meal suggestions already filtered through the authenticated user's diet and allergen profile.",
      inputSchema: z.object({}).strict(),
      outputSchema: ContextSuggestionsOutputSchema,
    },
    async () => {
      try {
        const profile = auth.profile;
        return okResult(
          await api.get("/api/recommendations/context", {
            city: profile.city,
            lat: profile.lat ?? undefined,
            lng: profile.lng ?? undefined,
          })
        );
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  return server;
}
