# Third-Party Notices

GlitchRoute is an independent implementation distributed under the MIT license found in the
repository's `LICENSE` file. That file is authoritative and is not modified by this notice.

## Simple Icons (provider marks)

`apps/dashboard/src/provider-icons.tsx` embeds SVG path data taken from
[Simple Icons](https://simpleicons.org), which is released under CC0 1.0. The paths are checked into
this repository as data so the dashboard ships no icon runtime and no network request. Simple Icons
omits marks it cannot redistribute — OpenAI, Groq, Cohere and Cerebras among them — so those
providers render a monogram tile instead. Provider names and marks remain trademarks of their owners; their presence
here identifies an upstream API and implies no endorsement or affiliation.

`simple-icons` stays a dashboard devDependency so the data can be regenerated, and is not part of
any deployed bundle.

## OmniRoute (upstream reference)

- Project: OmniRoute
- Repository: https://github.com/cheaper-inference/omniroute
- Reference branch: `release/v3.8.56`
- Commit inspected: `34b69d6a0bd63f32fd39e64fb3c76c716577d404` (2026-12-10)
- License: MIT (see the upstream repository `LICENSE`)
- Retrieved with: shallow clone of the single required branch (`git clone --depth 1 --branch release/v3.8.56`)

### What was reused

GlitchRoute is a Cloudflare-native reimplementation. No upstream source files were copied
verbatim into this repository; instead the following behaviours were studied in the upstream
source and re-implemented in TypeScript for the Workers runtime:

| Area | Upstream reference (informational) | Classification |
| --- | --- | --- |
| Routing strategy names and normalisation aliases | `src/shared/constants/routingStrategies.ts` | Adapted |
| Strategy semantics (fill-first, round-robin, p2c, random, least-used, cost-optimized, strict-random, expiry-first) | `src/sse/services/auth.ts` | Re-implemented |
| Combo resolution strategies and weighted fallback ordering | `src/domain/comboResolver.ts` | Re-implemented |
| Provider capability/catalog concepts | `src/lib/providers/catalog.ts` | Adapted |
| Response cache behaviour | `src/lib/cache/*` | Re-implemented on KV |
| Request compaction | `src/lib/compression/*` | Re-implemented (deterministic only) |
| Credential/account model and quota concepts | `src/domain/*`, `src/lib/db/*` | Adapted |

Every item above was rewritten to run on Cloudflare Workers with D1, KV and Durable Objects.
Upstream Next.js application code, the dashboard UI, and Node-only subsystems were not copied.

## Runtime dependencies

| Package | License | Purpose |
| --- | --- | --- |
| react / react-dom | MIT | Administrator dashboard |
| vite | MIT | Dashboard build tooling |
| wrangler | MIT / Apache-2.0 | Cloudflare development and deployment CLI |
| typescript, vitest, eslint, typescript-eslint | MIT / Apache-2.0 | Development tooling |

No third-party runtime package is bundled into the Worker beyond the platform runtime; the
Worker bundle contains only this repository's source.

## Attribution obligations

Upstream OmniRoute is MIT licensed. If any future change imports upstream source verbatim, the
original copyright header must be preserved and this file updated with the exact files and
commit. GlitchRoute branding remains independent of the upstream project.
