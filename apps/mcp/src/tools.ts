import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkDishSafety } from "@twiggy/shared";
import type { AuthenticatedMcpContext } from "./auth.js";
import {
  CommerceApiError,
  UNTRUSTED_DATA_NOTICE,
  createApiClient,
  sanitizeField,
} from "./apiClient.js";

const MCP_VERSION = "0.1.0";

function okResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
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
    prompt_injection_detected: safeName.hadInjection || safeDesc.hadInjection,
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
    maxPrice: z.number().positive().optional(),
    minRating: z.number().min(0).max(5).optional(),
    maxEta: z.number().positive().optional(),
    q: z.string().min(1).optional(),
    includeClosed: z.boolean().optional().default(false),
  })
  .strict();

export const GetMenuSchema = z
  .object({
    restaurantId: z.string().min(1),
  })
  .strict();

export const AddToCartSchema = z
  .object({
    restaurantId: z.string().min(1),
    dishId: z.string().min(1),
    quantity: z.number().int().min(1).max(50).default(1),
    clearCart: z.boolean().optional().default(false),
  })
  .strict();

export const ReplaceCartItemSchema = z
  .object({
    dishId: z.string().min(1),
    replacementDishId: z.string().min(1),
    quantity: z.number().int().min(1).max(50),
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

export const TrackOrderSchema = z
  .object({
    orderId: z.string().min(1),
  })
  .strict();

export const CancelOrderSchema = z
  .object({
    orderId: z.string().min(1),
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
  server.tool(
    "search_restaurants",
    "Search restaurants with dietary, price, rating, ETA, and keyword filters. Returns sanitized untrusted catalog data.",
    SearchRestaurantsSchema.shape,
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
  server.tool(
    "get_menu",
    "Fetch a restaurant's menu annotated with per-user dietary/allergen guardrails (`blockedReason`). All text is sanitized untrusted data.",
    GetMenuSchema.shape,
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
  server.tool(
    "add_to_cart",
    "Add a dish to the authenticated user's cart. Enforces diet, allergen, and closed-restaurant guardrails deterministically in code.",
    AddToCartSchema.shape,
    async (rawArgs) => {
      const parsed = AddToCartSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid add_to_cart arguments", parsed.error.flatten());
      }
      try {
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
          dishId: parsed.data.dishId,
          quantity: parsed.data.quantity,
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

  // 4. replace_cart_item
  server.tool(
    "replace_cart_item",
    "Atomically replace one specific item in the authenticated user's cart and return the authoritative cart snapshot.",
    ReplaceCartItemSchema.shape,
    async (rawArgs) => {
      const parsed = ReplaceCartItemSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return errorResult("Invalid replace_cart_item arguments", parsed.error.flatten());
      }
      try {
        const result = await api.post<{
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
        }>(
          `/api/cart/items/${encodeURIComponent(parsed.data.dishId)}/replace`,
          {
            replacementDishId: parsed.data.replacementDishId,
            quantity: parsed.data.quantity,
          }
        );
        return okResult({
          untrusted_data_notice: UNTRUSTED_DATA_NOTICE,
          cart: result.cart,
          restaurant: result.restaurant ? sanitizeRestaurant(result.restaurant) : null,
          items: result.items.map((item) => ({
            ...item,
            name: sanitizeField(item.name).text ?? item.dishId,
          })),
          subtotal_inr: result.subtotalInr,
          item_count: result.itemCount,
        });
      } catch (err) {
        return handleApiError(err);
      }
    }
  );

  // 5. view_cart
  server.tool(
    "view_cart",
    "View the authenticated user's current cart with sanitized item/restaurant names and subtotal.",
    ViewCartSchema.shape,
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
  server.tool(
    "preview_order",
    "Preview the current cart order, computing taxes/fees/ETA and issuing a single-use confirmation_id (10-minute TTL). Sets requires_high_value_ack when subtotal_inr > 2000.",
    PreviewOrderSchema.shape,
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
  server.tool(
    "place_order",
    "Place an order using a valid, unused, unexpired confirmation_id from preview_order. Requires highValueConfirmed: true if subtotal_inr > 2000.",
    PlaceOrderSchema.shape,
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
  server.tool(
    "track_order",
    "Track an order owned by the authenticated user, returning current status, ETA, and lifecycle events.",
    TrackOrderSchema.shape,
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
  server.tool(
    "cancel_order",
    "Cancel an order owned by the authenticated user (allowed before OUT_FOR_DELIVERY).",
    CancelOrderSchema.shape,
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

  return server;
}
