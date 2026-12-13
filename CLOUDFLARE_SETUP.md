# Cloudflare setup

How to run GlitchRoute on a Cloudflare account of your own, without putting that account's
identifiers in Git.

The short version: the repository carries the *structure* (`wrangler.jsonc.example`), your machine
carries the *identifiers* (`wrangler.jsonc`, gitignored), and the dashboard carries everything the
platform lets it carry — secrets, extra vars, custom domains and the resources themselves.

Placeholders in this document are written as `<UPPER_CASE>`. Nothing here is a real value.

---

## 1. Required Cloudflare resources

| Resource | Name used by this project | Binding | Notes |
| --- | --- | --- | --- |
| Worker | `glitchroute` | — | the gateway and the admin API |
| Workers Static Assets | `apps/dashboard/dist` | `ASSETS` | the dashboard build, uploaded with the Worker |
| D1 database | `glitchroute` | `DB` | accounts, keys, usage, routing records |
| KV namespace | `glitchroute-cache` | `CACHE` | cache, short-lived state |
| Durable Object class | `Coordinator` | `COORDINATOR` | atomic quota and rate-limit state, SQLite-backed |
| Workers AI | account-level | `AI` | keyless inference and embeddings |
| Secrets | `ENCRYPTION_KEY` | — | never in Git, never in `vars` |

Optional, not created by this project: R2 bucket `glitchroute-backups` (`BACKUPS`), Gemini OAuth
credentials, `BOOTSTRAP_TOKEN`, `PUBLIC_BASE_URL`.

R2 is deliberately absent. Enabling it is a separate decision: uncomment the `r2_buckets` entry in
your local `wrangler.jsonc`, create the bucket, and redeploy.

---

## 2. Dashboard setup

Create the resources in the dashboard before the first deploy. Creating them with Wrangler also
works; the point is that the ids end up in your local config, not in the repository.

1. **D1** → *Workers & Pages → D1 SQL Database → Create*. Name it `glitchroute`. Copy the database
   id from the database page (`<D1_DATABASE_ID>`).
2. **KV** → *Workers & Pages → KV → Create a namespace*. Name it `glitchroute-cache`. Copy the
   namespace id (`<KV_NAMESPACE_ID>`).
3. **Workers AI** needs no setup; the binding is declared in config.
4. **Secrets** → after the first deploy, *Worker → Settings → Variables and Secrets → Add*, type
   **Secret**:
   - `ENCRYPTION_KEY` — 32 bytes, base64url: `openssl rand -base64 32 | tr '+/' '-_'`
   That is the only secret the code reads. Administrator sessions are opaque random tokens hashed
   into D1, so there is no session-signing key to set or rotate; an installation created before this
   change may still carry an unused `SESSION_SECRET`, which can be deleted at any time.
   Secrets are write-only in the dashboard: you can replace one, never read it back.
5. **Custom domain / routes** → *Worker → Settings → Domains & Routes*. Add the domain here, not in
   `wrangler.jsonc`. This project ships no `routes` entry, so Wrangler never touches them. The
   production deployment answers on `https://glitchroute.itzbyteglitch.eu.cc`.
   Turning the `workers.dev` route off is *not* a dashboard setting that survives: it is pinned in
   the config as `"workers_dev": false` (and `"preview_urls": false`), because Wrangler re-enables
   both on every upload. Leave those two lines alone.

Nothing in the dashboard can create the Durable Object class: it is declared by the migration in
`wrangler.jsonc` and applied on deploy. See §4.

---

## 3. Binding names and expected types

These names are the runtime contract in `apps/gateway/src/env.ts`. Changing one is a code change,
not a configuration change.

| Binding | Type in `env.ts` | Source |
| --- | --- | --- |
| `DB` | `D1Database` | `d1_databases[0]` |
| `CACHE` | `KVNamespace` | `kv_namespaces[0]` |
| `COORDINATOR` | `DurableObjectNamespace` | `durable_objects.bindings[0]` |
| `AI` | `Ai` | `ai` |
| `ASSETS` | `Fetcher` | `assets.binding` |
| `ENVIRONMENT` | `string` | `vars` |
| `GLITCHROUTE_PUBLIC_MODE` | `string` | `vars`, also baked into the dashboard build |
| `ENCRYPTION_KEY` | `string` | secret |
| `BOOTSTRAP_TOKEN` | `string?` | secret, optional |
| `GOOGLE_OAUTH_CLIENT_ID` / `_SECRET` | `string?` | secrets, optional |
| `PUBLIC_BASE_URL` | `string?` | var, optional |
| `BACKUPS` | `R2Bucket?` | not bound |

`tests/cf-config.test.ts` fails if a binding in the template is not in `env.ts`, so the two cannot
drift silently.

---

## 4. Configuring D1, KV, Durable Objects and service bindings

### What survives a deploy, and what does not

This is the part that bites. On **Wrangler 4.172**, `wrangler deploy` uploads the binding set it
reads from the configuration file, and the uploaded set *replaces* the Worker's bindings.

