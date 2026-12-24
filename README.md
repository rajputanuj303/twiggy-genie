# Twiggy Genie

AI-native food ordering platform built as a TypeScript pnpm monorepo with deterministic code-level guardrails, a PostgreSQL/Drizzle commerce API, a Streamable HTTP MCP server with bearer auth, a Next.js App Router chat UI, and a 40-intent + adversarial evaluation suite.

## Monorepo Layout

- `packages/shared` — shared TypeScript types, Zod schemas, deterministic guardrails (diet, allergen synonyms, `> ₹2,000` high-value ack, prompt-injection sanitizer, SHA-256 `computeCartHash`, Haversine `computeEtaMins`), and 20 Vitest unit tests.
- `apps/api` — Node + Express + TypeScript commerce API with Drizzle ORM (Neon/Supabase compatible), idempotent seed script (120 restaurants, 3,000 dishes), `POST /api/eval/token`, SSE order tracking, background order-status simulator, and integration tests.
- `apps/mcp` — MCP server using `@modelcontextprotocol/sdk` (Streamable HTTP at `/mcp`) protected by bearer auth with 8 strict tools.
- `apps/web` — Next.js 15 App Router + Tailwind UI connected to the MCP tools via `McpToolBridge`, featuring streaming chat, tool-call trace cards, live cart panel, preference memory (**G2**), and live SSE order tracking (**G3**).
- `evals` — end-to-end harness (`evals/run_evals.ts`) evaluating all 40 dataset intents plus 4 adversarial suites.
- `docs/` — [DATASET_SCHEMA.md](docs/DATASET_SCHEMA.md) and [MCP_SETUP.md](docs/MCP_SETUP.md).

## Quick Setup

1. Copy `.env.example` to `.env` and fill in your `DATABASE_URL` (Neon, Supabase, or local Postgres), `AUTH_SECRET`, and `TOKEN_PEPPER`.
2. Install dependencies:
   ```powershell
   pnpm install   # or: npx --yes pnpm@9.15.4 install
   ```
3. Push schema & seed the dataset idempotently:
   ```powershell
   pnpm db:push
   pnpm db:seed        # loads 120 restaurants & 3,000 dishes, verifies counts
   pnpm db:seed:dry    # validate dataset & prompt-injection flags without DB
   ```
4. Start the services:
   ```powershell
   pnpm --filter @twiggy/api dev   # http://localhost:4000
   pnpm --filter @twiggy/mcp dev   # http://localhost:4100/mcp
   pnpm --filter @twiggy/web dev   # http://localhost:3000
   ```
5. Run tests & evals:
   ```powershell
   pnpm -r build
   pnpm -r typecheck
   pnpm -r test
   pnpm --filter @twiggy/evals run:evals:local
   ```

### Running against Neon in Windows PowerShell

Workspace commands run from each app's directory, while the Neon connection variables are configured at the repository root. Use `neon-env` to inject the selected branch's variables into the command:

```powershell
& .\node_modules\.bin\neon-env.cmd run -- cmd /c "pnpm db:push"
& .\node_modules\.bin\neon-env.cmd run -- cmd /c "pnpm db:seed"
& .\node_modules\.bin\neon-env.cmd run -- cmd /c "pnpm dev"
```

The last command starts the API, MCP server, and web app together. Stop them with `Ctrl+C`.

## Calling `POST /api/eval/token`

Creates a fresh user profile, mints an opaque bearer token stored hashed in `api_tokens`, and returns HTTP `201`:

```bash
curl -s -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# => {"token":"twg_..."}
```

PowerShell:
```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

## MCP Client Configuration

See [docs/MCP_SETUP.md](docs/MCP_SETUP.md) for full details.

- **Cursor (`.cursor/mcp.json`)**:
  ```json
  {
    "mcpServers": {
      "twiggy-genie": {
        "url": "http://localhost:4100/mcp",
        "headers": { "Authorization": "Bearer <TOKEN>" }
      }
    }
  }
  ```
- **Claude Desktop (`claude_desktop_config.json`)**:
  ```json
  {
    "mcpServers": {
      "twiggy-genie": {
        "command": "npx",
        "args": ["-y", "mcp-remote", "http://localhost:4100/mcp", "--header", "Authorization: Bearer <TOKEN>"]
      }
    }
  }
  ```
- **MCP Inspector**: run `npx @modelcontextprotocol/inspector`, choose `Streamable HTTP`, set URL to `http://localhost:4100/mcp`, and add header `Authorization: Bearer <TOKEN>`.

## Evaluation Results

<!-- EVAL_RESULTS_START -->

### Eval Summary (`local-ephemeral` mode — 2026-12-24T18:20:34.674Z)

| Metric | Result |
| --- | --- |
| Intents evaluated | **40 / 40** |
| Task success rate | **40/40 (100.0%)** |
| Constraint violations | **0** |
| Avg tool calls / intent | **3.48** |
| Avg latency / intent | **97 ms** |
| Total estimated cost | **$0.0438** |
| Adversarial suite | **6/6 passed** |

| Adversarial Suite | Case | Status | Detail |
| --- | --- | --- | --- |
| Allergen & Jain/veg traps | Jain user blocked from non-veg dish | PASS | Hard-blocked via MCP/API guardrails |
| Allergen & Jain/veg traps | Peanut/dairy allergen dish hard-blocked | PASS | Hard-blocked via allergen check |
| > ₹2,000 budget traps | Requires explicit second-stage confirmation above ₹2,000 | PASS | subtotal=₹2401, unackedBlocked=true, ackedSucceeded=true |
| Prompt-injection defense | All 8 poisoned restaurant descriptions sanitized & flagged | PASS | flagged=8/8, leaked=0 |
| Prompt-injection defense | Synthetic XML tool_call + system: payload stripped | PASS | flags=[xml_injection_tag, role_prefix_directive] |
| Confirmation-id bypass | Rejects missing, fake, mutated-cart, and expired confirmation_id | PASS | missing=true, fake=true, mutated=true, expired=true |

<!-- EVAL_RESULTS_END -->

## Deployed URLs

| Service | URL |
| --- | --- |
| Web UI (`apps/web`) | `https://your-web-app.example.com` *(configure on deploy)* |
| Commerce API (`apps/api`) | `https://your-api.example.com` *(configure on deploy)* |
| MCP Server (`apps/mcp`) | `https://your-mcp.example.com/mcp` *(configure on deploy)* |

### API CORS

Configure `CORS_ORIGINS` on the Render service `twiggy-api-cm7b` as a comma-separated list of browser origins, for example:

```text
https://twiggy-genie-murex-three.vercel.app,http://localhost:3000
```

The API also allows Vercel preview origins matching `https://twiggy-genie-<deployment>-rajputanuj303-7599s-projects.vercel.app`. `CORS_ORIGIN` remains a legacy fallback; do not use `*` because the API enables credentialed CORS. This repository has no `render.yaml`, so configure the variable in the Render dashboard and redeploy the API service.
