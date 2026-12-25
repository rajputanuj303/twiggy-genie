import { NextRequest } from "next/server";
import { z } from "zod";
import { McpToolBridge } from "@/lib/mcpBridge";
import { runGenieTurn, type GenieTurnInput } from "@/lib/genieAgent";
import { createAgentRunner } from "@/agent/runner";
import type { WebPreviewState, WebUserProfile } from "@/lib/preferences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ChatRequestSchema = z.object({
  message: z.string().min(1).max(2000).optional(),
  viewCart: z.boolean().optional().default(false),
  clearPreview: z.boolean().optional().default(false),
  activeOrderId: z.string().uuid().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })
    )
    .default([]),
}).strict();

interface PendingCheckout {
  preview: WebPreviewState;
  highValueAcknowledged: boolean;
}

const pendingCheckouts = new Map<string, PendingCheckout>();

function getPendingCheckout(userId: string): PendingCheckout | null {
  const pending = pendingCheckouts.get(userId);
  if (!pending) return null;
  const expiresAt = Date.parse(pending.preview.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    pendingCheckouts.delete(userId);
    return null;
  }
  return pending;
}

export async function POST(req: NextRequest) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return Response.json(
      { error: "Missing Authorization: Bearer <token> header" },
      { status: 401 }
    );
  }
  const bearerToken = authHeader.slice("Bearer ".length).trim();

  const body = await req.json().catch(() => null);
  const parsed = ChatRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid chat request", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const apiBaseUrl = (
    process.env.API_BASE_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    "http://localhost:4000"
  ).replace(/\/+$/, "");

  // Resolve verified user profile from apps/api before running MCP turn
  const profileRes = await fetch(`${apiBaseUrl}/api/auth/profile`, {
    headers: { Authorization: `Bearer ${bearerToken}` },
  }).catch(() => null);

  if (!profileRes || !profileRes.ok) {
    return Response.json(
      { error: "Invalid or expired bearer token" },
      { status: 401 }
    );
  }

  const { user: profile } = (await profileRes.json()) as {
    user: WebUserProfile;
  };

  if (parsed.data.clearPreview) {
    pendingCheckouts.delete(profile.id);
    return Response.json({ cleared: true });
  }

  if (parsed.data.viewCart) {
    const bridge = new McpToolBridge(bearerToken);
    try {
      const result = await bridge.callTool("view_cart", {});
      if (result.isError) {
        return Response.json(
          { error: "Unable to load cart through MCP", details: result.data },
          { status: 502 }
        );
      }
      const pending = getPendingCheckout(profile.id);
      return Response.json({
        ...result.data,
        pendingPreview: pending?.preview ?? null,
        highValueAcknowledged: pending?.highValueAcknowledged ?? false,
      });
    } finally {
      await bridge.close();
    }
  }
  const message = parsed.data.message;
  if (!message) {
    return Response.json(
      { error: "A message is required for a chat turn" },
      { status: 400 }
    );
  }
  const pending = getPendingCheckout(profile.id);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        );
      };

      const bridge = new McpToolBridge(bearerToken);
      let streamedReply = false;
      try {
        const input: GenieTurnInput = {
          message,
          history: parsed.data.history,
          profile,
          activeOrderId: parsed.data.activeOrderId,
          pendingPreview: pending?.preview ?? null,
          highValueAcknowledged: pending?.highValueAcknowledged ?? false,
          bridge,
          onTrace: (trace) => send("tool_trace", trace),
          onCart: (cart) => send("cart", cart),
          onPreview: (preview) => {
            if (preview) {
              pendingCheckouts.set(profile.id, {
                preview,
                highValueAcknowledged: false,
              });
            } else {
              pendingCheckouts.delete(profile.id);
            }
            send("preview", preview);
          },
          onOrder: (order) => send("order", order),
        };
        const result =
          process.env.GEMINI_API_KEY && !pending
            ? await createAgentRunner().run({
                ...input,
                onDelta: (text) => {
                  streamedReply = true;
                  send("token", { text });
                },
              })
            : await runGenieTurn(input);
        if (result.pendingPreview) {
          pendingCheckouts.set(profile.id, {
            preview: result.pendingPreview,
            highValueAcknowledged: result.highValueAcknowledged,
          });
        } else {
          pendingCheckouts.delete(profile.id);
        }

        // Stream assistant reply smoothly in small word chunks
        if (!streamedReply) {
          const tokens = result.reply.match(/\S+\s*/g) ?? [result.reply];
          for (const chunk of tokens) {
            send("token", { text: chunk });
            await new Promise((resolve) => setTimeout(resolve, 8));
          }
        }

        send("done", {
          reply: result.reply,
          pendingPreview: result.pendingPreview,
          highValueAcknowledged: result.highValueAcknowledged,
        });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to run Genie turn";
        send("error", { error: msg });
        send("done", {
          reply: `Sorry, something went wrong: ${msg}`,
          pendingPreview: null,
          highValueAcknowledged: false,
        });
      } finally {
        await bridge.close();
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
