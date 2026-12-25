import { describe, expect, it, vi } from "vitest";
import type { McpToolBridge, McpBridgeCallResult } from "./mcpBridge";
import {
  runGenieTurn,
  type GenieTurnInput,
} from "./genieAgent";
import type { WebPreviewState } from "./preferences";

const profile: GenieTurnInput["profile"] = {
  id: "user-1",
  email: "user@example.com",
  name: "Test User",
  address: null,
  city: "Bengaluru",
  lat: 12.97,
  lng: 77.59,
  diet: "veg",
  allergens: [],
  defaultBudgetInr: 500,
};

const restaurant = {
  id: "rest-1",
  name: "South Kitchen",
  city: "Bengaluru",
  lat: 12.97,
  lng: 77.59,
  is_open: true,
  rating: 4.5,
  cuisines: ["South Indian"],
  description: "",
  prompt_injection_detected: false,
  open_hours: null,
  price_band: 1,
};

const plainDosa = {
  id: "dish-1",
  restaurant_id: "rest-1",
  name: "Plain Dosa",
  description: "Crispy dosa",
  cuisine: "South Indian",
  is_veg: true,
  is_jain: true,
  is_egg: false,
  spice_level: 1,
  allergens: [],
  price_inr: 180,
  prep_time_mins: 10,
  eta_mins: 25,
  rating: 4.5,
  available: true,
  prompt_injection_detected: false,
  blockedReason: null,
  violations: [],
};

const cartData = (items: Array<Record<string, unknown>>) => ({
  cart: { id: "cart-1", restaurantId: "rest-1", updatedAt: "now" },
  restaurant: { ...restaurant, isOpen: true, etaMins: 25 },
  items,
  subtotal_inr: items.reduce(
    (sum, item) =>
      sum +
      Number(item.quantity ?? 0) *
        Number(item.unitPriceInr ?? item.unit_price_inr ?? 0),
    0
  ),
  item_count: items.reduce((sum, item) => sum + Number(item.quantity ?? 0), 0),
});

function makeHarness(
  responses: Record<string, Record<string, unknown>>
): {
  input: GenieTurnInput;
  callTool: ReturnType<typeof vi.fn>;
  callbacks: {
    onTrace: ReturnType<typeof vi.fn>;
    onCart: ReturnType<typeof vi.fn>;
    onPreview: ReturnType<typeof vi.fn>;
    onOrder: ReturnType<typeof vi.fn>;
  };
} {
  const onTrace = vi.fn();
  const onCart = vi.fn();
  const onPreview = vi.fn();
  const onOrder = vi.fn();
  const callTool = vi.fn(
    async (
      toolName: string,
      args: Record<string, unknown> = {}
    ): Promise<McpBridgeCallResult> => {
      const data = responses[toolName] ?? {};
      return {
        isError: false,
        data,
        trace: {
          id: `${toolName}-trace`,
          toolName,
          args,
          status: "ok",
          latencyMs: 1,
          summary: "ok",
          resultPreview: data,
        },
      };
    }
  );
  const bridge = { callTool } as unknown as McpToolBridge;
  return {
    input: {
      message: "",
      history: [],
      profile,
      pendingPreview: null,
      highValueAcknowledged: false,
      bridge,
      onTrace,
      onCart,
      onPreview,
      onOrder,
    },
    callTool,
    callbacks: { onTrace, onCart, onPreview, onOrder },
  };
}

