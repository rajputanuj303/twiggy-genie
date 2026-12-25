import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { sanitizeUntrustedText } from "@twiggy/shared";

export interface ToolTraceEntry {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  status: "ok" | "error";
  latencyMs: number;
  summary: string;
  resultPreview: unknown;
}

export interface McpBridgeCallResult {
  isError: boolean;
  data: Record<string, unknown>;
  trace: ToolTraceEntry;
}

function sanitizeArgsForTrace(
  args: Record<string, unknown>
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    const lower = key.toLowerCase();
    if (
      lower.includes("token") ||
      lower.includes("password") ||
      lower.includes("secret") ||
      lower.includes("authorization")
    ) {
      safe[key] = "[REDACTED]";
      continue;
    }
    if (typeof value === "string") {
      safe[key] = sanitizeUntrustedText(value).sanitizedText;
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

function summarizeResult(
  toolName: string,
  isError: boolean,
  data: Record<string, unknown>
): string {
  if (isError) {
    return typeof data.error === "string"
      ? data.error
      : `${toolName} returned an error`;
  }
  switch (toolName) {
    case "search_restaurants":
      return `Found ${data.count ?? 0} restaurant(s)`;
    case "get_menu":
      return `Loaded ${data.count ?? 0} dish(es)`;
    case "add_to_cart":
      return `Cart updated: ${data.item_count ?? 0} item(s), ₹${data.subtotal_inr ?? 0}`;
    case "view_cart":
      return `Cart has ${data.item_count ?? 0} item(s), ₹${data.subtotal_inr ?? 0}`;
    case "preview_order":
      return `Preview ready: ₹${data.total_inr ?? 0}${data.requires_high_value_ack ? " (high-value ack required)" : ""}`;
    case "place_order": {
      const order = data.order as { id?: string; status?: string } | undefined;
      return `Order ${order?.id ?? ""} ${order?.status ?? "PLACED"}`;
    }
    case "track_order": {
      const order = data.order as { status?: string } | undefined;
      return `Status: ${order?.status ?? "unknown"}`;
    }
    case "cancel_order":
      return "Order cancelled";
    case "create_group_order":
      return `Group order created: ${String(data.shareCode ?? "")}`;
    case "get_context_suggestions":
      return `Loaded ${(data.suggestions as unknown[] | undefined)?.length ?? 0} context suggestion(s)`;
    default:
      return "Completed";
  }
}

export class McpToolBridge {
  private client: Client | null = null;
  private readonly mcpUrl: string;
  private readonly bearerToken: string;

  constructor(bearerToken: string, mcpUrl?: string) {
    this.bearerToken = bearerToken;
    this.mcpUrl =
      mcpUrl ??
      process.env.MCP_PUBLIC_URL ??
      process.env.NEXT_PUBLIC_MCP_URL ??
      "http://localhost:4100/mcp";
  }

  async connect(): Promise<void> {
    if (this.client) return;
    const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${this.bearerToken}`,
        },
      },
    });
    const client = new Client({
      name: "twiggy-genie-web",
      version: "0.1.0",
    });
    await client.connect(transport);
    this.client = client;
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown> = {}
  ): Promise<McpBridgeCallResult> {
    await this.connect();
    const start = Date.now();
    const sanitizedArgs = sanitizeArgsForTrace(args);

    try {
      const result = await this.client!.callTool({
        name: toolName,
        arguments: args,
      });
      const latencyMs = Date.now() - start;
      const content = result.content as Array<{ type: string; text?: string }>;
      const rawText = content?.[0]?.text ?? "{}";
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        data = { text: rawText };
      }
      const isError = Boolean(result.isError);
      const trace: ToolTraceEntry = {
        id: randomUUID(),
        toolName,
        args: sanitizedArgs,
        status: isError ? "error" : "ok",
        latencyMs,
        summary: summarizeResult(toolName, isError, data),
        resultPreview: data,
      };
      return { isError, data, trace };
    } catch (err) {
      const latencyMs = Date.now() - start;
      const message =
        err instanceof Error ? err.message : "MCP tool call failed";
      const data = { error: message };
      return {
        isError: true,
        data,
        trace: {
          id: randomUUID(),
          toolName,
          args: sanitizedArgs,
          status: "error",
          latencyMs,
          summary: message,
          resultPreview: data,
        },
      };
    }
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => undefined);
      this.client = null;
    }
  }
}
