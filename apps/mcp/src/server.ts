import "dotenv/config";
import cors from "cors";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { HealthResponse } from "@twiggy/shared";
import {
  createApiTokenVerifier,
  createBearerAuthMiddleware,
  type TokenVerifier,
} from "./auth.js";
import { buildTwiggyMcpServer } from "./tools.js";

const MCP_VERSION = "0.1.0";

export interface CreateMcpAppOptions {
  apiBaseUrl?: string;
  verifyToken?: TokenVerifier;
  fetchImpl?: typeof fetch;
}

export function createMcpApp(
  options: CreateMcpAppOptions = {}
): express.Express {
  const apiBaseUrl =
    options.apiBaseUrl ?? process.env.API_BASE_URL ?? "http://localhost:4000";
  const fetchImpl = options.fetchImpl ?? fetch;
  const verifyToken =
    options.verifyToken ?? createApiTokenVerifier(apiBaseUrl, fetchImpl);

  const app = express();
  app.use(
    cors({
      origin: process.env.CORS_ORIGIN ?? "http://localhost:3000",
      credentials: true,
    })
  );
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    const payload: HealthResponse = {
      status: "ok",
      service: "twiggy-mcp",
      timestamp: new Date().toISOString(),
      version: MCP_VERSION,
    };
    res.json(payload);
  });

  const bearerAuth = createBearerAuthMiddleware(verifyToken);

  app.post("/mcp", bearerAuth, async (req, res) => {
    const server = buildTwiggyMcpServer({
      apiBaseUrl,
      auth: req.mcpAuth!,
      fetchImpl,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      transport.close().catch(() => undefined);
      server.close().catch(() => undefined);
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[mcp] Transport error:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error" },
          id: null,
        });
      }
    }
  });

  app.get("/mcp", bearerAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed in stateless mode." },
      id: null,
    });
  });

  app.delete("/mcp", bearerAuth, (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed in stateless mode." },
      id: null,
    });
  });

  return app;
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() ?? "");

if (isDirectRun) {
  const port = Number(process.env.PORT ?? process.env.MCP_PORT ?? 4100);
  const app = createMcpApp();
  app.listen(port, () => {
    console.log(`[mcp] Twiggy Genie MCP server listening on http://localhost:${port}`);
    console.log(`[mcp] Streamable HTTP endpoint: http://localhost:${port}/mcp`);
    console.log(`[mcp] Healthcheck: http://localhost:${port}/health`);
  });
}