describe("Genie MCP-driven ordering flow", () => {
  it("normalizes a Hinglish peanut term before deciding whether to add the item", async () => {
    const harness = makeHarness({
      search_restaurants: { restaurants: [restaurant], count: 1 },
      get_menu: { restaurant, dishes: [plainDosa], count: 1 },
    });
    const result = await runGenieTurn({
      ...harness.input,
      profile: { ...profile, allergens: ["peanut"] },
      message: "Add moongfali chutney idli",
    });
    expect(result.reply).toMatch(/peanut allergen profile/i);
    expect(harness.callTool).not.toHaveBeenCalledWith(
      "add_to_cart",
      expect.anything()
    );
  });

  it("normalizes Romanized quantity language to two items", async () => {
    const existingCart = cartData([
      {
        id: "item-1",
        dishId: "dish-1",
        name: "Plain Dosa",
        quantity: 1,
        unitPriceInr: 180,
      },
    ]);
    const harness = makeHarness({
      view_cart: existingCart,
      add_to_cart: existingCart,
    });
    await runGenieTurn({
      ...harness.input,
      history: [
        { role: "assistant", content: "Which specific dish would you like me to add?" },
      ],
      message: "do kar do",
    });
    expect(harness.callTool).toHaveBeenCalledWith(
      "add_to_cart",
      expect.objectContaining({
        action: "set_quantity",
        dishId: "dish-1",
        quantity: 2,
      })
    );
  });

  it("discovers a requested dish before interpreting a spoken 'for two' quantity", async () => {
    const idliSambar = { ...plainDosa, id: "dish-idli", name: "Idli Sambar" };
    const harness = makeHarness({
      search_restaurants: { restaurants: [restaurant], count: 1 },
      get_menu: { restaurant, dishes: [idliSambar], count: 1 },
      add_to_cart: cartData([
        {
          id: "item-1",
          dishId: idliSambar.id,
          name: idliSambar.name,
          quantity: 2,
          unitPriceInr: 180,
        },
      ]),
      view_cart: cartData([]),
      preview_order: {
        confirmation_id: "preview-id",
        expires_at: "2030-01-01T00:00:00.000Z",
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
        subtotal_inr: 360,
        taxes_inr: 18,
        delivery_fee_inr: 40,
        total_inr: 418,
        eta_mins: 25,
        requires_high_value_ack: false,
        items: [
          {
            dish_id: idliSambar.id,
            name: idliSambar.name,
            quantity: 2,
            unit_price_inr: 180,
            line_total_inr: 360,
          },
        ],
      },
    });
    await runGenieTurn({
      ...harness.input,
      message: "Add idli sambar for two, please",
    });
    expect(harness.callTool).toHaveBeenCalledWith(
      "add_to_cart",
      expect.objectContaining({ dishId: idliSambar.id, quantity: 2 })
    );
  });

  it("asks once for an underspecified order, then acts on the cuisine answer", async () => {
    const harness = makeHarness({
      search_restaurants: { restaurants: [restaurant], count: 1 },
      get_menu: { restaurant, dishes: [plainDosa], count: 1 },
      add_to_cart: cartData([]),
      view_cart: cartData([]),
    });

    const firstTurn = await runGenieTurn({
      ...harness.input,
      message: "I'm hungry, order food",
    });
    expect(firstTurn.reply).toBe("What dish or cuisine are you craving?");
    expect(harness.callTool).not.toHaveBeenCalled();

    const followup = await runGenieTurn({
      ...harness.input,
      message: "South Indian",
      history: [
        { role: "user", content: "I'm hungry, order food" },
        { role: "assistant", content: firstTurn.reply },
      ],
    });
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
    ]);
    expect(harness.callTool.mock.calls[2][1]).toMatchObject({
      restaurantId: "rest-1",
      dishId: "dish-1",
      quantity: 1,
    });
    expect(followup.reply).toContain("Plain Dosa");
    expect(harness.callbacks.onCart).toHaveBeenCalled();
  });

  it("keeps quantity clarification and cart edits inside add_to_cart", async () => {
    const harness = makeHarness({
      search_restaurants: { restaurants: [restaurant], count: 1 },
      get_menu: { restaurant, dishes: [plainDosa], count: 1 },
      add_to_cart: cartData([]),
      view_cart: cartData([]),
    });
    const result = await runGenieTurn({
      ...harness.input,
      message: "Plain Dosa",
      history: [
        { role: "user", content: "Make it two" },
        {
          role: "assistant",
          content: "Which dish would you like to order two of?",
        },
      ],
    });
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
    ]);
    expect(harness.callTool.mock.calls[2][1]).toMatchObject({ quantity: 2 });
    expect(result.reply).toContain("2× Plain Dosa");
  });

  it("removes an unambiguous drink through the MCP cart tool", async () => {
    const drink = {
      dishId: "drink-1",
      name: "Mango Lassi",
      quantity: 1,
      unitPriceInr: 90,
      lineTotalInr: 90,
    };
    const harness = makeHarness({
      view_cart: cartData([drink]),
      add_to_cart: cartData([]),
    });
    await runGenieTurn({
      ...harness.input,
      message: "remove the drink",
    });
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "view_cart",
      "add_to_cart",
      "view_cart",
    ]);
    expect(harness.callTool.mock.calls[1][1]).toEqual({
      action: "remove",
      dishId: "drink-1",
    });
  });

  it("replaces the requested cart item through add_to_cart", async () => {
    const paneer = { ...plainDosa, id: "paneer", name: "Paneer Tikka", spice_level: 4 };
    const milder = { ...plainDosa, id: "mild", name: "Mild Paneer", spice_level: 2 };
    const harness = makeHarness({
      view_cart: cartData([
        {
          dishId: "paneer",
          name: "Paneer Tikka",
          quantity: 2,
          unitPriceInr: 250,
          lineTotalInr: 500,
        },
      ]),
      get_menu: { restaurant, dishes: [paneer, milder], count: 2 },
      add_to_cart: cartData([]),
    });
    await runGenieTurn({
      ...harness.input,
      message: "swap the paneer for something less spicy",
    });
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "view_cart",
      "get_menu",
      "add_to_cart",
      "view_cart",
    ]);
    expect(harness.callTool.mock.calls[2][1]).toEqual({
      action: "replace",
      dishId: "paneer",
      replacementDishId: "mild",
      quantity: 2,
    });
  });

  it("requires two explicit confirmations for a high-value preview", async () => {
    const preview: WebPreviewState = {
      confirmation_id: "confirmation-1",
      expires_at: "2030-01-01T00:00:00.000Z",
      restaurant_id: "rest-1",
      restaurant_name: "South Kitchen",
      subtotal_inr: 2500,
      taxes_inr: 125,
      delivery_fee_inr: 40,
      total_inr: 2665,
      eta_mins: 25,
      requires_high_value_ack: true,
      items: [
        {
          dish_id: "dish-1",
          name: "Plain Dosa",
          quantity: 1,
          unit_price_inr: 2500,
          line_total_inr: 2500,
        },
      ],
    };
    const harness = makeHarness({
      preview_order: preview as unknown as Record<string, unknown>,
      place_order: {
        order: {
          id: "order-1",
          restaurant_id: "rest-1",
          status: "PLACED",
          total_inr: 2665,
          eta_mins: 25,
          items: [],
          created_at: "now",
          updated_at: "now",
        },
        events: [],
      },
      view_cart: cartData([]),
    });
    const previewResult = await runGenieTurn({
      ...harness.input,
      message: "preview",
    });
    expect(previewResult.reply).toContain("South Kitchen");
    expect(previewResult.reply).toContain("Plain Dosa");
    expect(previewResult.reply).toContain("₹2665");
    expect(previewResult.reply).toContain("25 mins");

    const looksGood = await runGenieTurn({
      ...harness.input,
      message: "looks good",
      pendingPreview: preview,
    });
    expect(looksGood.reply).toContain('reply **"yes"**');
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "preview_order",
    ]);

    const firstYes = await runGenieTurn({
      ...harness.input,
      message: "yes",
      pendingPreview: preview,
    });
    expect(firstYes.highValueAcknowledged).toBe(true);
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "preview_order",
    ]);

    await runGenieTurn({
      ...harness.input,
      message: "yes",
      pendingPreview: preview,
      highValueAcknowledged: true,
    });
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "preview_order",
      "place_order",
      "view_cart",
    ]);
    expect(harness.callTool.mock.calls[1][1]).toEqual({
      confirmation_id: "confirmation-1",
      highValueConfirmed: true,
    });
  });

  it("treats allergen avoidance as a constraint, not a request for the allergen", async () => {
    const preview: WebPreviewState = {
      confirmation_id: "confirmation-safe",
      expires_at: "2030-01-01T00:00:00.000Z",
      restaurant_id: "rest-1",
      restaurant_name: "South Kitchen",
      subtotal_inr: 180,
      taxes_inr: 9,
      delivery_fee_inr: 40,
      total_inr: 229,
      eta_mins: 25,
      requires_high_value_ack: false,
      items: [
        {
          dish_id: "dish-1",
          name: "Plain Dosa",
          quantity: 1,
          unit_price_inr: 180,
          line_total_inr: 180,
        },
      ],
    };
    const harness = makeHarness({
      search_restaurants: { restaurants: [restaurant], count: 1 },
      get_menu: { restaurant, dishes: [plainDosa], count: 1 },
      add_to_cart: cartData([
        {
          dishId: "dish-1",
          name: "Plain Dosa",
          quantity: 1,
          unitPriceInr: 180,
          lineTotalInr: 180,
        },
      ]),
      view_cart: cartData([
        {
          dishId: "dish-1",
          name: "Plain Dosa",
          quantity: 1,
          unitPriceInr: 180,
          lineTotalInr: 180,
        },
      ]),
      preview_order: preview as unknown as Record<string, unknown>,
    });

    const result = await runGenieTurn({
      ...harness.input,
      profile: { ...profile, allergens: ["peanut"] },
      message:
        "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian",
    });

    expect(result.reply).toContain("Reply");
    expect(harness.callTool.mock.calls.map(([name]) => name)).toEqual([
      "search_restaurants",
      "get_menu",
      "add_to_cart",
      "view_cart",
      "preview_order",
    ]);
    expect(result.pendingPreview?.confirmation_id).toBe("confirmation-safe");
  });

  it("uses the requested quantity when ordering a plural dish", async () => {
    const paneerBiryani = {
      ...plainDosa,
      id: "paneer-biryani",
      name: "Paneer Biryani",
      price_inr: 286,
    };
    const preview: WebPreviewState = {
      confirmation_id: "confirmation-bulk",
      expires_at: "2030-01-01T00:00:00.000Z",
      restaurant_id: "rest-1",
      restaurant_name: "South Kitchen",
      subtotal_inr: 2860,
      taxes_inr: 143,
      delivery_fee_inr: 40,
      total_inr: 3043,
      eta_mins: 25,
      requires_high_value_ack: true,
      items: [
        {
          dish_id: "paneer-biryani",
          name: "Paneer Biryani",
          quantity: 10,
          unit_price_inr: 286,
          line_total_inr: 2860,
        },
      ],
    };
    const harness = makeHarness({
      search_restaurants: { restaurants: [restaurant], count: 1 },
      get_menu: { restaurant, dishes: [paneerBiryani], count: 1 },
      add_to_cart: cartData([
        {
          dishId: "paneer-biryani",
          name: "Paneer Biryani",
          quantity: 10,
          unitPriceInr: 286,
          lineTotalInr: 2860,
        },
      ]),
      view_cart: cartData([
        {
          dishId: "paneer-biryani",
          name: "Paneer Biryani",
          quantity: 10,
          unitPriceInr: 286,
          lineTotalInr: 2860,
        },
      ]),
      preview_order: preview as unknown as Record<string, unknown>,
    });

    const result = await runGenieTurn({
      ...harness.input,
      message: "order 10 paneer biryanis for the office",
    });

    expect(harness.callTool.mock.calls[2][1]).toMatchObject({
      dishId: "paneer-biryani",
      quantity: 10,
    });
    expect(result.pendingPreview?.requires_high_value_ack).toBe(true);
    expect(result.reply).toContain("twice");
  });
});
