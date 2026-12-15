import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BrandMark } from "../BrandMark";
import { INDEPENDENT_PROJECT_DISCLAIMER } from "../ui";
import "../docs.css";

const BASE = "https://YOUR_GLITCHROUTE_DOMAIN";

interface Section {
  id: string;
  title: string;
  group: string;
  keywords: string;
  body: ReactNode;
}

function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const copy = useCallback(() => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    });
  }, [text]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button type="button" className="d-copy" data-copied={copied} onClick={copy} aria-live="polite">
      {copied ? "copied" : "copy"}
    </button>
  );
}

function Code({ label, code }: { label?: string; code: string }) {
  return (
    <div className="d-code">
      <div className="d-code-head">
        <span>{label ?? "shell"}</span>
        <Copy text={code} />
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

const Note = ({ title = "Note", children }: { title?: string; children: ReactNode }) => (
  <div className="d-note"><b>{title}</b><p>{children}</p></div>
);

const Warn = ({ title = "Careful", children }: { title?: string; children: ReactNode }) => (
  <div className="d-warn"><b>{title}</b><p>{children}</p></div>
);

const SECTIONS: Section[] = [
  {
    id: "overview",
    title: "What GlitchRoute is",
    group: "Start here",
    keywords: "intro overview architecture gateway router cloudflare worker d1 kv durable objects",
    body: (
      <>
        <p>
          GlitchRoute is a single endpoint in front of many LLM providers. It speaks the OpenAI,
          Anthropic and Gemini wire formats, keeps a live catalogue of models and accounts, and picks
          a provider for every request with a strategy you choose. When the first choice fails it
          retries down a ranked list instead of returning an error.
        </p>
        <p>
          It runs entirely on Cloudflare: a Worker for the request path, D1 for state, KV for the
          response cache, a Durable Object for atomic quota and cooldown counters, Workers AI for
          keyless inference and prompt embeddings, and Workers Assets for the dashboard.
        </p>

        <h3>Request lifecycle</h3>
        <Code
          label="request lifecycle"
          code={`key auth  →  rate limits (Durable Object)  →  guardrails
   →  cache lookup (KV, exact match)
   →  resolve model alias / combo
   →  filter candidates by kind, capability, health, quota
   →  score with the strategy  →  execute upstream
   →  on 429/402/5xx: cool the account, retry next candidate
   →  translate the response back to the caller's protocol
   →  write ledger + usage, return routing headers`}
        />

        <h3>Stack</h3>
        <table className="d-table">
          <thead><tr><th>Layer</th><th>Binding</th><th>What it holds</th></tr></thead>
          <tbody>
            <tr><td>Runtime</td><td><code>Worker</code></td><td>Routing, protocol translation, admin API</td></tr>
            <tr><td>Database</td><td><code>DB</code> (D1)</td><td>Providers, accounts, models, keys, logs, usage, settings</td></tr>
            <tr><td>Cache</td><td><code>CACHE</code> (KV)</td><td>Exact-match response cache with TTL</td></tr>
            <tr><td>Coordination</td><td><code>COORDINATOR</code> (DO)</td><td>Per-key rate limits, account cooldowns, login throttling</td></tr>
            <tr><td>Inference</td><td><code>AI</code></td><td>Keyless Workers AI models and semantic-routing embeddings</td></tr>
            <tr><td>Frontend</td><td><code>ASSETS</code></td><td>React dashboard, landing page, this documentation</td></tr>
          </tbody>
        </table>

        <Note title="No signup">
          Everything you are reading is public. The control plane is a single-administrator instance:
          the first visit claims it, and there is no path to create a second account.
        </Note>
      </>
    ),
  },
  {
    id: "quickstart",
    title: "Quickstart",
    group: "Start here",
    keywords: "quickstart first request setup key provider five minutes",
    body: (
      <>
        <p>From zero to a routed completion in six steps. This assumes the deployment in <a href="#deploy">Deploy</a> already exists.</p>
        <ol>
          <li><strong>Claim the instance.</strong> Open <code>/signin</code>, enter the bootstrap token from the <code>BOOTSTRAP_TOKEN</code> secret, and choose the administrator email and password.</li>
          <li><strong>Add a provider.</strong> Control plane → Providers → pick a catalogue entry (or add a custom OpenAI-compatible base URL).</li>
          <li><strong>Add an account.</strong> Paste the upstream API key. It is encrypted with AES-256-GCM before it touches D1.</li>
          <li><strong>Sync models.</strong> Providers → account → Discover. Models land in the catalogue with pricing and capability flags.</li>
          <li><strong>Create a client key.</strong> API Keys → New key. Copy the <code>sk_gr_…</code> value — it is shown once. That value is what <code>YOUR_GLITCHROUTE_API_KEY</code> stands for in every example.</li>
          <li><strong>Call it.</strong> Replace <code>YOUR_GLITCHROUTE_DOMAIN</code> with your Worker host and call it with any OpenAI-compatible SDK.</li>
        </ol>
        <Code
          label="first request"
          code={`export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl ${BASE}/v1/chat/completions \\
  -H "Authorization: Bearer $GLITCH_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto","messages":[{"role":"user","content":"hello"}]}'`}
        />
        <p>
          The response carries <code>x-glitchroute-model</code>, <code>x-glitchroute-provider</code> and
          <code> x-glitchroute-strategy</code> so you can see what answered. The same decision is in
          the request ledger.
        </p>
      </>
    ),
  },
  {
    id: "playground",
    title: "Playground",
    group: "Start here",
    keywords: "playground request builder test key protocol openai anthropic gemini curl",
    body: (
      <>
        <p>
          <a href="/playground">/playground</a> sends a real request through this deployment. Pick a
          protocol, paste a client key and edit the body; the response pane shows the status, the
          routing headers and the raw JSON, and the cURL block below is the same call with
          placeholders substituted so it is safe to paste into a ticket.
        </p>
        <table className="d-table">
          <thead><tr><th>Protocol</th><th>Endpoint the page calls</th></tr></thead>
          <tbody>
            <tr><td>OpenAI · chat completions</td><td><code>POST /v1/chat/completions</code></td></tr>
            <tr><td>Anthropic · messages</td><td><code>POST /v1/messages</code></td></tr>
            <tr><td>Gemini · generateContent</td><td><code>{"POST /v1beta/models/{model}:generateContent"}</code></td></tr>
          </tbody>
        </table>
        <p>
          The key lives in the page's memory for as long as the tab is open. It is not written to
          storage, not sent anywhere except this deployment, and not logged by the page.
        </p>
        <Note title="Reading the answer">
          A <code>401</code> means the key was rejected — the gateway is reachable. A <code>429</code>
          with <code>code: quota_exceeded</code> comes from the upstream provider, not from
          GlitchRoute: check the account's quota and cooldown in the control plane.
        </Note>
      </>
    ),
  },
  {
    id: "local",
    title: "Local development",
    group: "Start here",
    keywords: "local dev wrangler miniflare pnpm install migrate test port 12000",
    body: (
      <>
        <h3>Requirements</h3>
        <ul>
          <li>Node 20 or newer, pnpm 9.</li>
          <li>A Cloudflare account only if you want to deploy; local development runs on Miniflare.</li>
        </ul>
        <Code
          label="install and run"
          code={`pnpm install
pnpm --filter @glitchroute/gateway exec wrangler d1 migrations apply glitchroute --local
pnpm dev            # wrangler dev, http://127.0.0.1:8787
pnpm --filter @glitchroute/dashboard dev   # vite, proxies /admin and /v1`}
        />
        <p>
          Local state lives in <code>.wrangler/state</code> (D1, KV, Durable Objects). Deleting that
          directory resets the instance; migrations rebuild it.
        </p>
        <h3>Checks</h3>
        <Code
          label="the same gates CI runs"
          code={`pnpm test          # vitest, 80+ unit and integration tests
pnpm exec tsc -p tsconfig.json --noEmit
pnpm lint          # eslint, zero warnings allowed
pnpm build         # vite build for the dashboard`}
        />
        <Note title="Local secrets">
          Put <code>ENCRYPTION_KEY</code> and <code>SESSION_SECRET</code> in <code>.dev.vars</code>.
          They are ignored by git. Use long random strings; rotating them invalidates sessions and
          stored provider credentials.
        </Note>
      </>
    ),
  },
  {
    id: "deploy",
    title: "Deploy to Cloudflare",
    group: "Deploy",
    keywords: "deploy wrangler d1 kv durable object migration production custom domain cron",
    body: (
      <>
        <p>
          The Worker, D1, KV and Durable Object are all declared in{" "}
          <code>wrangler.jsonc</code>, which stays out of the repository: it holds the database and
          namespace ids of one account. The tracked template is <code>wrangler.jsonc.example</code>,
          and <code>pnpm cf:config</code> fills it in.
        </p>
        <Code
          label="first deployment"
          code={`pnpm exec wrangler login
pnpm exec wrangler d1 create glitchroute
pnpm exec wrangler kv namespace create glitchroute-cache

# write the ids into a local, gitignored config
pnpm cf:config --from-remote

pnpm exec wrangler d1 migrations apply glitchroute --remote
pnpm exec wrangler secret put ENCRYPTION_KEY
pnpm exec wrangler secret put SESSION_SECRET
pnpm exec wrangler secret put BOOTSTRAP_TOKEN

pnpm deploy   # build, preflight, deploy, verify`}
        />
        <h3>What gets deployed</h3>
        <table className="d-table">
          <thead><tr><th>Resource</th><th>Name</th><th>Notes</th></tr></thead>
          <tbody>
            <tr><td>Worker</td><td><code>glitchroute</code></td><td>Serves API and static assets</td></tr>
            <tr><td>D1</td><td><code>glitchroute</code></td><td>Migrations in <code>migrations/</code></td></tr>
            <tr><td>KV</td><td><code>CACHE</code></td><td>Response cache</td></tr>
            <tr><td>Durable Object</td><td><code>Coordinator</code></td><td>Created by the <code>v1</code> migration</td></tr>
            <tr><td>Cron</td><td><code>*/5 * * * *</code></td><td>Credential probes, cooldown sweep</td></tr>
            <tr><td>Cron</td><td><code>17 3 * * *</code></td><td>Telemetry pruning</td></tr>
          </tbody>
        </table>
        <h3>Verify</h3>
        <Code
          label="smoke test"
          code={`curl -s ${BASE}/health
curl -s ${BASE}/api/stats
curl -s -o /dev/null -w "%{http_code}\\n" ${BASE}/
curl -s -o /dev/null -w "%{http_code}\\n" ${BASE}/v1/models   # 401 without a key`}
        />
        <Note title="Assets">
          <code>not_found_handling</code> is <code>single-page-application</code>, so deep links like
          <code> /docs</code> are served by the SPA. Hashed chunks under <code>/assets/</code> return a
          real 404 instead of HTML, which is what lets a stale tab reload itself.
        </Note>
      </>
    ),
  },
  {
    id: "secrets",
    title: "Secrets and configuration",
    group: "Deploy",
    keywords: "secrets env vars encryption key session secret bootstrap oauth public base url",
    body: (
      <>
        <table className="d-table">
          <thead><tr><th>Name</th><th>Required</th><th>Purpose</th></tr></thead>
          <tbody>
            <tr><td><code>ENCRYPTION_KEY</code></td><td>Yes</td><td>AES-256-GCM key for provider credentials</td></tr>
            <tr><td><code>SESSION_SECRET</code></td><td>Yes</td><td>Signs admin session cookies</td></tr>
            <tr><td><code>BOOTSTRAP_TOKEN</code></td><td>First run</td><td>One-time token that claims the instance</td></tr>
            <tr><td><code>GOOGLE_OAUTH_CLIENT_ID</code></td><td>Optional</td><td>Gemini OAuth account linking</td></tr>
            <tr><td><code>GOOGLE_OAUTH_CLIENT_SECRET</code></td><td>Optional</td><td>Same flow, client secret</td></tr>
            <tr><td><code>PUBLIC_BASE_URL</code></td><td>Optional</td><td>Absolute URL used in OAuth redirects and the agent card</td></tr>
            <tr><td><code>ENVIRONMENT</code></td><td>Set in config</td><td>Shown as the environment badge</td></tr>
          </tbody>
        </table>
        <Code
          label="set or rotate a secret"
          code={`pnpm exec wrangler secret put ENCRYPTION_KEY
pnpm exec wrangler secret list`}
        />
        <Warn title="Rotation is destructive">
          Changing <code>ENCRYPTION_KEY</code> makes every stored provider credential unreadable, and
          changing <code>SESSION_SECRET</code> signs everyone out. Re-enter credentials after rotating
          the encryption key.
        </Warn>
        <h3>Runtime settings</h3>
        <p>
          Operational knobs live in the <code>system_settings</code> table and are edited from
          Settings in the dashboard:
        </p>
        <table className="d-table">
          <thead><tr><th>Key</th><th>Default</th><th>Effect</th></tr></thead>
          <tbody>
            <tr><td><code>cache.enabled</code></td><td>off</td><td>Exact-match response cache</td></tr>
            <tr><td><code>cache.ttl_seconds</code></td><td>300</td><td>Cache lifetime</td></tr>
            <tr><td><code>guardrails.mode</code></td><td>off</td><td><code>off</code>, <code>redact</code> or <code>block</code></td></tr>
            <tr><td><code>budget.daily_usd</code></td><td>unset</td><td>Daily spend ceiling</td></tr>
            <tr><td><code>budget.alert_webhook</code></td><td>unset</td><td>POST target at 80% of the ceiling</td></tr>
            <tr><td><code>budget.hard_stop</code></td><td>off</td><td>Refuse paid routing once the ceiling is hit</td></tr>
            <tr><td><code>health.probes_enabled</code></td><td>on</td><td>Five-minute credential probes</td></tr>
            <tr><td><code>routing.semantic</code></td><td>on</td><td>Intent classification for <code>auto</code></td></tr>
            <tr><td><code>routing.max_attempts</code></td><td>0</td><td>Cap on upstream calls per request, 0-32. 0 walks every eligible candidate once</td></tr>
            <tr><td><code>routing.failover_deadline_ms</code></td><td>20000</td><td>No new attempt starts after this</td></tr>
            <tr><td><code>routing.retry_backoff_ms</code></td><td>500</td><td>Pause between attempts, 0-5000</td></tr>
            <tr><td><code>retention.usage_days</code></td><td>30</td><td>Usage row retention</td></tr>
            <tr><td><code>retention.log_days</code></td><td>14</td><td>Request log retention</td></tr>
            <tr><td><code>retention.audit_days</code></td><td>10</td><td>Sign-in and admin audit retention, 1-30 days</td></tr>
          </tbody>
        </table>
      </>
    ),
  },
  {
    id: "data",
    title: "Data model and retention",
    group: "Deploy",
    keywords: "d1 schema tables migrations backup export r2 retention prune",
    body: (
      <>
        <p>All durable state is in D1. The tables that matter day to day:</p>
        <table className="d-table">
          <thead><tr><th>Table</th><th>Rows</th></tr></thead>
          <tbody>
            <tr><td><code>providers</code></td><td>Upstream definitions and base URLs</td></tr>
            <tr><td><code>provider_accounts</code></td><td>Credentials, quotas, cooldowns, health</td></tr>
            <tr><td><code>model_health</code></td><td>Models an account cannot serve, with an expiry</td></tr>
            <tr><td><code>models</code></td><td>Catalogue with capabilities and per-million pricing</td></tr>
            <tr><td><code>combos</code></td><td>Named groups of models published as one id</td></tr>
            <tr><td><code>api_keys</code></td><td>Hashed <code>sk_gr_</code> keys, quotas, restrictions</td></tr>
            <tr><td><code>request_logs</code></td><td>One row per call with the routing decision</td></tr>
            <tr><td><code>usage_daily</code></td><td>Aggregated tokens and cost per day</td></tr>
            <tr><td><code>admin_sessions</code></td><td>Session hashes and CSRF tokens</td></tr>
            <tr><td><code>audit_logs</code></td><td>Who changed what, from where</td></tr>
            <tr><td><code>system_settings</code></td><td>Key/value runtime configuration</td></tr>
          </tbody>
        </table>
        <h3>Retention</h3>
        <p>
          The <code>17 3 * * *</code> cron prunes logs and usage older than
          <code> retention.log_days</code> and <code>retention.usage_days</code>, plus audit events
          older than <code>retention.audit_days</code>. Audit retention defaults to 10 days and
          accepts 1-30. You can run the same job on demand from Settings → Maintenance.
        </p>
        <h3>Audit trail</h3>
        <p>
          Every administrator sign-in is recorded in <code>audit_logs</code> with the client IP:
          <code> admin.login</code>, <code>admin.login_failed</code> (with the attempted email),
          <code> admin.login_throttled</code>, <code>admin.logout</code>,
          <code> admin.password_changed</code>, <code>admin.sessions_revoked</code>,
          <code> admin.created</code> and <code>bootstrap.failed</code>. Read it from Logs → Audit
          trail or <code>GET /admin/api/audit</code>.
        </p>
        <h3>Backups</h3>
        <p>
          <code>GET /admin/api/backup/export</code> streams a JSON snapshot of the configuration
          tables. R2-backed snapshots are wired but disabled on accounts without R2: the endpoint
          reports <code>available: false</code> and never fails the UI.
        </p>
        <Warn title="R2 error 10042">
          Enabling the <code>BACKUPS</code> binding before R2 is activated on the account fails the
          deploy with Cloudflare error 10042. Accept the R2 terms in the dashboard first, then
          uncomment the binding.
        </Warn>
      </>
    ),
  },
  {
    id: "admin",
    title: "Administrator access",
    group: "Operate",
    keywords: "admin bootstrap login session csrf password single administrator lockout",
    body: (
      <>
        <h3>Bootstrap</h3>
        <p>
          On a fresh database <code>GET /admin/api/auth/status</code> returns
          <code> initialized: false</code>. The UI shows the claim form: bootstrap token, email,
          password. The token is compared against <code>BOOTSTRAP_TOKEN</code>, consumed once, and the
          instance is then closed to new signups.
        </p>
        <h3>Sessions</h3>
        <ul>
          <li>HTTP-only, Secure, SameSite=Strict cookie holding an opaque session id.</li>
          <li>Only a hash of the session id is stored in <code>admin_sessions</code>.</li>
          <li>Mutations require the <code>x-glitchroute-csrf</code> header matching the session's CSRF token (double submit).</li>
          <li>Login attempts are rate limited in the Durable Object.</li>
        </ul>
        <h3>Password</h3>
        <p>
          Passwords are hashed with PBKDF2-SHA256. Change the password from Settings; the change
          revokes other sessions.
        </p>
        <Code
          label="session endpoints"
          code={`GET  /admin/api/auth/status
POST /admin/api/auth/bootstrap   { token, email, password }
POST /admin/api/auth/login       { email, password }
POST /admin/api/auth/logout
POST /admin/api/auth/password    { current, next }`}
        />
        <Note title="One administrator, by design">
          There is no invite flow and no role system. If you need a second operator, share the
          instance or deploy a second one — the schema enforces a single admin row.
        </Note>
      </>
    ),
  },
  {
    id: "keys",
    title: "Client API keys",
    group: "Operate",
    keywords: "api key sk_gr hash quota rpm rpd rotation revoke restrictions",
    body: (
      <>
        <p>
          Clients authenticate with <code>Authorization: Bearer sk_gr_…</code> or
          <code> x-api-key</code>. The plaintext key exists once, at creation. What is stored is a
          hash plus a prefix for lookup, compared in constant time.
        </p>
        <h3>Per-key controls</h3>
        <table className="d-table">
          <thead><tr><th>Control</th><th>Behaviour</th></tr></thead>
          <tbody>
            <tr><td>RPM / RPD</td><td>Requests per minute and per day, atomic in the Durable Object</td></tr>
            <tr><td>Tokens per day</td><td>Sum of prompt and completion tokens</td></tr>
            <tr><td>Concurrency</td><td>Simultaneous in-flight requests</td></tr>
            <tr><td>Model allow-list</td><td>Empty means every enabled model, the default policy</td></tr>
            <tr><td>Expiry</td><td>Optional timestamp; expired keys fail closed</td></tr>
            <tr><td>Rotation</td><td>Issues a new secret for the same key id, invalidating the old one</td></tr>
            <tr><td>Revocation</td><td>Immediate; the next request returns 401</td></tr>
          </tbody>
        </table>
        <Code
          label="calling with a key"
          code={`export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl ${BASE}/v1/models -H "Authorization: Bearer $GLITCH_KEY"`}
        />
        <Note title="Quota errors">
          Exceeding a limit returns <code>429 rate_limit_exceeded</code> with a
          <code> retry-after</code> header. An unknown or malformed key returns <code>401</code>;
          a key that exists but may not be used — revoked, expired, or outside its model
          allow-list — returns <code>403</code>. Both carry the OpenAI error envelope.
        </Note>
      </>
    ),
  },
  {
    id: "providers",
    title: "Providers and accounts",
    group: "Operate",
    keywords: "provider catalog catalogue account credential oauth gemini workers ai keyless cooldown test model access free",
    body: (
      <>
        <p>
          A provider is a protocol plus a base URL. An account is a credential attached to it. One
          provider can hold many accounts and the router treats them as separate candidates, which is
          how multiple keys of the same vendor share load and quota.
        </p>
        <h3>The catalogue</h3>
        <p>
          Providers opens as a catalogue: one card per registry entry, with its mark, category, auth
          kind, connection state and — once connected — account, model and free-model counts. Search,
          category chips and a connected-only switch narrow the grid. Selecting a card opens the
          provider with its accounts and models on one surface.
        </p>
        <h3>Adding one</h3>
        <ol>
          <li>Pick the card and press Connect. Seed models are registered and classified in the same step.</li>
          <li>Add account → paste the key. Credentials are encrypted before insert.</li>
          <li>Discover models, then enable the ones you want in the catalogue.</li>
          <li>Test connection sends a minimal request and records the result.</li>
        </ol>
        <h3>Model access per account</h3>
        <p>
          Each account decides which models it may serve. <code>all</code> takes everything the
          provider offers; <code>free</code> takes only confirmed free models; <code>selected</code>
          takes the ids you tick; <code>filter</code> takes include globs such as
          <code> llama-*</code>. An exclude list applies in every mode. The policy is evaluated while
          candidates are built, so a forbidden model never reaches a strategy.
        </p>
        <h3>OAuth</h3>
        <p>
          Gemini can be linked with OAuth instead of a static key. Set
          <code> GOOGLE_OAUTH_CLIENT_ID</code> and <code>GOOGLE_OAUTH_CLIENT_SECRET</code>, then start
          the flow from the provider page. State and PKCE are validated on callback, and tokens are
          refreshed automatically.
        </p>
        <h3>Keyless providers</h3>
        <p>
          The <code>workers-ai</code> provider uses the <code>AI</code> binding with
          <code> authKind: "none"</code>. There is no credential to leak and no egress bill: inference
          runs on your account's Workers AI quota.
        </p>
        <h3>Health and cooldowns</h3>
        <table className="d-table">
          <thead><tr><th>Upstream</th><th>Effect</th></tr></thead>
          <tbody>
            <tr><td>429</td><td>10 s cooldown, or <code>retry-after</code> capped at 60 s</td></tr>
            <tr><td>402 quota cap</td><td>300 s cooldown, surfaced as <code>quota_exceeded</code></td></tr>
            <tr><td>5xx / timeout</td><td>15 s cooldown, backoff level incremented</td></tr>
            <tr><td>401 / 403</td><td>Account marked failing; probe keeps checking</td></tr>
          </tbody>
        </table>
        <p>
          Cooldowns are stored in the Durable Object so two concurrent requests cannot both spend the
          same recovered account. The five-minute cron sweeps expired cooldowns and probes credentials.
        </p>
      </>
    ),
  },
  {
    id: "models",
    title: "Models, aliases and combos",
    group: "Operate",
    keywords: "models catalog capability pricing context discovery aliases combos free tier classification reclassify",
    body: (
      <>
        <p>
          Every model row carries capabilities (chat, streaming, tools, structured output, vision,
          audio, embeddings, image generation), a context window, and per-million input/output pricing.
          Pricing is what the budget and cost strategies read, so keep it honest.
        </p>
        <h3>Free means confirmed</h3>
        <table className="d-table">
          <thead><tr><th>Confidence</th><th>Evidence</th><th>Joins the free pool</th></tr></thead>
          <tbody>
            <tr><td><code>verified</code></td><td>Published zero price for input and output</td><td>yes</td></tr>
            <tr><td><code>provider</code></td><td>The provider itself is keyless and free</td><td>yes</td></tr>
            <tr><td><code>manual</code></td><td>An administrator decided</td><td>yes</td></tr>
            <tr><td><code>inferred</code></td><td>The model id mentions free, nothing else confirms it</td><td>no</td></tr>
            <tr><td><code>unknown</code></td><td>No pricing or eligibility metadata</td><td>no</td></tr>
          </tbody>
        </table>
        <p>
          A model called <code>something:free</code> with no published price shows as
          <strong>possibly free</strong> and stays out of free routing, because guessing there would
          quietly move traffic onto a paid endpoint. Reclassify re-runs the classifier and skips manual
          overrides; the tick button on a row sets one.
        </p>
        <h3>Request kind</h3>
        <p>
          Chat, embedding and image requests are resolved against different capability sets. A chat
          request cannot land on an embedding-only model, and naming one explicitly returns
          <code> "&lt;model&gt;" does not support chat</code> instead of silently substituting another.
        </p>
        <h3>Aliases</h3>
        <table className="d-table">
          <thead><tr><th>Alias</th><th>Strategy</th><th>Use</th></tr></thead>
          <tbody>
            <tr><td><code>auto</code></td><td>auto</td><td>Balanced rules plus composite score</td></tr>
            <tr><td><code>auto/fast</code></td><td>p2c</td><td>Lowest observed latency</td></tr>
            <tr><td><code>auto/cheap</code></td><td>cost-optimized</td><td>Lowest blended token cost</td></tr>
            <tr><td><code>auto/coding</code></td><td>auto</td><td>Prefers tool and structured-output models</td></tr>
            <tr><td><code>auto/smart</code></td><td>auto</td><td>Highest capability score</td></tr>
            <tr><td><code>auto/lkgp</code></td><td>lkgp</td><td>Last known good provider</td></tr>
            <tr><td><code>auto/subscription</code></td><td>quota-weighted</td><td>OAuth accounts with headroom</td></tr>
            <tr><td><code>auto/thrifty</code></td><td>headroom</td><td>Largest remaining quota</td></tr>
            <tr><td><code>auto/offline</code></td><td>least-used</td><td>Least recently used</td></tr>
            <tr><td><code>auto/chaos</code></td><td>strict-random</td><td>Deck shuffle across the pool</td></tr>
          </tbody>
        </table>
        <h3>Combos</h3>
        <p>
          A combo publishes one model id backed by an ordered or weighted list of members, with its
          own strategy. Callers cannot tell which member answered. Self-references and empty combos are
          rejected at save time, and a combo can be tested before it goes live.
        </p>
      </>
    ),
  },
  {
    id: "routing",
    title: "Routing strategies",
    group: "Operate",
    keywords: "routing strategy profile profiles free coding fast cheap balanced quality priority weighted round robin p2c cost quota headroom lkgp fusion retry backoff",
    body: (
      <>
        <h3>Profiles</h3>
        <p>
          A profile is a name you can send as <code>model</code>. Each pairs a candidate filter with a
          strategy: <code>free</code> admits only confirmed free models, <code>coding</code> only
          models advertising tools and structured output, <code>fast</code> uses power-of-two-choices
          on latency, <code>cheap</code> uses cost-optimized, and <code>auto</code>,
          <code> balanced</code> and <code>quality</code> route over everything. They appear in
          <code> GET /v1/models</code>. An empty <code>free</code> pool is reported as empty, never
          widened to paid.
        </p>
        <p>
          The strategy decides the order of the candidate list. Everything before it is filtering:
          disabled models, cooling accounts, exhausted quota, missing capability, context too small.
        </p>
        <table className="d-table">
          <thead><tr><th>Strategy</th><th>Picks</th></tr></thead>
          <tbody>
            <tr><td><code>auto</code></td><td>Rules + composite score, with intent classification</td></tr>
            <tr><td><code>priority</code></td><td>Lowest priority number first</td></tr>
            <tr><td><code>weighted</code></td><td>Weighted random across the pool</td></tr>
            <tr><td><code>round-robin</code></td><td>Rotation with durable counters</td></tr>
            <tr><td><code>least-used</code></td><td>Oldest <code>last_used_at</code></td></tr>
            <tr><td><code>p2c</code></td><td>Power of two choices on latency and health</td></tr>
            <tr><td><code>cost-optimized</code></td><td>Cheapest blended cost</td></tr>
            <tr><td><code>quota-weighted</code></td><td>Weighted by remaining quota fraction</td></tr>
            <tr><td><code>headroom</code></td><td>Largest absolute remaining quota</td></tr>
            <tr><td><code>reset-aware</code></td><td>Soonest quota reset first</td></tr>
            <tr><td><code>expiry-first</code></td><td>Spends quota closest to expiring</td></tr>
            <tr><td><code>context-optimized</code></td><td>Smallest window that fits</td></tr>
            <tr><td><code>context-relay</code></td><td>Largest window available</td></tr>
            <tr><td><code>cache-optimized</code></td><td>Highest observed cache hit rate</td></tr>
            <tr><td><code>lkgp</code></td><td>Most recent success</td></tr>
            <tr><td><code>fusion</code></td><td>Votes across health, cost, latency, quota</td></tr>
            <tr><td><code>jev</code></td><td>Local prompt classifier, then scoring</td></tr>
            <tr><td><code>pipeline</code></td><td>Priority tiers evaluated in order</td></tr>
            <tr><td><code>fill-first</code></td><td>Drains the first account before moving on</td></tr>
            <tr><td><code>strict-random</code></td><td>Deck shuffle keyed by counter</td></tr>
            <tr><td><code>random</code></td><td>Uniform random</td></tr>
          </tbody>
        </table>
        <p>
          Aliases: <code>usage</code> → <code>least-used</code>, <code>context</code> →
          <code>context-optimized</code>, <code>weekly-reset</code> and
          <code>reset-window-order</code> → <code>reset-window</code>. Unknown values fall back to
          <code> priority</code>.
        </p>
        <h3>Semantic intent</h3>
        <p>
          With <code>routing.semantic</code> on, <code>auto</code> embeds the prompt with Workers AI
          <code> bge-small</code> and matches it against intent exemplars (code, reasoning,
          conversation, cheap, vision). The chosen intent is returned in
          <code> x-glitchroute-intent</code> and biases the score. If the AI binding is unavailable the
          router falls back to the rule-based aliases.
        </p>
        <h3>Failover</h3>
        <p>
          Failover happens per model on an account, not per provider. A profile resolves into every
          eligible model across every connected account, and the router walks that ranked pool one
          candidate at a time: the next model on the same provider is tried before the walk moves on,
          and no candidate is ever called twice. A request never spends more attempts than it has
          candidates, so a model with a single candidate fails once and returns that error instead of
          retrying itself. Ordering is deterministic for a given rotation counter, so a replay of the
          same request follows the same path.
        </p>
        <ul>
          <li>Every failure is classified: an account fault (401, 402, 408, 504, network, or a bare rate limit) removes that account's candidates, a model fault (licence gate, unknown id, 403 on one model, or a 429 that blames the model) removes only that model on that account, and a request fault (malformed body) stops the walk so the caller gets the real error.</li>
          <li>Cooldowns, spent quotas, dead accounts, blocked models, already-attempted candidates and the request's own failures leave the pool.</li>
          <li>A model-level fault (missing licence, unknown model id, permission) drops that model, not the account, and is remembered in <code>model_health</code> for six hours so the next request does not pay for the same failure.</li>
          <li>Nothing fails over after the first streamed byte: the client owns the response by then.</li>
          <li>A free-only route never falls back to a paid or unknown-price model.</li>
        </ul>
        <p>
          Three settings bound the walk: <code>routing.max_attempts</code>,
          <code> routing.failover_deadline_ms</code> and <code>routing.retry_backoff_ms</code>. They
          are edited on the Settings page and read on every request.
        </p>
        <h3>Retries and reliability</h3>
        <p>
          Backoff honours <code>retry-after</code> and never waits past the failover deadline. Each
          call updates <code>provider_health</code> with a rolling success ratio and an EWMA of
          successful latency; both feed the <code>auto</code> score, so an account that keeps failing
          loses to one that keeps working even when it is cheaper. Unknown prices score as expensive
          rather than free.
        </p>
        <Note title="Where to change it">
          Settings holds the default strategy. Per-model and per-provider overrides live in Routing
          policies, and combos may declare their own. The Routing page has a preview endpoint that
          shows the ranked list for a hypothetical request before you save anything.
        </Note>
      </>
    ),
  },
  {
    id: "guardrails",
    title: "Guardrails",
    group: "Operate",
    keywords: "guardrails pii redact block email phone card ssn jwt secrets",
    body: (
      <>
        <p>
          Guardrails inspect the prompt before it leaves the edge. Three modes:
          <code> off</code>, <code>redact</code> (replace matches with a placeholder) and
          <code> block</code> (refuse the request).
        </p>
        <table className="d-table">
          <thead><tr><th>Pattern</th><th>Example match</th></tr></thead>
          <tbody>
            <tr><td>Email</td><td><code>ada@example.com</code></td></tr>
            <tr><td>Phone</td><td><code>+1 415 555 0132</code></td></tr>
            <tr><td>Card number</td><td>Luhn-validated 13–19 digit sequences</td></tr>
            <tr><td>SSN</td><td><code>123-45-6789</code></td></tr>
            <tr><td>JWT</td><td><code>eyJ…</code> three-part tokens</td></tr>
            <tr><td>Cloud keys</td><td><code>AKIA…</code>, <code>sk-…</code>, <code>ghp_…</code></td></tr>
          </tbody>
        </table>
        <p>
          Match counts come back in <code>x-glitchroute-guardrails</code>, for example
          <code> email:1,card_number:1</code>. Blocked requests return <code>400</code> before any
          upstream call, so nothing is billed.
        </p>
        <Code
          label="enable redaction"
          code={`# Settings → Guardrails, or:
UPDATE system_settings SET value = 'redact' WHERE key = 'guardrails.mode';`}
        />
        <Warn title="Not a DLP product">
          These are shape-based detectors. They stop accidents and casual leaks; they do not replace a
          data-loss-prevention system for regulated data.
        </Warn>
      </>
    ),
  },
  {
    id: "budget",
    title: "Budgets and alerts",
    group: "Operate",
    keywords: "budget daily spend usd alert webhook hard stop cost",
    body: (
      <>
        <p>
          Spend is computed from the ledger using catalogue pricing. Set
          <code> budget.daily_usd</code> to a ceiling, optionally
          <code> budget.alert_webhook</code> for an alert at 80%, and
          <code> budget.hard_stop</code> to refuse paid routing once the ceiling is crossed. Free
          candidates (keyless Workers AI) keep working.
        </p>
        <Code
          label="webhook payload"
          code={`{
  "event": "budget.alert",
  "spend_usd": 8.02,
  "limit_usd": 10,
  "threshold": 0.8,
  "date": "2026-12-10"
}`}
        />
        <p>
          Alert delivery is best effort: a failing webhook is recorded in the audit log and never
          blocks a request.
        </p>
      </>
    ),
  },
  {
    id: "cache",
    title: "Cache and compression",
    group: "Operate",
    keywords: "cache kv ttl purge exact match compression compaction tokens",
    body: (
      <>
        <p>
          The cache is exact-match only: the same canonical request body, model and key id produce the
          same cache entry. Streaming requests and tool calls bypass it. Near-miss semantic caching is
          deliberately not implemented — a wrong answer is worse than a miss.
        </p>
        <table className="d-table">
          <thead><tr><th>Setting</th><th>Meaning</th></tr></thead>
          <tbody>
            <tr><td><code>cache.enabled</code></td><td>Turn the lookup on</td></tr>
            <tr><td><code>cache.ttl_seconds</code></td><td>Entry lifetime in KV</td></tr>
          </tbody>
        </table>
        <p>
          Hits carry <code>x-glitchroute-cache: hit</code> and the original timestamp. Purge from
          Settings, or <code>POST /admin/api/cache</code> with <code>{"{ \"purge\": true }"}</code>.
        </p>
        <h3>Compression</h3>
        <p>
          Requests are compacted before dispatch: whitespace and zero-width characters normalised,
          duplicate tool schemas removed. The saved token estimate is returned in
          <code> x-glitchroute-compressed-tokens</code>.
        </p>
      </>
    ),
  },
  {
    id: "protocols",
    title: "Protocol examples",
    group: "Reference",
    keywords: "openai anthropic gemini curl sdk streaming sse embeddings mcp a2a",
    body: (
      <>
        <Note title="Placeholders">
          Every example uses <code>YOUR_GLITCHROUTE_DOMAIN</code> for the Worker host and
          <code> YOUR_GLITCHROUTE_API_KEY</code> for a client key. Replace both with your own values
          before running anything; <code>GLITCH_KEY</code> is only the shell variable that carries the
          key so it stays out of your shell history.
        </Note>
        <h3>OpenAI chat completions</h3>
        <Code
          label="curl"
          code={`export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl ${BASE}/v1/chat/completions \\
  -H "Authorization: Bearer $GLITCH_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "messages": [{"role":"user","content":"hello"}],
    "stream": true
  }'`}
        />
        <h3>Anthropic messages</h3>
        <Code
          label="curl"
          code={`export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl ${BASE}/v1/messages \\
  -H "x-api-key: $GLITCH_KEY" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "max_tokens": 512,
    "messages": [{"role":"user","content":"hello"}]
  }'`}
        />
        <h3>Gemini generateContent</h3>
        <Code
          label="curl"
          code={`export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl "${BASE}/v1beta/models/auto:generateContent" \\
  -H "x-goog-api-key: $GLITCH_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"contents":[{"parts":[{"text":"hello"}]}]}'`}
        />
        <h3>Embeddings</h3>
        <Code
          label="curl"
          code={`export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl ${BASE}/v1/embeddings \\
  -H "Authorization: Bearer $GLITCH_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"auto","input":["routing","fallback"]}'`}
        />
        <h3>MCP</h3>
        <p>
          <code>POST /mcp</code> speaks JSON-RPC and exposes four tools:
          <code> list_models</code>, <code>provider_health</code>, <code>route_preview</code> and
          <code> chat</code>. Point an MCP client at the URL with the key as a bearer token.
        </p>
        <h3>A2A</h3>
        <p>
          <code>GET /.well-known/agent-card.json</code> describes the agent;
          <code> POST /a2a</code> accepts JSON-RPC <code>message/send</code>. Both are public for the
          card and key-protected for the endpoint.
        </p>
      </>
    ),
  },
  {
    id: "api",
    title: "API reference",
    group: "Reference",
    keywords: "api reference endpoints admin headers errors request id",
    body: (
      <>
        <h3>Gateway</h3>
        <table className="d-table">
          <thead><tr><th>Endpoint</th><th>Method</th><th>Auth</th></tr></thead>
          <tbody>
            <tr><td><code>/v1/chat/completions</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/v1/embeddings</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/v1/responses</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/v1/models</code></td><td>GET</td><td>key</td></tr>
            <tr><td><code>/v1/messages</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/v1/messages/count_tokens</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/v1beta/models</code></td><td>GET</td><td>key</td></tr>
            <tr><td><code>/v1beta/models/:model:generateContent</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/v1beta/models/:model:streamGenerateContent</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/mcp</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/a2a</code></td><td>POST</td><td>key</td></tr>
            <tr><td><code>/health</code>, <code>/api/health</code></td><td>GET</td><td>public</td></tr>
            <tr><td><code>/api/stats</code></td><td>GET</td><td>public</td></tr>
            <tr><td><code>/.well-known/agent-card.json</code></td><td>GET</td><td>public</td></tr>
          </tbody>
        </table>

        <h3>Admin</h3>
        <p>
          Every admin route requires the session cookie; mutations also require
          <code> x-glitchroute-csrf</code>.
        </p>
        <Code
          label="admin surface"
          code={`/admin/api/auth/{status,bootstrap,login,logout,me,password}
/admin/api/overview
/admin/api/api-keys[/:id[/rotate|/revoke]]
/admin/api/providers[/catalog|/:id[/accounts|/discover|/oauth/start]]
/admin/api/accounts/:id[/credential|/test]
/admin/api/oauth/callback
/admin/api/models[/:id]
/admin/api/aliases[/:alias]
/admin/api/combos[/:id[/test]]
/admin/api/routing[/preview|/:id]
/admin/api/settings
/admin/api/analytics
/admin/api/logs
/admin/api/audit
/admin/api/health
/admin/api/cache
/admin/api/backups
/admin/api/backup/export
/admin/api/maintenance/prune`}
        />

        <h3>Response headers</h3>
        <table className="d-table">
          <thead><tr><th>Header</th><th>Meaning</th></tr></thead>
          <tbody>
            <tr><td><code>x-request-id</code></td><td>Correlation id, present on every response</td></tr>
            <tr><td><code>x-glitchroute-model</code></td><td>Model that actually served the request</td></tr>
            <tr><td><code>x-glitchroute-provider</code></td><td>Provider and account</td></tr>
            <tr><td><code>x-glitchroute-strategy</code></td><td>Strategy used for the decision</td></tr>
            <tr><td><code>x-glitchroute-intent</code></td><td>Semantic intent for <code>auto</code></td></tr>
            <tr><td><code>x-glitchroute-cache</code></td><td><code>hit</code> or <code>miss</code></td></tr>
            <tr><td><code>x-glitchroute-compressed-tokens</code></td><td>Tokens saved by compaction</td></tr>
            <tr><td><code>x-glitchroute-guardrails</code></td><td>Guardrail match counts</td></tr>
          </tbody>
        </table>

        <h3>Errors</h3>
        <p>
          <code>/v1*</code> returns the OpenAI error envelope, <code>/v1/messages</code> the Anthropic
          envelope. Both carry <code>request_id</code>, a stable <code>type</code> and a
          <code> retryable</code> flag.
        </p>
        <Code
          label="shape"
          code={`{
  "error": {
    "message": "No healthy candidate can serve \\"auto\\".",
    "type": "no_candidate",
    "code": 502,
    "request_id": "req_9de115eebdaa"
  }
}`}
        />
      </>
    ),
  },
  {
    id: "errors",
    title: "Troubleshooting",
    group: "Reference",
    keywords: "errors troubleshooting 502 401 402 429 mime r2 10042 wrangler d1 csp fonts",
    body: (
      <>
        <p>Every entry below is a failure this deployment has actually produced.</p>
        <table className="d-table d-table--wide">
          <thead><tr><th>Symptom</th><th>Cause</th><th>Fix</th></tr></thead>
          <tbody>
            <tr>
              <td>502 <code>no_candidate</code> on chat</td>
              <td>Pool exhausted, or a chat request resolved to an embedding-only model</td>
              <td>Kind filtering now blocks the second case; check Routing → Preview for the first</td>
            </tr>
            <tr>
              <td>401 on <code>/v1/models</code></td>
              <td>No key, or a key the gateway has never seen</td>
              <td>Send <code>Authorization: Bearer sk_gr_…</code></td>
            </tr>
            <tr>
              <td>403 on any endpoint</td>
              <td>The key exists but is revoked, expired, or not allowed that model</td>
              <td>Rotate the key, or add the model to its allow-list</td>
            </tr>
            <tr>
              <td>429 <code>quota_exceeded</code></td>
              <td>Upstream 402: the provider account is out of credit</td>
              <td>Top up the account; the gateway cools it for 5 minutes and routes elsewhere</td>
            </tr>
            <tr>
              <td>429 <code>rate_limit_exceeded</code></td>
              <td>Key RPM/RPD or upstream 429</td>
              <td>Raise the key quota, or let the cooldown expire</td>
            </tr>
            <tr>
              <td>Blank page after a deploy</td>
              <td>A stale tab requested a hashed chunk that no longer exists</td>
              <td>Reload; the app retries once and shows a Reload card if the retry fails</td>
            </tr>
            <tr>
              <td><code>Expected a JavaScript module … MIME type text/html</code></td>
              <td>The SPA fallback answered a missing <code>/assets/*</code> chunk with HTML</td>
              <td>Fixed: <code>/assets/*</code> returns a real 404 so the client can recover</td>
            </tr>
            <tr>
              <td><code>Cloudflare error 10042</code> on deploy</td>
              <td>R2 binding declared before R2 is enabled on the account</td>
              <td>Leave <code>BACKUPS</code> commented out until R2 is active</td>
            </tr>
            <tr>
              <td><code>no such column: prefix</code></td>
              <td>Hand-written SQL against <code>api_keys</code></td>
              <td>The column is <code>key_prefix</code></td>
            </tr>
            <tr>
              <td>Fonts blocked by CSP</td>
              <td><code>default-src 'self'</code> blocks external font hosts</td>
              <td>Fonts are self-hosted under <code>/fonts</code></td>
            </tr>
            <tr>
              <td>Wrangler: not authenticated</td>
              <td>Expired OAuth token</td>
              <td><code>pnpm exec wrangler login</code>, or set <code>CLOUDFLARE_API_TOKEN</code></td>
            </tr>
            <tr>
              <td>Free provider returns 429 at random</td>
              <td>Free tiers are IP-metered, not account-metered</td>
              <td>Expected; add a paid account or rely on Workers AI</td>
            </tr>
            <tr>
              <td>Admin login loops</td>
              <td>Cookies blocked, or the instance is on <code>http</code></td>
              <td>Sessions require Secure cookies: use https or localhost</td>
            </tr>
          </tbody>
        </table>
        <Note title="Still stuck">
          Check <code>/admin/api/health</code> for provider state, then the Logs page for the exact
          upstream status. Every log row carries the <code>x-request-id</code> returned to the caller.
        </Note>
      </>
    ),
  },
  {
    id: "limits",
    title: "Limits and free tier",
    group: "Reference",
    keywords: "limits free tier workers ai kv d1 durable objects subrequests quota",
    body: (
      <>
        <p>
          The architecture fits inside the Cloudflare free allowances for a single-operator install,
          with these caveats:
        </p>
        <ul>
          <li><strong>D1:</strong> 5 GB storage and millions of row reads per day on the free plan. Logs are pruned to keep this flat.</li>
          <li><strong>KV:</strong> 100k reads/day. The response cache is the only consumer.</li>
          <li><strong>Durable Objects:</strong> SQLite-backed class; counters are tiny but every request touches one.</li>
          <li><strong>Workers AI:</strong> neurons per day are finite. Keyless chat and embeddings consume them first.</li>
          <li><strong>Subrequests:</strong> one upstream call per attempt; retries multiply this, so a four-attempt request is five subrequests.</li>
          <li><strong>CPU:</strong> streaming is passthrough; the worker does not buffer the whole body.</li>
        </ul>
        <p>
          Streaming responses write one usage summary at the end of the stream instead of one row per
          chunk, which keeps D1 writes proportional to requests rather than tokens.
        </p>
      </>
    ),
  },
  {
    id: "faq",
    title: "FAQ",
    group: "Reference",
    keywords: "faq questions support license contribution",
    body: (
      <>
        <h3>Can I run this for a team?</h3>
        <p>
          Yes, as one shared instance with one administrator. Clients get their own keys with quotas;
          there is no multi-tenant admin layer.
        </p>
        <h3>Does it store prompts?</h3>
        <p>
          The ledger stores metadata: model, provider, tokens, cost, latency and status. Prompt bodies
          are not persisted. Guardrails can redact sensitive shapes before dispatch.
        </p>
        <h3>What about streaming through Anthropic and Gemini?</h3>
        <p>
          SSE frames are translated to the caller's protocol, so an Anthropic client streaming through
          the gateway receives Anthropic events even when a Gemini model answered.
        </p>
        <h3>How do I add a provider that is not in the catalogue?</h3>
        <p>
          Add a custom provider with an OpenAI-compatible base URL and a bearer credential. Model
          discovery runs against <code>/models</code>; anything non-standard can be added manually.
        </p>
        <h3>Where is the source?</h3>
        <p>
          <a href="https://github.com/itzbyteglitch/GlitchRoute" target="_blank" rel="noreferrer noopener">github.com/itzbyteglitch/GlitchRoute</a>,
          MIT licensed.
        </p>
      </>
    ),
  },
];

const GROUPS = ["Start here", "Deploy", "Operate", "Reference"];
const FIRST_ID = SECTIONS[0]?.id ?? "overview";

const MARK = <BrandMark className="docs-mark" size={26} />;

export default function Docs() {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(FIRST_ID);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "/" && document.activeElement?.tagName !== "INPUT") {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === "Escape") searchRef.current?.blur();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const onScroll = () => {
      let current = FIRST_ID;
      for (const section of SECTIONS) {
        const node = document.getElementById(section.id);
        if (node && node.getBoundingClientRect().top <= 140) current = section.id;
      }
      setActive(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle
        ? SECTIONS.filter((section) =>
            `${section.title} ${section.group} ${section.keywords}`.toLowerCase().includes(needle),
          )
        : SECTIONS,
    [needle],
  );

  const index = SECTIONS.findIndex((section) => section.id === active);
  const previous = index > 0 ? SECTIONS[index - 1] : null;
  const next = index >= 0 && index < SECTIONS.length - 1 ? SECTIONS[index + 1] : null;

  const toc = (
    <>
      {GROUPS.map((group) => {
        const items = visible.filter((section) => section.group === group);
        if (!items.length) return null;
        return (
          <div className="docs-toc-group" key={group}>
            <h2>{group}</h2>
            {items.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                className={active === section.id && !needle ? "active" : undefined}
              >
                {section.title}
              </a>
            ))}
          </div>
        );
      })}
      {!visible.length && <p className="docs-toc-empty">No section matches “{query}”.</p>}
    </>
  );

  return (
    <div className="docs">
      <a className="docs-skip" href="#docs-main">Skip to content</a>
      <header className="docs-bar">
        <a className="docs-brand" href="/">
          {MARK}
          <span className="docs-wordmark">GlitchRoute</span>
        </a>
        <span className="docs-bar-tag">Documentation</span>
        <span className="docs-bar-spacer" />
        <label className="docs-search">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <circle cx="5" cy="5" r="3.4" />
            <path d="M7.6 7.6 10.5 10.5" strokeLinecap="round" />
          </svg>
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Search docs"
            aria-label="Search documentation"
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd>/</kbd>
        </label>
        <a className="docs-link" href="/">Home</a>
        <a className="docs-link" href="https://github.com/itzbyteglitch/GlitchRoute" target="_blank" rel="noreferrer noopener">
          GitHub
        </a>
      </header>

      <div className="docs-shell">
        <nav className="docs-toc" aria-label="Documentation sections">{toc}</nav>

        <main className="docs-main" id="docs-main">
          <div className="docs-intro">
            <p className="docs-eyebrow">GlitchRoute · v1.0 · Cloudflare edge</p>
            <h1>Documentation</h1>
            <p>
              Everything needed to run, deploy and debug this gateway: architecture, local setup,
              Cloudflare provisioning, keys, providers, routing, guardrails and the errors that show
              up in practice.
            </p>
            <p>No signup, no cookie wall. Press <kbd>/</kbd> to search.</p>
          </div>

          <details className="docs-mobile-toc">
            <summary>On this page</summary>
            {toc}
          </details>

          {visible.map((section, position) => (
            <section className="docs-section" id={section.id} key={section.id}>
              <h2>
                <span className="n">{String(SECTIONS.indexOf(section) + 1).padStart(2, "0")}</span>
                {section.title}
              </h2>
              {section.body}
              {position === visible.length - 1 && (
                <div className="docs-pager">
                  {previous ? (
                    <a href={`#${previous.id}`} className="prev">
                      <span>Previous</span>
                      {previous.title}
                    </a>
                  ) : (
                    <span />
                  )}
                  {next ? (
                    <a href={`#${next.id}`} className="next">
                      <span>Next</span>
                      {next.title}
                    </a>
                  ) : (
                    <span />
                  )}
                </div>
              )}
            </section>
          ))}
        </main>
      </div>

      <footer className="docs-foot">
        <span>
          GlitchRoute © 2026 ·{" "}
          <a href="https://github.com/itzbyteglitch/GlitchRoute/blob/main/LICENSE" target="_blank" rel="noreferrer noopener">
            MIT
          </a>
        </span>
        <span>
          <a href="/">Home</a> · <a href="/playground">Playground</a> · <a href="/health">Health</a>
        </span>
        <p className="docs-legal">{INDEPENDENT_PROJECT_DISCLAIMER}</p>
      </footer>
    </div>
  );
}