| Setting | Dashboard edit survives `wrangler deploy`? | Where it must live |
| --- | --- | --- |
| D1 binding | **No** — replaced by config | `wrangler.jsonc` |
| KV binding | **No** — replaced by config | `wrangler.jsonc` |
| Durable Object binding | **No** — replaced by config | `wrangler.jsonc` |
| Worker service binding | **No** — replaced by config | `wrangler.jsonc` |
| Durable Object migration | Not editable in the dashboard | `wrangler.jsonc` |
| Secret (`secret_text`) | **Yes** — never deleted by deploy | dashboard or `wrangler secret put` |
| Var in `vars` | Yes — config value wins | `wrangler.jsonc` |
| Var added only in the dashboard | **Yes, with `keep_vars: true`**; deleted without it | dashboard |
| Custom domain / route | **Yes** — Wrangler only writes routes declared in config | dashboard |
| `workers.dev` route, preview URLs | **No** — re-enabled on every upload unless pinned | `wrangler.jsonc` |
| Compatibility date, crons, observability | No — config wins | `wrangler.jsonc` |

Wrangler 3 had a `keep_bindings` option for the first four rows. **It is not in the 4.172 schema**
(`node_modules/wrangler/config-schema.json`) and `wrangler deploy --help` offers only `--keep-vars`,
so there is no supported way to keep a dashboard-added binding across a deploy. That is why the
template declares every binding the Worker needs, and why `pnpm cf:preflight` fails if production
has a binding the config does not declare — that deploy would delete it.

Consequence, stated plainly: **bindings are deployment-time configuration**. The dashboard is where
you create and inspect resources; the config is where the binding is declared. Vars, secrets and
domains are genuinely dashboard-managed — with one exception worth remembering, because it looks
like a domain but is not one: the `workers.dev` route and preview URLs are script settings, and
Wrangler switches them back on at every upload unless `"workers_dev": false` and
`"preview_urls": false` are in the config. An unpinned config gives a Worker with a custom domain a
second, stale address, which is exactly what `pnpm cf:preflight` now refuses to deploy.

### D1

```jsonc
"d1_databases": [{
  "binding": "DB",
  "database_name": "glitchroute",
  "database_id": "<D1_DATABASE_ID>",
  "migrations_dir": "migrations"
}]
```

`database_name` is documentation; only `database_id` binds. Preflight compares both and stops if the
id points at a differently named database — that is how a deploy ends up writing to the wrong place.

Apply schema changes with `pnpm db:migrate:remote`. Migrations are not applied by `wrangler deploy`.

### KV

```jsonc
"kv_namespaces": [{ "binding": "CACHE", "id": "<KV_NAMESPACE_ID>" }]
```

### Durable Objects

```jsonc
"durable_objects": { "bindings": [{ "name": "COORDINATOR", "class_name": "Coordinator" }] },
"migrations": [{ "tag": "v1", "new_sqlite_classes": ["Coordinator"] }]
```

The migration history is append-only. Add a new entry with a new tag for every class you add; never
edit an applied tag. Deleting the `migrations` array does not delete the class, but it does remove
the record of how it was created.

### Service bindings

None are used today. If you add one, declare it:

```jsonc
"services": [{ "binding": "UPSTREAM", "service": "<OTHER_WORKER_NAME>" }]
```

and add the binding to `Env` in `apps/gateway/src/env.ts`. Preflight treats an undeclared service
binding in production as a failure for the same reason as any other binding: the deploy would
delete it.

---

## 5. Secrets and environment variables

Secrets are set once, in the dashboard or with Wrangler, and are never written by this project's
scripts:

```bash
wrangler secret put ENCRYPTION_KEY --name glitchroute
```

`wrangler deploy` does not touch existing secrets. Preflight verifies that the required secret
exists by name (it never reads a value — the API returns names only) and stops with the exact command
to run if one is missing.

Non-secret configuration (`ENVIRONMENT`, `GLITCHROUTE_PUBLIC_MODE`) lives in `vars`. `keep_vars:
true` means a var you add in the dashboard survives a deploy; a var declared in `vars` always wins.

---

## 6. Local development

```bash
pnpm install
cp .env.example .dev.vars            # wrangler dev reads .dev.vars; both files are gitignored
cp wrangler.jsonc.example wrangler.jsonc
# fill in your own ids, or: pnpm cf:config --from-remote

pnpm db:migrate:local               # local SQLite copy of the schema
pnpm dev:worker                     # Worker + assets on http://127.0.0.1:8787
pnpm dev                            # dashboard with HMR on http://127.0.0.1:5173
```

`wrangler dev` emulates D1, KV and the Durable Object locally, under `.wrangler/`. Those are local
resources: the ids in your `wrangler.jsonc` name the production resources for *deployment*, but a
local dev server never connects to them. There is no `--remote` flag in any script here, on purpose.

`.dev.vars` holds local-only values. `.env.example` is the tracked template — copy it to `.dev.vars`, which `wrangler dev` reads and Git ignores.

---

## 7. Type generation

