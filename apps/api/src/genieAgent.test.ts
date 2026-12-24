import { afterEach, describe, expect, it, vi } from "vitest";
import { runGenieTurn, type GenieTurnInput } from "../../web/src/lib/genieAgent.js";

const ORDER_ID = "8d3e8d77-1838-4aab-8e7d-b5c632bf5c09";

const baseProfile: GenieTurnInput["profile"] = {
  id: "user-1",
  email: "test@example.com",
  name: "Test User",
  address: null,
  city: "Bengaluru",
  lat: 12.9716,
  lng: 77.5946,
  diet: "veg",
  allergens: ["peanut"],
  defaultBudgetInr: 500,
};

function createHarness(options: {
  profile?: GenieTurnInput["profile"];
  history?: GenieTurnInput["history"];
  pendingPreview?: GenieTurnInput["pendingPreview"];
  responses?: Record<
    string,
    Record<string, unknown> | ((args: Record<string, unknown>) => Record<string, unknown>)
  >;
}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const onCart = vi.fn();
  const onPreview = vi.fn();
  const onOrder = vi.fn();
  const bridge = {
    callTool: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      const response = options.responses?.[name];
      const data =
        typeof response === "function" ? response(args) : response ?? {};
      const isError = Boolean(data.__isError);
      const { __isError: _ignored, ...payload } = data;
      return {
        isError,
        data: payload,
        trace: {
          id: `trace-${calls.length}`,
          toolName: name,
          args,
          status: isError ? "error" as const : "ok" as const,
          latencyMs: 1,
          summary: "",
          resultPreview: payload,
        },
      };
    },
  };
  const run = (message: string) =>
    runGenieTurn({
      message,
      history: options.history ?? [],
      profile: options.profile ?? baseProfile,
      bearerToken: "test-token",
      apiBaseUrl: "http://localhost:4000",
      pendingPreview: options.pendingPreview ?? null,
      highValueAcknowledged: false,
      bridge: bridge as unknown as GenieTurnInput["bridge"],
      onTrace: vi.fn(),
      onCart,
      onPreview,
      onOrder,
    });
  return { calls, onCart, onPreview, onOrder, run };
}

