<h1 align="center">GlitchRoute</h1>

<p align="center">
  <a href="https://glitchroute.itzbyteglitch.workers.dev"><img alt="Live on Cloudflare Workers" src="https://img.shields.io/badge/Live-glitchroute.itzbyteglitch.workers.dev-F38020?style=for-the-badge&logo=cloudflare&logoColor=white"></a>
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare_Workers-F38020?style=for-the-badge&logo=cloudflareworkers&logoColor=white">
  <img alt="Cloudflare D1" src="https://img.shields.io/badge/Cloudflare_D1-F38020?style=for-the-badge&logo=cloudflare&logoColor=white">
  <img alt="Cloudflare KV" src="https://img.shields.io/badge/Cloudflare_KV-F38020?style=for-the-badge&logo=cloudflare&logoColor=white">
  <img alt="Durable Objects" src="https://img.shields.io/badge/Durable_Objects-F38020?style=for-the-badge&logo=cloudflare&logoColor=white">
  <img alt="Workers AI" src="https://img.shields.io/badge/Workers_AI-F38020?style=for-the-badge&logo=cloudflare&logoColor=white">
</p>

<p align="center">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white">
  <img alt="React" src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white">
  <img alt="React Flow" src="https://img.shields.io/badge/React_Flow-FF0072?style=for-the-badge&logo=reactflow&logoColor=white">
  <img alt="Zod" src="https://img.shields.io/badge/Zod-3E67B1?style=for-the-badge&logo=zod&logoColor=white">
</p>

<p align="center">
  <img alt="OpenAI compatible" src="https://img.shields.io/badge/OpenAI-compatible-412991?style=for-the-badge&logo=openai&logoColor=white">
  <img alt="Vitest" src="https://img.shields.io/badge/Vitest-6E9F18?style=for-the-badge&logo=vitest&logoColor=white">
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-F69220?style=for-the-badge&logo=pnpm&logoColor=white">
</p>


GlitchRoute is an OpenAI-compatible gateway that sits in front of the model providers you already
pay for. A client changes two things — the base URL and the key — and everything else stays the
same: model names, streaming, tool calls, embeddings. Behind that URL, GlitchRoute picks the
provider, holds the credentials, enforces quotas and falls back when an upstream fails.

It runs entirely on Cloudflare: a Worker for the gateway and admin API, D1 for records, KV for
cache, Durable Objects for atomic rate-limit and quota state, and Workers AI as a keyless provider.
There is no VPS, container host or Node server to operate.

Live deployment: <https://glitchroute.itzbyteglitch.workers.dev>

One administrator owns the installation and issues client keys. There is no registration, no
multi-tenancy and no customer account system, because none of that earns its keep for a gateway
one person operates.

```
OpenAI / Anthropic / Gemini clients
                │
                ▼
        GlitchRoute (Workers)
   auth → normalize → resolve → route → execute → normalize
                │
      D1 (records) · KV (cache) · Durable Objects (atomic state)
```

## What it does