```bash
pnpm cf:types        # wrangler types -> worker-configuration.d.ts (gitignored)
pnpm typecheck       # tsc over the whole workspace
```

`wrangler types` reads your local `wrangler.jsonc`, so run it after `pnpm cf:config`. The generated
file is gitignored because it names your bindings; the hand-written `apps/gateway/src/env.ts` remains
the contract the application imports, and `tests/cf-config.test.ts` keeps it aligned with the
template.

---

## 8. Safe deployment

```bash
pnpm preview     # build + preflight + wrangler deploy --dry-run: no upload
pnpm deploy      # build + preflight + deploy + verify
```

`pnpm deploy` runs in this order and stops at the first failure:

1. **Build** the dashboard with `GLITCHROUTE_PUBLIC_MODE=1`, so the assets and the runtime var agree.
2. **Preflight** (`scripts/cf-preflight.mjs`):
   - refuses if `wrangler.jsonc` is missing or still contains `REPLACE_WITH_…` placeholders;
   - refuses if `apps/dashboard/dist/index.html` is missing;
   - checks the D1 id resolves, and that its name matches `database_name`;
   - checks the KV namespace id resolves;
   - compares every binding against the live Worker: a different id is an error (the deploy would
     rebind production), an undeclared production binding is an error (the deploy would delete it);
   - checks `ENCRYPTION_KEY` exists by name;
   - prints the target — worker, masked account, compat date, bindings, secrets, vars — and asks you
     to type the worker name. Non-interactive shells must set `CF_DEPLOY_CONFIRM=1`;
   - writes `.wrangler/preflight.json`, the baseline the next step compares against.
3. **Deploy** with `wrangler deploy`.
4. **Verify** (`scripts/cf-verify.mjs`): re-reads the Worker, fails if any binding or secret that
   existed before the upload is gone, then fetches `/health`.

`--check` runs the preflight without prompting (used by `pnpm preview`).

The scripts never create, delete or rename a resource. They only read the account, then deploy the
code and the declared binding set.

---

## 9. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `wrangler.jsonc not found` | fresh clone | `pnpm cf:config --from-remote`, or copy the example and fill in ids |
| `still contains placeholders` | template copied, ids not filled | same |
| `Binding DB is … in production but … in wrangler.jsonc` | config points at another database | fix the id; do not deploy |
| `Production has bindings wrangler.jsonc does not declare` | dashboard-added binding | declare it in config first, then deploy |
| `Secret ENCRYPTION_KEY is missing` | never set, or wrong Worker | `wrangler secret put ENCRYPTION_KEY --name glitchroute` |
| `CLOUDFLARE_API_TOKEN is not set` | no credentials in the shell | export a token, or `wrangler login` for deploy-only work |
| `/health` fails after deploy | Worker threw on boot — usually a missing binding | `wrangler tail`, then `wrangler rollback` |
| Landing page missing in production | dashboard built without `GLITCHROUTE_PUBLIC_MODE=1` | `pnpm deploy` (it bakes the flag) |

Rollback: `wrangler rollback --name glitchroute` restores the previous version, including its
bindings.

---

## 10. Verifying that a deployment preserved production configuration

Three layers, cheapest first:

1. **Before**: `pnpm cf:preflight --check`. It prints the live binding table next to the config's
   expectations. Anything it would remove or rebind is a hard failure.
2. **After**: `pnpm cf:verify`. It diffs the live binding and secret set against the baseline written
   by the preflight and fails if something disappeared. It also calls `/health`.
3. **By hand**: *Worker → Settings → Bindings* in the dashboard should list `DB`, `CACHE`,
   `COORDINATOR`, `AI`, `ASSETS`, the two secrets and the two vars. `wrangler deployments list`
   shows the version history; `wrangler rollback` reverts.

A deploy that drops a dashboard-managed *var* is prevented by `keep_vars: true`. A deploy that drops
a dashboard-managed *binding* is prevented by the preflight refusing to run.

---

## Why Wrangler, and not `cf` with `cloudflare.config.ts`

`cf` is Cloudflare's newer CLI and `cloudflare.config.ts` is its typed config. Both are beta. The
migration path exists (`cf migrate`), and it covers most of what this project uses: KV, D1, assets,
vars, crons, observability and service bindings all have a builder.

Two things decided it for this project:

- **Durable Object migrations are not converted.** `cf migrate` maps `migrations` to `worker.exports`
  and leaves it as a manual follow-up: you must re-declare every live class with its storage type and
  decide which tombstones to keep. Getting that wrong on a live quota/rate-limit object is a
  production incident, not a refactor.
- **Beta surface.** The `cf` documentation states commands and configuration can change before the
  stable release, and recommends keeping Wrangler for a project that already has a `wrangler.jsonc`.

Wrangler 4.172 deploys this stack with a config whose only account-specific values are two ids held
outside Git — which is the actual goal. Moving to a beta config format would add migration risk
without removing a single identifier from the repository. Revisit when `cf` is stable and
`cf migrate` converts Durable Object exports.
