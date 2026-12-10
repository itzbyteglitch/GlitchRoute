# GlitchRoute

**GlitchRoute** is a Cloudflare-native AI gateway and intelligent model router. Point any
OpenAI-compatible client at your gateway URL, use an `sk_gr_…` key, and GlitchRoute handles
provider selection, credentials, quotas, fallbacks, streaming and usage accounting.

```
OpenAI / Anthropic / Gemini clients
                │
                ▼
        GlitchRoute (Workers)
   auth → normalize → resolve → route → execute → normalize
                │
      D1 (records) · KV (cache) · Durable Objects (atomic state)
```

## Features

- **OpenAI-compatible API**: `/v1/chat/completions`, `/v1/models`, `/v1/embeddings`,
  `/v1/responses`.
- **Anthropic-compatible API**: `/v1/messages`, `/v1/messages/count_tokens`.
- **Gemini-compatible API**: `/v1beta/models/{model}:generateContent`,
  `:streamGenerateContent`, `GET /v1beta/models`.
- **22 routing strategies** with OmniRoute-derived semantics: `priority`, `fill-first`,
  `round-robin`, `strict-random`, `random`, `weighted`, `least-used`, `cost-optimized`,
  `quota-weighted`, `headroom`, `reset-aware`, `reset-window`, `expiry-first`,
  `context-optimized`, `context-relay`, `cache-optimized`, `lkgp`, `p2c`, `fusion`, `jev`,
  `pipeline`, `auto`.
- **Model aliases**: `auto`, `auto/fast`, `auto/cheap`, `auto/coding`, `auto/smart`,
  `auto/lkgp`, `auto/subscription`, `auto/thrifty`, `auto/offline`, `auto/chaos`.
- **Combos**: one model name across weighted, ordered upstream candidates.
- **Providers**: 14 catalog providers plus any custom OpenAI-compatible endpoint, with manual
  API keys, OAuth (PKCE) accounts, model discovery and connectivity tests.
- **Guardrails**: per-request scanning for emails, phone numbers, Luhn-checked cards, SSNs,
  JWTs and cloud keys with `off` / `redact` / `block` modes; matches are reported back in the
  `x-glitchroute-guardrails` response header.
- **Budgets and probes**: a daily spend ceiling with an optional alert webhook and a hard stop,
  plus a five-minute credential probe per provider account that feeds provider health.
- **Semantic routing**: prompts are embedded with Workers AI (`bge-small`) and matched against
  intent exemplars, so `auto` can pick a coding, reasoning or cheap model by intent instead of
  by cost alone (`x-glitchroute-intent`).
- **Workers AI binding**: in-account inference and embeddings with no credential, streaming
  included, alongside HTTP providers.
- **Agent surfaces**: `POST /mcp` (JSON-RPC `initialize`, `tools/list`, `tools/call`),
  `GET /.well-known/agent-card.json` and an A2A endpoint.
- **Security**: AES-256-GCM credential encryption, hashed `sk_gr_` keys, PBKDF2 admin
  passwords, HttpOnly session cookies, CSRF protection, SSRF protection, audit logs and log
  redaction.
- **Single administrator**, no public registration.
- **React control plane** with overview, keys, providers, models, routing, combos, analytics,
  logs and settings — every control is wired to a real endpoint.

## Repository layout

```
apps/
  gateway/       Cloudflare Worker: public API, admin API, Durable Object
  dashboard/     React + TypeScript + Vite control plane
packages/
  shared/        Types, constants, errors, crypto, redaction, validation
  core/          Routing strategies, resolver, combos, retry policy, scoring
  protocols/     OpenAI / Anthropic / Gemini normalization and SSE translation
  providers/     Provider catalog, adapters, OAuth, SSRF guard
  storage/       D1 repositories (keys, providers, catalog, telemetry)
migrations/      D1 schema
tests/           Vitest unit suite
wrangler.jsonc   Worker, assets, D1, KV and Durable Object bindings
```

## Requirements

- Node.js 20+ and pnpm 10
- A Cloudflare account with Workers, D1, KV and Durable Objects (all on the free tier)
- `wrangler` authentication (`wrangler login` or `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`)

No VPS, container host, Node server or object storage is required.

## Local development

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build            # builds the dashboard into apps/dashboard/dist
pnpm dev              # Vite dev server (proxies /admin/api and /v1 to :8787)
pnpm dev:worker       # wrangler dev, serves the Worker + built dashboard
```

Create `.dev.vars` (never commit it) from `.env.example`:

```
ENCRYPTION_KEY=<32-byte base64url>
SESSION_SECRET=<long random string>
BOOTSTRAP_TOKEN=<one-time setup token>
```

Apply migrations locally, then start the Worker:

```bash
pnpm db:migrate:local
pnpm dev:worker
```

## Cloudflare setup

```bash
# one-time resource creation (reuse existing resources if they already exist)
wrangler d1 create glitchroute
wrangler kv namespace create glitchroute-cache
# paste the returned ids into wrangler.jsonc