**Routing.** Every request is resolved against the live catalogue: which models exist, which
accounts are healthy, what each one costs and how much quota is left. The winning candidate is
chosen by strategy — 22 of them, ported from OmniRoute with their original semantics — and the
losers stay ranked so the next failure has somewhere to go. The pipeline is described under
[Routing](#routing).

**Protocols.** OpenAI, Anthropic and Gemini request shapes are accepted and translated into one
canonical form, then translated back to whichever protocol the client used. Streaming is
re-encoded per protocol, so an Anthropic client can receive tokens produced by an OpenAI-shaped
upstream.

**Providers and credentials.** 52 catalog providers plus any custom OpenAI-compatible endpoint.
Credentials are AES-256-GCM encrypted in D1 and never returned by an API. OAuth with PKCE is
implemented for Google Gemini; other providers need an OAuth app before their flow can be used,
and the dashboard says so rather than pretending otherwise. Workers AI runs through the `AI`
binding with no credential at all.

**Safety and spend.** Per-key RPM, RPD, token and concurrency limits are enforced atomically in a
Durable Object. Provider accounts cool down on 429 and 402 and rejoin the pool when the window
reopens. Guardrails scan prompts for emails, phone numbers, Luhn-checked card numbers, SSNs, JWTs
and cloud keys, in `off`, `redact` or `block` mode. A daily budget ceiling can alert and stop
paid routing.

**Administration.** A React control plane covers overview, keys, providers, models, routing,
combos, analytics, logs and settings. Every control calls a real endpoint; nothing is simulated.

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
wrangler.jsonc.example  Worker, assets, D1, KV and Durable Object bindings (structure only)
CLOUDFLARE_SETUP.md     Account setup, bindings, secrets, safe deployment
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

Copy the local configuration templates (both are gitignored, or generated):

```bash
cp .env.example .dev.vars                 # wrangler dev reads .dev.vars
cp wrangler.jsonc.example wrangler.jsonc  # fill in your own ids, or: pnpm cf:config --from-remote
```

`wrangler dev` runs against a local SQLite copy of D1, a local KV store and a local Durable Object,
so a development server never touches production data.

Apply migrations locally, then start the Worker:

```bash
pnpm db:migrate:local
pnpm dev:worker
```

## Deploying to Cloudflare

The repository carries the structure, your machine carries the identifiers. `wrangler.jsonc` is
gitignored; `wrangler.jsonc.example` is the template. Full walkthrough, including dashboard setup
and what a deploy does and does not preserve: [CLOUDFLARE_SETUP.md](CLOUDFLARE_SETUP.md).

```bash
# one-time: create D1 + KV in the dashboard, then write the ids into a local config
pnpm cf:config --from-remote      # or: cp wrangler.jsonc.example wrangler.jsonc

# secrets live in the dashboard or here - never in the repository
wrangler secret put ENCRYPTION_KEY
wrangler secret put SESSION_SECRET

# schema, then a checked deployment
pnpm db:migrate:remote
pnpm preview        # build + preflight + dry run, no upload
pnpm deploy         # build + preflight + deploy + verify
```

`pnpm deploy` stops unless the preflight agrees with the live Worker: a binding that points at a
different database, a binding production has but the config does not declare, a missing secret or a
missing build all fail before anything is uploaded. It prints the target and asks you to type the
worker name.

`ENCRYPTION_KEY` must decode to exactly 32 bytes of base64url. Generate one with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Appearance

The interface follows the operating system theme and remembers a manual choice. Any URL also
accepts `?ui=dark` or `?ui=light`, which pins the theme for that visit — useful for screenshots,
demos and links that should open the way you intended. The parameter wins over the saved
preference, and the toggle updates it rather than fighting it.

### Brand assets

`apps/dashboard/public/brand/` holds the traced artwork in both palettes: the horizontal lockup
(`glitchroute-logo-{light,dark}.svg`), the compact lockup, the app icon, plus the raster
derivatives the browser needs (`favicon-32*.png`, `apple-touch-icon.png`, `icon-192/512.png`,
`og.png`). Every mark ships twice because the theme is a `data-theme` attribute, not a
`prefers-color-scheme` query — `BrandMark` mounts both sources and CSS shows the matching one, so a
pinned `?ui=` theme cannot disagree with the icon.

## Public site, playground and the control plane

Three kinds of page share the Worker:

| Path | Who it is for | Notes |
| --- | --- | --- |
| `/` | anyone | landing page; no sign-in form, no login modal |
| `/docs` | anyone | public documentation |
| `/playground` | anyone with a client key | sends a real request through this deployment |
| `/signin` | the administrator | the only sign-in entry point |
| `/control` | the administrator | the dashboard; unauthenticated visits redirect to `/signin` |

Nothing on the public pages links to `/signin`, and no page renders a login form outside `/signin`.

### Public or private installation

`GLITCHROUTE_PUBLIC_MODE` decides which of those pages a build contains:

| Value | What a visitor gets |
| --- | --- |
| `1` | the landing page, public docs and playground at `/`; the control plane stays behind `/signin` |
| unset | the administrator sign-in page at `/`, and `/docs` and `/playground` redirect to it |

It is a build-time presentation switch — the dashboard is compiled with it — so changing it needs
a rebuild and a redeploy. It never changes what the server authorises: every `/admin/api/*` route
checks the session cookie and the CSRF header on every request, in both modes.
The playground keeps the key in component memory only: it is never written to storage, never logged,
and the generated cURL always carries `YOUR_GLITCHROUTE_API_KEY` rather than the real value.

## First run

Open `/signin`. The dashboard shows first-run setup and asks for the administrator email, a
password of at least 12 characters, and the `BOOTSTRAP_TOKEN`. The endpoint refuses to run once an
administrator exists, so the token stops being useful the moment setup succeeds.

If the password is lost, delete the administrator rows and run setup again:

```bash
wrangler d1 execute glitchroute --remote --command "DELETE FROM admin_sessions; DELETE FROM admin;"
```

## Connect an OpenAI-compatible client

Replace `YOUR_GLITCHROUTE_DOMAIN` with the hostname of your Worker and
`YOUR_GLITCHROUTE_API_KEY` with a client key created in the control plane.

```python
from openai import OpenAI

client = OpenAI(
    base_url="https://YOUR_GLITCHROUTE_DOMAIN/v1",
    api_key="YOUR_GLITCHROUTE_API_KEY",
)
print(client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "hello"}],
).choices[0].message.content)
```

```bash
curl https://YOUR_GLITCHROUTE_DOMAIN/v1/chat/completions \
  -H "Authorization: Bearer YOUR_GLITCHROUTE_API_KEY" \
  -H "content-type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"hello"}]}'
```

Anthropic clients send `x-api-key: YOUR_GLITCHROUTE_API_KEY` to `/v1/messages`. Gemini clients send
`x-goog-api-key: YOUR_GLITCHROUTE_API_KEY` to `/v1beta/models/{model}:generateContent`.

### Endpoints

| Protocol | Routes |
| --- | --- |
| OpenAI | `POST /v1/chat/completions`, `GET /v1/models`, `POST /v1/embeddings`, `POST /v1/responses` |
| Anthropic | `POST /v1/messages`, `POST /v1/messages/count_tokens` |
| Gemini | `POST /v1beta/models/{model}:generateContent`, `:streamGenerateContent`, `GET /v1beta/models` |
| Agents | `POST /mcp` (JSON-RPC), `POST /a2a`, `GET /.well-known/agent-card.json` |
| Ops | `GET /health`, and `/admin/api/*` behind an administrator session |

Image, audio and moderation routes are not implemented. They return a clear 404 instead of
silently dropping fields, which is the failure mode that costs you an afternoon.

## Adding a provider

**Providers** is a catalogue, not a dropdown. Every entry in the registry is a card with its mark,
category, auth kind, and — once connected — how many accounts and models it has and how many of
those models are free. Search and category filters narrow the grid; **Connected only** hides
everything you have not set up. Selecting a card opens that provider: its accounts, their model
access, and every model it has registered.

Connecting a provider registers it with its seed models and classifies those models for free-tier
eligibility in one step. Adding an account attaches a credential to it; a keyless provider such as
Workers AI or Pollinations needs no credential at all and routes immediately.

### Model access per account

An account is not just a key — it is a routing source with its own policy. Each account carries a
model access mode:

| Mode | Serves |
| --- | --- |
| `all` | every model its provider offers |
| `free` | only models with confirmed free-tier eligibility |
| `selected` | only the models ticked in the picker |
| `filter` | models matching include globs such as `llama-*` or `*coder*` |

An exclude list applies in every mode, so `*-preview` can be banned once and stay banned. Policies
are evaluated while candidates are built, which means a model an account may not serve never
reaches a strategy, a score or a fallback list.

### Free means confirmed, not plausible

A model is only marked free when a price or an eligibility source says so. The classifier records
what it actually knows:

| Confidence | Meaning |
| --- | --- |
| `verified` | the provider publishes a zero price for input and output |
| `provider` | the provider itself is keyless and free (Pollinations, Workers AI) |
| `manual` | an administrator set it, and that decision survives reclassification |
| `inferred` | the model id mentions "free", but no pricing confirms it |
| `unknown` | no pricing or eligibility metadata at all |

Only `verified`, `provider` and `manual` models join the `free` routing profile. A model named
`…:free` with no published price stays out of the free pool and is labelled **possibly free** in
the dashboard, because guessing there would quietly move someone's traffic onto a paid endpoint.
**Models → Reclassify** re-runs the classifier over the whole registry and skips manual overrides.

## Routing

The default strategy lives in `system_settings` and is editable under **Routing**. Per-model and
per-provider overrides live in `routing_policies`; combos carry their own strategy. A request moves
through seven steps:

1. Authenticate the client key and reserve limits in the Durable Object.
2. Normalize the request and infer requirements — vision, tools, embeddings, context size.
3. Resolve the name: combo, then alias, then exact model, then `auto`.
4. Build the candidate pool from enabled providers, models and accounts.
5. Filter by capability, context window, health, cooldown and exclusions.
6. Apply the strategy, execute, and retry or fall back on transient failures only.
7. Normalize the response for the client protocol and record usage.

Strategies: `auto`, `cache-optimized`, `context-optimized`, `context-relay`, `cost-optimized`,
`expiry-first`, `fill-first`, `fusion`, `headroom`, `jev`, `least-used`, `lkgp`, `p2c`, `pipeline`,
`priority`, `quota-weighted`, `random`, `reset-aware`, `reset-window`, `round-robin`,
`strict-random`, `weighted`.

Aliases: `auto`, `auto/fast`, `auto/cheap`, `auto/coding`, `auto/smart`, `auto/lkgp`,
`auto/subscription`, `auto/thrifty`, `auto/offline`, `auto/chaos`. Each maps to a strategy plus a
capability preference, so `auto/cheap` is not the same request as `auto/smart`.

#### Routing profiles

A profile is a name you can send as `model` instead of a model id. Each one is a fixed, stated
policy — not a promise about speed or price:

| Profile | Pool it routes over | Strategy |
| --- | --- | --- |
| `auto` | every eligible candidate | `auto` |
| `free` | confirmed free models only; never falls back to paid | `auto` |
| `coding` | models advertising tool use and structured output | `auto` |
| `fast` | all eligible candidates, lowest observed latency first | `p2c` |
| `cheap` | all eligible candidates, lowest blended price first | `cost-optimized` |
| `balanced` | all eligible candidates | `auto` |
| `quality` | all eligible candidates, highest capability first | `auto` |

Profiles appear in `GET /v1/models`, so a client can offer them in its model picker, and the
dashboard's **Routing** page renders each one as a card that fills the preview with a click. An
empty `free` pool is reported as an empty pool; it is never silently widened.

## Combos

A combo publishes one model name over several upstream candidates, with weights, order and its
own strategy. This is how a provider swap happens without touching client code. The live
installation ships one:

| Combo | Strategy | Candidates |
| --- | --- | --- |
| `fast` | `auto` | Workers AI `llama-3.3-70b-instruct-fp8-fast` (weight 2), OpenRouter `llama-3.3-70b-instruct` (1), Pollinations `openai` (1) |

`POST /admin/api/combos/{id}/test` resolves a combo against the current catalogue without
executing anything.

## Resource limits (free tier)

- Workers: 100k requests/day and 10 ms CPU per request; paid plans raise both.
- D1: 5M rows read/day, 100k rows written/day, 5 GB storage.
- KV: 100k reads/day, 1k writes/day, 1 GB storage.
- Durable Objects: SQLite-backed; free-tier request and storage limits apply.
- Workers AI: a daily neuron allowance, which semantic routing spends on every request.

The code respects those limits: no per-chunk writes while streaming, daily usage summaries, at
most four attempts per request, a 60-second cache on the public model list, and a single cron for
retention pruning and credential probes.

## What it does not do

- No image, audio or moderation endpoints. They return 404 with an explanation.
- `/v1/responses` streams are rejected; use `/v1/chat/completions` for streaming.
- Gemini `:embedContent` is not implemented; use `/v1/embeddings` with an OpenAI-compatible
  embedding provider.
- Semantic cache is deliberately absent. A near-miss answer on the hot path is worse than a miss.
- R2 snapshots are wired but inactive until R2 is enabled on the account.
- OAuth beyond Google Gemini needs provider credentials you supply.
- Node-only upstream transports — CLI proxies, MITM interception, the Electron shell — are out of
  scope for an edge runtime.

## Caching and headers

`apps/dashboard/public/_headers` owns everything the asset layer serves, because only API paths
reach the Worker:

- `/`, `/index.html`, `/docs`, `/signin`, `/control`, `/playground`, `/theme-init.js` —
  `public, max-age=0, must-revalidate`, so a deploy is picked up on the next navigation while the
  HTML itself is never served stale from an intermediary.
- `/assets/*` — one year, `immutable`. The names are content hashes.
- `/brand/*`, `/fonts/*` — one week.
- Every static response carries the CSP (`default-src 'self'`, `script-src 'self'`,
  `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `nosniff` and a referrer policy.

`wrangler.jsonc` lists only `/v1/*`, `/v1beta/*`, `/admin/*`, `/api/*`, `/health`, `/mcp`, `/a2a`
and `/.well-known/agent-card.json` in `run_worker_first`. A docs read therefore costs zero Worker
invocations and the landing page costs one (`/api/stats`).

The theme bootstrap is a file (`/theme-init.js`) rather than an inline script so the CSP can stay
`script-src 'self'` without a hash to maintain.

## Security notes

- Administrator sessions and client keys are separate systems with separate tables and secrets.
- Provider URLs are checked against loopback, private ranges, link-local and metadata endpoints,
  and internal DNS names before any request leaves the Worker.
- Logs redact `sk_gr_` keys, bearer tokens, JWTs and credential-shaped fields.
- Sessions are HttpOnly, Secure and SameSite=Strict with a 12-hour expiry. Mutations need a CSRF
  token, and login attempts are rate limited.
- API responses are `no-store`; the only cacheable endpoint is `/api/stats` (aggregate counts, 60s).
- `/admin/api/*` is same-origin only: no CORS headers on responses or preflights, so a browser
  cannot read admin data even if a session cookie were ever sent cross-site. `/v1/*` keeps
  `access-control-allow-origin: *` because its credential is a bearer key, not a cookie.
- The static shell is covered by the same CSP as the API, enforced by `_headers` rather than the
  Worker, so a page served straight from the edge cannot skip it.
- Rotate `ENCRYPTION_KEY` only with a re-encryption migration: existing ciphertexts are bound to
  the current key.

`scripts/security-probe.mjs` is the adversarial suite behind the last audit: it needs no
dependencies and exits non-zero on any finding.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `503 No provider is configured` | Add a provider and an account with a credential |
| `502 provider_error` | The upstream rejected the request; check the key and the model id |
| `403 This API key has been revoked` | Rotate or recreate the key |
| `403 CSRF validation failed` | Reload the dashboard; the session CSRF token expired |
| Setup reports bootstrap disabled | Set the `BOOTSTRAP_TOKEN` Worker secret |
| An account flips to `cooling down` | Upstream rate limit or failure; the cooldown clears itself |
| Model missing from `/v1/models` | The model or its provider is disabled, or the key is restricted |

## Documentation

Notes on architecture, the API surface, providers, OAuth, routing, strategies, combos,
security, deployment, the database, development and troubleshooting are kept outside this
repository. This README is the committed description of the system.

## License

MIT — see `LICENSE`. Upstream attribution is in `THIRD-PARTY-NOTICES.md`.
