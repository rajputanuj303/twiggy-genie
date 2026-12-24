# Connecting to the Twiggy Genie MCP Server

The Twiggy Genie MCP server exposes **Streamable HTTP** at `http://localhost:4100/mcp` and requires an `Authorization: Bearer <token>` header on every request.

## 1. Start the Servers

```powershell
# Terminal 1 — Commerce API
pnpm --filter @twiggy/api dev

# Terminal 2 — MCP Server
pnpm --filter @twiggy/mcp dev
```

## 2. Mint a Bearer Token via `POST /api/eval/token`

### PowerShell
```powershell
$resp = Invoke-RestMethod `
  -Method Post `
  -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$token = $resp.token
Write-Host $token
```

### curl (macOS / Linux / Git Bash)
```bash
TOKEN=$(curl -s -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token);")
echo "$TOKEN"
```

## 3. Run the Built-in Verification Script

```powershell
pnpm --filter @twiggy/mcp verify
```

It checks that unauthenticated requests return `401`, mints a token via `POST /api/eval/token`, verifies the exact 8 tools and their output schemas, and calls `search_restaurants` using the official MCP SDK client.

## 4. Connect MCP Clients

### MCP Inspector
```bash
npx @modelcontextprotocol/inspector
```
- **Transport Type**: `Streamable HTTP`
- **URL**: `http://localhost:4100/mcp`
- **Authentication / Header**: `Authorization: Bearer <YOUR_TOKEN>`

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:4100/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN>"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)
Using `mcp-remote` for Streamable HTTP with custom bearer headers:
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:4100/mcp",
        "--header",
        "Authorization: Bearer <YOUR_TOKEN>"
      ]
    }
  }
}
```

## 5. Available Tools (Strict Zod Schemas)

| Tool | Purpose |
| --- | --- |
| `search_restaurants` | Filter restaurants by city, cuisine, veg, jain, eggetarian, maxPrice, minRating, maxEta, q, includeClosed |
| `get_menu` | Fetch sanitized restaurant menu with per-user `blockedReason` annotations |
| `add_to_cart` | Add dish after re-running diet, allergen, and closed-restaurant guardrails |
| `view_cart` | Inspect current user's cart and subtotal |
| `preview_order` | Compute totals/ETA and issue single-use `confirmation_id` (10-min TTL) |
| `place_order` | Place order with valid `confirmation_id` (+ `highValueConfirmed: true` above ₹2,000) |
| `track_order` | Track order status, ETA, and lifecycle events |
| `cancel_order` | Cancel an order before `OUT_FOR_DELIVERY` |

> All user identity is derived strictly from the bearer token on every `/mcp` request. Supplying `userId` in tool arguments is rejected by strict Zod validation.
