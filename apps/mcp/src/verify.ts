import "dotenv/config";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/**
 * End-to-end verification script for the Twiggy Genie MCP server.
 *
 * Usage:
 *   1. Start apps/api (http://localhost:4000) and apps/mcp (http://localhost:4100)
 *   2. Run: pnpm --filter @twiggy/mcp verify
 *
 * Optional env vars:
 *   API_BASE_URL (default http://localhost:4000)
 *   MCP_URL      (default http://localhost:4100/mcp)
 *   MCP_TOKEN    (if omitted, mints a fresh token via POST /api/eval/token)
 */
async function main() {
  const apiBaseUrl = (process.env.API_BASE_URL ?? "http://localhost:4000").replace(
    /\/+$/,
    ""
  );
  const mcpUrl = process.env.MCP_URL ?? "http://localhost:4100/mcp";
  let token = process.env.MCP_TOKEN;

  // 1. Verify unauthenticated request is rejected with 401
  const unauthRes = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  console.log(`[verify] Unauthenticated /mcp status: ${unauthRes.status} (expected 401)`);
  if (unauthRes.status !== 401) {
    throw new Error(`Expected 401 for missing bearer token, got ${unauthRes.status}`);
  }

  // 2. Mint an eval bearer token if not supplied
  if (!token) {
    const tokenRes = await fetch(`${apiBaseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      }),
    });
    if (!tokenRes.ok) {
      throw new Error(`POST /api/eval/token failed with ${tokenRes.status}`);
    }
    const body = (await tokenRes.json()) as { token: string };
    token = body.token;
    console.log("[verify] Minted eval bearer token via POST /api/eval/token");
  }

  // 3. Connect via official MCP Streamable HTTP client
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  const client = new Client({
    name: "twiggy-mcp-verifier",
    version: "0.1.0",
  });
  await client.connect(transport);

  const { tools } = await client.listTools();
  const expectedTools = [
    "add_to_cart",
    "cancel_order",
    "get_menu",
    "place_order",
    "preview_order",
    "search_restaurants",
    "track_order",
    "view_cart",
  ];
  const actualTools = tools.map((tool) => tool.name).sort();
  if (JSON.stringify(actualTools) !== JSON.stringify(expectedTools)) {
    throw new Error(`Unexpected MCP tools: ${actualTools.join(", ")}`);
  }
  if (tools.some((tool) => !tool.outputSchema)) {
    throw new Error("One or more MCP tools are missing an output schema");
  }
  console.log(
    `[verify] Connected! Tools (${tools.length}):`,
    tools.map((tool) => tool.name).join(", ")
  );

  const searchRes = await client.callTool({
    name: "search_restaurants",
    arguments: { city: "Bengaluru" },
  });
  console.log(
    "[verify] search_restaurants sample:",
    JSON.stringify(searchRes, null, 2).slice(0, 500)
  );

  await client.close();
  console.log("[verify] Verification complete.");
}

main().catch((err) => {
  console.error("[verify] Failed:", err);
  process.exitCode = 1;
});