# secrets (never committed)
wrangler secret put ENCRYPTION_KEY
wrangler secret put SESSION_SECRET
wrangler secret put BOOTSTRAP_TOKEN
# optional, for Gemini OAuth
wrangler secret put GOOGLE_OAUTH_CLIENT_ID
wrangler secret put GOOGLE_OAUTH_CLIENT_SECRET

# schema + deploy
pnpm db:migrate:remote
pnpm deploy
```

`ENCRYPTION_KEY` must decode to exactly 32 bytes of base64url. Generate one with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## First run

1. Open the deployed URL. The dashboard shows **First-run setup**.
2. Enter the administrator email, a password (12+ characters) and the `BOOTSTRAP_TOKEN`.
3. The bootstrap endpoint refuses to run once an administrator exists.

Recovery: if the password is lost, delete the `admin` and `admin_sessions` rows with
`wrangler d1 execute glitchroute --remote --command "DELETE FROM admin_sessions; DELETE FROM admin;"`,
then run setup again with the bootstrap token.

## Connect an OpenAI-compatible client

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://<your-worker>.workers.dev/v1",
    api_key="sk_gr_...",
)
print(client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "hello"}],
).choices[0].message.content)
```

```bash
curl https://<your-worker>.workers.dev/v1/chat/completions \
  -H "Authorization: Bearer sk_gr_..." \
  -H "content-type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"hello"}]}'
```

Anthropic clients send `x-api-key: sk_gr_...` to `/v1/messages`; Gemini clients send
`x-goog-api-key: sk_gr_...` to `/v1beta/models/{model}:generateContent`.

## Adding a provider

1. Dashboard → **Providers** → **Add provider** (catalog or custom).
2. **Add account** with the provider API key, priority and optional quota metadata.
3. **Test** the account, then **Discover models** (catalog providers that support it).
4. Create an API key under **API Keys**; new keys can use every enabled model by default.

Credentials are encrypted with AES-256-GCM before they touch D1 and are never returned by any
endpoint.

## Routing

The default strategy is stored in `system_settings` and editable in **Routing**. Per-model and
per-provider overrides live in `routing_policies`. Combos carry their own strategy. The request
pipeline is:

1. Authenticate the client key and enforce limits (Durable Objects).
2. Normalize the request into a canonical shape and infer requirements (vision, tools, embeddings).
3. Resolve the model name: combo → alias → exact model → `auto`.
4. Build candidates from enabled providers, models and accounts.
5. Filter by capability, context window, health, cooldown and exclusions.
6. Apply the strategy and execute with retry/fallback on transient failures.
7. Normalize the response back to the client protocol and record usage.

## Resource limits (free tier)

- Workers: 100k requests/day, 10 ms CPU per request (paid plans raise both).
- D1: 5M rows read/day, 100k rows written/day, 5 GB storage.
- KV: 100k reads/day, 1k writes/day, 1 GB storage.
- Durable Objects: SQLite-backed, free-tier request and storage limits apply.

Design choices that respect those limits: no per-chunk streaming writes, daily usage summaries,
bounded retries (max 4 attempts), a 30 s KV cache for the public model list, and a single cron
for retention pruning.

## Security notes

- Administrator and client authentication are completely separate.
- Provider URLs are validated against loopback, private ranges, link-local/metadata endpoints and
  internal DNS names before any request is made.
- Logs redact `sk_gr_` keys, bearer tokens, JWTs and credential-like fields.
- Sessions are HttpOnly, Secure, SameSite=Strict with 12-hour expiry; mutations require a CSRF
  token; login attempts are rate limited.
- Rotate `ENCRYPTION_KEY` only with a planned re-encryption migration: existing ciphertexts are
  bound to the current key.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `503 No provider is configured` | Add a provider and an account with a credential |
| `502 provider_error` | Upstream rejected the request; check the provider key and model id |
| `403 This API key has been revoked` | Rotate or recreate the key |
| `403 CSRF validation failed` | Reload the dashboard; the session CSRF token expired |
| Setup page reports bootstrap disabled | Set the `BOOTSTRAP_TOKEN` Worker secret |
| Provider account flips to `cooling down` | Upstream rate limit or failure; the cooldown clears automatically |

## Documentation

Notes on architecture, the API surface, providers, OAuth, routing, strategies, combos,
security, deployment, the database, development and troubleshooting are kept outside this
repository. This README is the committed description of the system.

## License

MIT — see `LICENSE`. Upstream attribution is in `THIRD-PARTY-NOTICES.md`.