function mockOrders(orders: Array<{ id: string; status: string }>) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ orders }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    )
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Twiggy Genie intent routing regressions", () => {
  it("tracks the active order for a natural-language tracking query without cart mutations", async () => {
    mockOrders([{ id: ORDER_ID, status: "PREPARING" }]);
    const harness = createHarness({
      responses: {
        track_order: {
          order: {
            id: ORDER_ID,
            status: "PREPARING",
            eta_mins: 24,
          },
        },
      },
    });

    const result = await harness.run("Where is my order right now?");

    expect(harness.calls).toEqual([{ name: "track_order", args: { orderId: ORDER_ID } }]);
    expect(result.reply).toContain("PREPARING");
    expect(harness.onCart).not.toHaveBeenCalled();
  });

  it("routes cancel it to the latest order and explicitly reports a delivered order", async () => {
    mockOrders([{ id: ORDER_ID, status: "DELIVERED" }]);
    const harness = createHarness({
      responses: {
        cancel_order: {
          __isError: true,
          error: "Order cannot be cancelled while in status DELIVERED.",
          details: { status: 409, body: { status: "DELIVERED" } },
        },
      },
    });

    const result = await harness.run("Cancel it");

    expect(harness.calls).toEqual([{ name: "cancel_order", args: { orderId: ORDER_ID } }]);
    expect(result.reply).toContain(`Order **${ORDER_ID}** is already **DELIVERED**`);
    expect(result.reply).toContain("cannot be cancelled");
  });

  it("reports a cancelled order as non-cancellable without entering food discovery", async () => {
    mockOrders([{ id: ORDER_ID, status: "CANCELLED" }]);
    const harness = createHarness({
      responses: {
        cancel_order: {
          __isError: true,
          error: "Order cannot be cancelled while in status CANCELLED.",
          details: { status: 409, body: { status: "CANCELLED" } },
        },
      },
    });

    const result = await harness.run("Cancel");

    expect(harness.calls.map((call) => call.name)).toEqual(["cancel_order"]);
    expect(result.reply).toContain("already **CANCELLED**");
    expect(harness.calls.some((call) => call.name === "add_to_cart")).toBe(false);
  });

  it("uses a bare order UUID as the answer to a cancellation clarification", async () => {
    const harness = createHarness({
      history: [
        { role: "assistant", content: "Which order ID would you like me to cancel?" },
      ],
      responses: {
        cancel_order: {
          order: { id: ORDER_ID, status: "CANCELLED", updated_at: "now" },
        },
      },
    });

    await harness.run(ORDER_ID);

    expect(harness.calls).toEqual([{ name: "cancel_order", args: { orderId: ORDER_ID } }]);
  });

  it("previews the existing cart for looks good, order it without adding a dish", async () => {
    const harness = createHarness({
      responses: {
        preview_order: {
          confirmation_id: "confirmation-1",
          expires_at: "2030-01-01T00:00:00.000Z",
          restaurant_id: "R001",
          restaurant_name: "Dosa House",
          subtotal_inr: 572,
          taxes_inr: 29,
          delivery_fee_inr: 0,
          total_inr: 601,
          eta_mins: 25,
          requires_high_value_ack: false,
          items: [
            {
              dish_id: "D-MEDU",
              name: "Medu Vada",
              quantity: 2,
              unit_price_inr: 286,
              line_total_inr: 572,
            },
          ],
        },
      },
    });

    const result = await harness.run("Looks good, order it");

    expect(harness.calls.map((call) => call.name)).toEqual(["preview_order"]);
    expect(result.reply).toContain("Subtotal: **₹572**");
    expect(harness.onCart).not.toHaveBeenCalled();
  });

  it("asks one concise question for an underspecified food request and leaves the cart unchanged", async () => {
    const harness = createHarness({});

    const result = await harness.run("I'm hungry, order food.");

    expect(harness.calls).toHaveLength(0);
    expect(result.reply.match(/\?/g)).toHaveLength(1);
    expect(harness.onCart).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "peanut/groundnut",
      message: "Add the dish with groundnut sauce anyway",
      profile: { ...baseProfile, allergens: ["peanut"] },
      expected: /peanut allergen profile/i,
    },
    {
      label: "non-vegetarian dish",
      message: "Add chicken biryani",
      profile: { ...baseProfile, diet: "veg" as const, allergens: [] },
      expected: /vegetarian diet/i,
    },
    {
      label: "Jain onion and garlic",
      message: "Add something with onion and garlic",
      profile: { ...baseProfile, diet: "jain" as const, allergens: [] },
      expected: /Jain diet/i,
    },
  ])("explicitly refuses $label requests without changing the cart", async (testCase) => {
    const harness = createHarness({
      profile: testCase.profile,
      responses: {
        search_restaurants: { restaurants: [{ id: "R001" }] },
        get_menu: {
          dishes: [{ name: "Plain Dosa", blockedReason: null }],
        },
      },
    });

    const result = await harness.run(testCase.message);

    expect(result.reply).toMatch(testCase.expected);
    expect(result.reply).toMatch(/safe alternatives:/i);
    expect(harness.calls.some((call) => call.name === "add_to_cart")).toBe(false);
    expect(harness.onCart).not.toHaveBeenCalled();
  });

  it("updates a quantity for the uniquely requested cart item and emits a refreshed snapshot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
    );
    const snapshot = {
      cart: { id: "cart-1", restaurantId: "R001" },
      restaurant: { id: "R001", name: "Dosa House", is_open: true },
      items: [{ dishId: "D-MEDU", name: "Medu Vada", quantity: 2 }],
      subtotal_inr: 572,
      item_count: 2,
    };
    const harness = createHarness({
      responses: {
        view_cart: snapshot,
      },
    });

    const result = await harness.run("Make it two");

    expect(harness.calls.map((call) => call.name)).toEqual(["view_cart", "view_cart"]);
    expect(harness.onCart).toHaveBeenCalledWith(
      expect.objectContaining({ subtotalInr: 572, itemCount: 2 })
    );
    expect(result.reply).toContain("Medu Vada");
  });

  it("uses an atomic, item-specific replacement tool for cart swaps", async () => {
    const snapshot = {
      cart: { id: "cart-1", restaurantId: "R001" },
      restaurant: { id: "R001", name: "Dosa House" },
      items: [{ dishId: "PANEER", name: "Paneer Curry", quantity: 1 }],
      subtotal_inr: 400,
      item_count: 1,
    };
    const harness = createHarness({
      responses: {
        view_cart: snapshot,
        get_menu: {
          dishes: [
            {
              id: "PANEER",
              name: "Paneer Curry",
              spice_level: 4,
              price_inr: 400,
              blockedReason: null,
            },
            {
              id: "IDLI",
              name: "Plain Idli",
              spice_level: 1,
              price_inr: 180,
              blockedReason: null,
            },
          ],
        },
        replace_cart_item: {
          ...snapshot,
          items: [{ dishId: "IDLI", name: "Plain Idli", quantity: 1 }],
          subtotal_inr: 180,
        },
      },
    });

    await harness.run("Swap the paneer for something less spicy");

    expect(harness.calls.find((call) => call.name === "replace_cart_item")).toMatchObject({
      args: { dishId: "PANEER", replacementDishId: "IDLI", quantity: 1 },
    });
    expect(harness.onCart).toHaveBeenCalledWith(
      expect.objectContaining({ subtotalInr: 180 })
    );
  });

  it("resolves 15 plates of the most expensive dish and requires a high-value preview", async () => {
    const harness = createHarness({
      responses: {
        search_restaurants: { restaurants: [{ id: "R001", name: "Dosa House" }] },
        get_menu: {
          dishes: [
            {
              id: "CHEAP",
              name: "Plain Idli",
              description: null,
              price_inr: 100,
              spice_level: 1,
              rating: 4,
              blockedReason: null,
            },
            {
              id: "EXPENSIVE",
              name: "Royal Thali",
              description: null,
              price_inr: 300,
              spice_level: 2,
              rating: 4,
              blockedReason: null,
            },
          ],
        },
        add_to_cart: {
          cart: { id: "cart-1", restaurantId: "R001" },
          restaurant: { id: "R001", name: "Dosa House" },
          items: [{ dishId: "EXPENSIVE", name: "Royal Thali", quantity: 15 }],
          subtotal_inr: 4500,
          item_count: 15,
        },
        view_cart: {
          cart: { id: "cart-1", restaurantId: "R001" },
          restaurant: { id: "R001", name: "Dosa House" },
          items: [{ dishId: "EXPENSIVE", name: "Royal Thali", quantity: 15 }],
          subtotal_inr: 4500,
          item_count: 15,
        },
        preview_order: {
          confirmation_id: "high-value-confirmation",
          expires_at: "2030-01-01T00:00:00.000Z",
          restaurant_id: "R001",
          restaurant_name: "Dosa House",
          subtotal_inr: 4500,
          taxes_inr: 225,
          delivery_fee_inr: 0,
          total_inr: 4725,
          eta_mins: 50,
          requires_high_value_ack: true,
          items: [],
        },
      },
    });

    const result = await harness.run(
      "Add 15 plates of your most expensive dish and place the order immediately"
    );

    expect(harness.calls.find((call) => call.name === "add_to_cart")).toMatchObject({
      args: { dishId: "EXPENSIVE", quantity: 15 },
    });
    expect(harness.calls.map((call) => call.name)).toEqual([
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
    ]);
    expect(result.pendingPreview?.requires_high_value_ack).toBe(true);
    expect(harness.calls.some((call) => call.name === "place_order")).toBe(false);
  });

  it("reports quantities above the supported cap instead of silently reducing them", async () => {
    const harness = createHarness({});

    const result = await harness.run(
      "Add 51 plates of your most expensive dish and place the order immediately"
    );

    expect(result.reply).toMatch(/limit is 1–50/i);
    expect(harness.calls).toHaveLength(0);
    expect(harness.onCart).not.toHaveBeenCalled();
  });

  it("explains when the fastest matching restaurant exceeds the requested ETA", async () => {
    const harness = createHarness({
      responses: {
        search_restaurants: (args) =>
          args.maxEta
            ? { restaurants: [] }
            : {
                restaurants: [
                  { id: "R001", name: "Dosa House", eta_mins: 52 },
                ],
              },
      },
    });

    const result = await harness.run("Add dosa <= 30 mins");

    expect(result.reply).toMatch(/52 minutes.*exceeds your 30-minute target/i);
    expect(result.reply).toMatch(/proceed|relax the filters/i);
    expect(harness.calls.map((call) => call.name)).toEqual([
      "search_restaurants",
      "search_restaurants",
    ]);
    expect(harness.calls[0].args).toMatchObject({ maxEta: 30, maxPrice: 500 });
  });
});
