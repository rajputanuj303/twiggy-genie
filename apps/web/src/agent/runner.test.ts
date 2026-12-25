import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentRunner, type AgentRunnerInput } from "./runner";

const profile: AgentRunnerInput["profile"] = {
  id: "user-1",
  email: "user@example.com",
  name: "Test User",
  address: null,
  city: "Bengaluru",
  lat: 12.97,
  lng: 77.59,
  diet: "veg",
  allergens: ["peanut"],
  defaultBudgetInr: 500,
};

function streamResponse(parts: Array<Record<string, unknown>>): Response {
  return new Response(
    `data: ${JSON.stringify({ candidates: [{ content: { parts } }] })}\n\n`,
    { headers: { "Content-Type": "text/event-stream" } }
  );
}

function makeInput(
  overrides: Partial<AgentRunnerInput> = {}
): AgentRunnerInput {
  return {
    message: "Show my cart",
    history: [],
    profile,
    pendingPreview: null,
    highValueAcknowledged: false,
    bridge: {
      callTool: vi.fn(async (name: string, args: Record<string, unknown>) => ({
        isError: false,
        data: { cart: null, items: [], subtotal_inr: 0, item_count: 0 },
        trace: {
          id: "trace-1",
          toolName: name,
          args,
          status: "ok" as const,
          latencyMs: 1,
          summary: "Cart loaded",
          resultPreview: {},
        },
      })),
    } as unknown as AgentRunnerInput["bridge"],
    onDelta: vi.fn(),
    onTrace: vi.fn(),
    onCart: vi.fn(),
    onPreview: vi.fn(),
    onOrder: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Gemini function-calling agent runner", () => {
  it("streams text and executes MCP function calls through the authenticated bridge", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const input = makeInput();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        streamResponse([
          { functionCall: { name: "view_cart", args: {} } },
        ])
      )
      .mockResolvedValueOnce(streamResponse([{ text: "Your cart is empty." }]));

    const result = await createAgentRunner("langgraph", fetchImpl as typeof fetch).run(
      input
    );

    expect(result.reply).toBe("Your cart is empty.");
    expect(input.bridge.callTool).toHaveBeenCalledWith("view_cart", {});
    expect(input.onTrace).toHaveBeenCalledOnce();
    expect(input.onDelta).toHaveBeenCalledWith("Your cart is empty.");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not let a same-turn preview become a confirmation for place_order", async () => {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    const input = makeInput({ message: "yes, order it" });
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        streamResponse([
          { functionCall: { name: "preview_order", args: {} } },
        ])
      )
      .mockResolvedValueOnce(
        streamResponse([
          {
            functionCall: {
              name: "place_order",
              args: {
                confirmation_id: "new-preview",
                highValueConfirmed: true,
              },
            },
          },
        ])
      )
      .mockResolvedValueOnce(streamResponse([{ text: "Please confirm the preview first." }]));
    vi.mocked(input.bridge.callTool).mockResolvedValueOnce({
      isError: false,
      data: {
        confirmation_id: "new-preview",
        expires_at: "2030-01-01T00:00:00.000Z",
        restaurant_id: "R001",
        restaurant_name: "Dosa House",
        subtotal_inr: 2400,
        taxes_inr: 120,
        delivery_fee_inr: 0,
        total_inr: 2520,
        eta_mins: 25,
        requires_high_value_ack: true,
        items: [],
      },
      trace: {
        id: "trace-preview",
        toolName: "preview_order",
        args: {},
        status: "ok",
        latencyMs: 1,
        summary: "Preview ready",
        resultPreview: {},
      },
    });

    const result = await createAgentRunner("langgraph", fetchImpl as typeof fetch).run(
      input
    );

    expect(result.reply).toBe("Please confirm the preview first.");
    expect(input.bridge.callTool).toHaveBeenCalledTimes(1);
    expect(input.bridge.callTool).not.toHaveBeenCalledWith(
      "place_order",
      expect.anything()
    );
    expect(input.onPreview).toHaveBeenCalledWith(
      expect.objectContaining({ confirmation_id: "new-preview" })
    );
  });
});
