import { NextRequest } from "next/server";
import { z } from "zod";
import { McpToolBridge } from "@/lib/mcpBridge";
import { runGenieTurn } from "@/lib/genieAgent";
import type { WebPreviewState, WebUserProfile } from "@/lib/preferences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ChatRequestSchema = z.object({
  message: z.string().min(1).max(2000),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
      })
    )
    .default([]),
  pendingPreview: z.any().nullable().optional(),
  highValueAcknowledged: z.boolean().optional().default(false),
});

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

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        );
      };

      const bridge = new McpToolBridge(bearerToken);
      try {
        const result = await runGenieTurn({
          message: parsed.data.message,
          history: parsed.data.history,
          profile,
          bearerToken,
          apiBaseUrl,
          pendingPreview: (parsed.data.pendingPreview ??
            null) as WebPreviewState | null,
          highValueAcknowledged: parsed.data.highValueAcknowledged,
          bridge,
          onTrace: (trace) => send("tool_trace", trace),
          onCart: (cart) => send("cart", cart),
          onPreview: (preview) => send("preview", preview),
          onOrder: (order) => send("order", order),
        });

        // Stream assistant reply smoothly in small word chunks
        const tokens = result.reply.match(/\S+\s*/g) ?? [result.reply];
        for (const chunk of tokens) {
          send("token", { text: chunk });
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
    },
  });
}
