import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { BrandMark } from "../BrandMark";
import { INDEPENDENT_PROJECT_DISCLAIMER } from "../ui";
import "../landing.css";

const STRATEGIES = [
  ["auto", "rules + score"],
  ["priority", "ordered tiers"],
  ["weighted", "share of traffic"],
  ["round-robin", "rotation"],
  ["least-used", "oldest first"],
  ["p2c", "power of two"],
  ["cost-optimized", "cheapest blend"],
  ["quota-weighted", "headroom share"],
  ["headroom", "most remaining"],
  ["reset-aware", "soonest reset"],
  ["reset-window", "window order"],
  ["expiry-first", "use it or lose it"],
  ["context-optimized", "smallest fit"],
  ["context-relay", "largest window"],
  ["cache-optimized", "best hit rate"],
  ["lkgp", "last known good"],
  ["fusion", "winner voting"],
  ["jev", "local classifier"],
  ["pipeline", "tiered stages"],
  ["fill-first", "drain in order"],
  ["strict-random", "deck shuffle"],
  ["random", "uniform"],
] as const;

const PROTOCOLS = [
  ["POST /v1/chat/completions", "OpenAI", "JSON + SSE", "tools, JSON mode, streaming"],
  ["POST /v1/messages", "Anthropic", "JSON + SSE", "count_tokens included"],
  ["POST /v1beta/models/{m}:generateContent", "Gemini", "JSON + SSE", "stream variant supported"],
  ["POST /v1/embeddings", "OpenAI", "JSON", "vectors, batched input"],
  ["POST /v1/responses", "OpenAI", "JSON", "non-streaming"],
  ["GET /v1/models", "OpenAI", "JSON", "catalogue with pricing"],
  ["POST /mcp", "MCP", "JSON-RPC", "models, health, preview, chat"],
  ["POST /a2a", "A2A", "JSON-RPC", "agent card at /.well-known"],
];

const FAQ = [
  {
    q: "Do I need an account to read the docs?",
    a: "No. The documentation is public and unauthenticated. Only the control plane behind /admin/api needs the single administrator session.",
  },
  {
    q: "What happens when a provider returns 429 or runs out of credit?",
    a: "The account enters a cooldown, the request is retried down the ranked candidate list with jittered backoff, and the ledger records why the first choice was skipped. A 402 quota cap cools the account for five minutes.",
  },
  {
    q: "Can I keep using the OpenAI SDK?",
    a: "Yes. Point base_url at the gateway and use an sk_gr_ key. The Anthropic and Gemini SDKs work the same way, against their own paths.",
  },
  {
    q: "Where are provider credentials stored?",
    a: "In D1, encrypted with AES-256-GCM using the ENCRYPTION_KEY secret. They are never returned by the API; the UI shows a masked fingerprint only.",
  },
  {
    q: "Is there a free path?",
    a: "Yes. Workers AI is wired through the AI binding with no credential, so the catalogue works without paying a provider. Free upstream tiers are rate limited per IP and will cool down like any other account.",
  },
  {
    q: "Can I link straight to dark mode?",
    a: "Add ?ui=dark or ?ui=light to any URL — landing, docs or control plane. The parameter beats your saved preference, so a shared link always opens in the theme you meant. The toggle rewrites the parameter instead of overriding it, which keeps the URL honest.",
  },
];

const EXAMPLES = {
  curl: `export GR=https://YOUR_GLITCHROUTE_DOMAIN
export GLITCH_KEY=YOUR_GLITCHROUTE_API_KEY
curl "$GR/v1/chat/completions" \\
  -H "Authorization: Bearer $GLITCH_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "auto",
    "stream": true,
    "messages": [
      { "role": "user", "content": "Explain p2c routing" }
    ]
  }'`,
  python: `import os
from openai import OpenAI

client = OpenAI(
    base_url="https://YOUR_GLITCHROUTE_DOMAIN/v1",
    api_key=os.environ["GLITCH_KEY"],  # YOUR_GLITCHROUTE_API_KEY
)

stream = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Summarise this diff"}],
    stream=True,
)`,
};

function useInView<T extends HTMLElement>(threshold = 0.15) {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || seen) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { threshold, rootMargin: "0px 0px -60px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen, threshold]);
  return { ref, seen };
}

function Reveal({ children, index = 0, className = "" }: { children: ReactNode; index?: number; className?: string }) {
  const { ref, seen } = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className={`lp-reveal${seen ? " in" : ""} ${className}`} style={{ "--i": index } as CSSProperties}>
      {children}
    </div>
  );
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
    <button type="button" className="lp-copy" data-copied={copied} onClick={copy} aria-live="polite">
      {copied ? "copied" : "copy"}
    </button>
  );
}

function Code({ label, code }: { label: string; code: string }) {
  return (
    <figure className="lp-code">
      <figcaption className="lp-code-head">
        <span>{label}</span>
        <Copy text={code} />
      </figcaption>
      <pre>
        <code>{code}</code>
      </pre>
    </figure>
  );
}

interface LiveStats {
  providers: number;
  models: number;
  strategies: number;
}

const MARK = <BrandMark className="lp-mark" size={26} />;

export default function Landing() {
  const [stats, setStats] = useState<LiveStats | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/stats")
      .then((response) => (response.ok ? (response.json() as Promise<LiveStats>) : null))
      .then((data) => {
        if (!cancelled && data && typeof data.models === "number") setStats(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="lp">
      <a className="lp-skip" href="#lp-main">Skip to content</a>

      <header className="lp-nav">
        <a className="lp-brand" href="/" aria-label="GlitchRoute home">
          {MARK}
          <span>
            <span className="lp-wordmark">GlitchRoute</span>
            <span className="lp-wordmark-sub">AI gateway</span>
          </span>
        </a>
        <nav className="lp-nav-links" aria-label="Sections">
          <a href="#routing">Routing</a>
          <a href="#protocols">Protocols</a>
          <a href="#reliability">Reliability</a>
          <a href="/docs">Docs</a>
        </nav>
        <div className="lp-nav-actions">
          <a
            className="lp-btn lp-btn--quiet"
            href="https://github.com/itzbyteglitch/GlitchRoute"
            target="_blank"
            rel="noreferrer noopener"
          >
            GitHub
          </a>
        </div>
      </header>

      <main className="lp-main" id="lp-main">
        <section className="lp-hero">
          <div>
            <p className="lp-eyebrow">Cloudflare edge · OpenAI, Anthropic, Gemini</p>
            <h1 className="lp-title">
              <span className="lp-line"><span>One endpoint.</span></span>
              <span className="lp-line"><span><em>Every model.</em></span></span>
            </h1>
            <p className="lp-lede">
              A routing layer in front of every provider you already pay for. One base URL, one key,
              and a decision record that says <strong>which account answered, what it cost, and why</strong>.
              Fallback is the default state, not an error path.
            </p>
            <div className="lp-cta">
              <a className="lp-btn lp-btn--primary" href="/docs">
                Read the docs
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                  <path d="M2 6h8M6.5 2.5 10 6l-3.5 3.5" />
                </svg>
              </a>
              <a className="lp-btn" href="/docs#quickstart">Quickstart</a>
              <a className="lp-btn" href="/playground">Playground</a>
            </div>
            <p className="lp-note">
              Documentation is public, no signup. The control plane is a single-administrator
              installation you reach by direct navigation.
            </p>
          </div>

          <aside className="lp-record" aria-label="Example routing decision">
            <div className="lp-record-head">
              <b>route.plan()</b>
              <span>example decision</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th scope="col">Candidate</th>
                  <th scope="col" className="num">Cost / M</th>
                </tr>
              </thead>
              <tbody>
                <tr className="chosen">
                  <td>
                    <span className="model">llama-3.3-70b</span>
                    <span className="prov">workers-ai · score 0.91</span>
                    <span className="lp-score"><i style={{ width: "91%" }} /></span>
                  </td>
                  <td className="num">$0.29</td>
                </tr>
                <tr>
                  <td>
                    <span className="model">llama-4-scout</span>
                    <span className="prov">groq · score 0.74</span>
                    <span className="lp-score"><i style={{ width: "74%" }} /></span>
                  </td>
                  <td className="num">$0.11</td>
                </tr>
                <tr>
                  <td>
                    <span className="model">claude-sonnet</span>
                    <span className="prov">openrouter · score 0.62</span>
                    <span className="lp-score"><i style={{ width: "62%" }} /></span>
                  </td>
                  <td className="num">$3.00</td>
                </tr>
                <tr>
                  <td>
                    <span className="model">qwen3-30b</span>
                    <span className="prov">workers-ai · score 0.41</span>
                    <span className="lp-score"><i style={{ width: "41%" }} /></span>
                  </td>
                  <td className="num">$0.09</td>
                </tr>
              </tbody>
            </table>
            <div className="lp-record-foot">
              <span>intent <b>code</b></span>
              <span>412 ms</span>
              <span>skipped <b>2</b> · cooldown, quota</span>
            </div>
          </aside>
        </section>

        <section className="lp-figures" aria-label="Catalogue">
          <dl className="lp-figures-inner">
            <div className="lp-figure">
              <dt>Providers</dt>
              <dd>{stats ? stats.providers : "—"}</dd>
            </div>
            <div className="lp-figure">
              <dt>Models</dt>
              <dd>{stats ? stats.models : "—"}</dd>
            </div>
            <div className="lp-figure">
              <dt>Strategies</dt>
              <dd>{stats ? stats.strategies : "—"}</dd>
            </div>
            <div className="lp-figure">
              <dt>Administrators</dt>
              <dd>1</dd>
            </div>
          </dl>
        </section>

        <section className="lp-section" id="routing">
          <Reveal>
            <div className="lp-section-head">
              <span className="lp-index">01</span>
              <div>
                <h2 className="lp-h2">Routing that survives the bad day</h2>
                <p className="lp-sub">
                  Every request is resolved against the live catalogue: which models exist, which
                  accounts are healthy, what each one costs and how much quota is left. The winner is
                  chosen by strategy, and the losers stay ranked in case the winner fails.
                </p>
              </div>
            </div>
          </Reveal>
          <div className="lp-split">
            <Reveal index={1}>
              <ol className="lp-steps">
                <li className="lp-step">
                  <span className="lp-step-n">01</span>
                  <div>
                    <h3>Resolve the model</h3>
                    <p>
                      An alias like <code>auto</code>, a combo, or an exact model id. Request kind is
                      checked first, so a chat request can never land on an embedding-only model.
                    </p>
                  </div>
                </li>
                <li className="lp-step">
                  <span className="lp-step-n">02</span>
                  <div>
                    <h3>Filter the pool</h3>
                    <p>
                      Drop disabled models, cooling accounts, exhausted quotas and anything missing the
                      required capability, context window or modality.
                    </p>
                  </div>
                </li>
                <li className="lp-step">
                  <span className="lp-step-n">03</span>
                  <div>
                    <h3>Score and pick</h3>
                    <p>
                      Health, blended cost, remaining quota and observed latency feed the strategy.
                      <code>auto</code> also classifies intent from the prompt before scoring.
                    </p>
                  </div>
                </li>
                <li className="lp-step">
                  <span className="lp-step-n">04</span>
                  <div>
                    <h3>Execute with fallback</h3>
                    <p>
                      Transient failures retry down the ranked list with jittered backoff. Deterministic
                      4xx responses are returned, not retried, so a bad request fails fast.
                    </p>
                  </div>
                </li>
                <li className="lp-step">
                  <span className="lp-step-n">05</span>
                  <div>
                    <h3>Write the record</h3>
                    <p>
                      Model, provider, strategy, tokens, cost and latency land in the ledger and in the
                      response headers — the same story the dashboard shows.
                    </p>
                  </div>
                </li>
              </ol>
            </Reveal>
            <Reveal index={2}>
              <p className="lp-eyebrow" style={{ marginBottom: 10 }}>Strategy ledger</p>
              <div className="lp-ledger">
                {STRATEGIES.map(([name, note]) => (
                  <div className={`lp-ledger-row${name === "auto" ? " auto" : ""}`} key={name}>
                    <i aria-hidden="true" />
                    {name}
                    <span>{note}</span>
                  </div>
                ))}
              </div>
            </Reveal>
          </div>
        </section>

        <section className="lp-section" id="protocols">
          <Reveal>
            <div className="lp-section-head">
              <span className="lp-index">02</span>
              <div>
                <h2 className="lp-h2">Three wire formats, one catalogue</h2>
                <p className="lp-sub">
                  Keep the SDK you already ship. Requests are translated to the upstream provider's
                  protocol and responses are translated back, SSE frames included.
                </p>
              </div>
            </div>
          </Reveal>
          <Reveal index={1}>
            <table className="lp-table">
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Speaks</th>
                  <th scope="col">Transport</th>
                  <th scope="col">Notes</th>
                </tr>
              </thead>
              <tbody>
                {PROTOCOLS.map(([path, speaks, transport, notes]) => (
                  <tr key={path}>
                    <td>{path}</td>
                    <td>{speaks}</td>
                    <td>{transport}</td>
                    <td>{notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Reveal>
        </section>

        <section className="lp-section" id="reliability">
          <Reveal>
            <div className="lp-section-head">
              <span className="lp-index">03</span>
              <div>
                <h2 className="lp-h2">The parts that keep the bill and the pager quiet</h2>
                <p className="lp-sub">
                  Routing is half of a gateway. The other half is what happens to credentials, spend,
                  personal data and the request log.
                </p>
              </div>
            </div>
          </Reveal>
          <div className="lp-split">
            <Reveal index={1}>
              <div className="lp-panel">
                <h3>Quotas and cooldowns</h3>
                <p>
                  Per-key RPM, RPD, token and concurrency limits are enforced atomically in a Durable
                  Object. Provider accounts cool down on 429 and 402 and rejoin the pool when the
                  window reopens.
                </p>
              </div>
              <div className="lp-panel" style={{ marginTop: 28 }}>
                <h3>Budget ceiling</h3>
                <p>
                  A daily USD cap computed from the ledger. Crossing the alert threshold posts to a
                  webhook; crossing the cap stops paid routing until midnight.
                </p>
              </div>
            </Reveal>
            <Reveal index={2}>
              <div className="lp-panel">
                <h3>Guardrails</h3>
                <p>
                  Email, phone, card (Luhn-checked), SSN, JWT and cloud keys are detected before the
                  request leaves the edge. Off, redact or block — per deployment, not per prompt.
                </p>
              </div>
              <div className="lp-panel" style={{ marginTop: 28 }}>
                <h3>Ledger, cache and probes</h3>
                <p>
                  Exact-match response cache in KV with a TTL you control, a request ledger for every
                  call, and five-minute credential probes that keep provider health honest.
                </p>
              </div>
            </Reveal>
          </div>
        </section>

        <section className="lp-section" id="start">
          <Reveal>
            <div className="lp-section-head">
              <span className="lp-index">04</span>
              <div>
                <h2 className="lp-h2">Two lines to migrate</h2>
                <p className="lp-sub">
                  Create a key in the control plane, change the base URL, keep the rest of your code.
                </p>
              </div>
            </div>
          </Reveal>
          <Reveal index={1}>
            <div className="lp-code-grid">
              <Code label="curl" code={EXAMPLES.curl} />
              <Code label="python · openai sdk" code={EXAMPLES.python} />
            </div>
          </Reveal>
        </section>

        <section className="lp-section" id="faq">
          <Reveal>
            <div className="lp-section-head">
              <span className="lp-index">05</span>
              <div>
                <h2 className="lp-h2">Questions that come up first</h2>
              </div>
            </div>
          </Reveal>
          <Reveal index={1}>
            <div className="lp-faq">
              {FAQ.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </Reveal>
        </section>

        <section className="lp-section lp-access" id="access">
          <div className="lp-access-grid">
            <Reveal>
              <div className="lp-access-copy">
                <span className="lp-index">06</span>
                <h2 className="lp-h2" style={{ marginTop: 14 }}>The control plane</h2>
                <p>
                  One administrator, no seats, no invitations. The first visit claims the instance with
                  a bootstrap token; after that the instance is closed to new signups by design.
                </p>
                <p>
                  Sessions are HTTP-only cookies with CSRF double-submit on every mutation. Provider
                  credentials are encrypted at rest and never read back.
                </p>
                <p className="lp-note" style={{ marginTop: 18 }}>
                  Need the setup walkthrough? <a href="/docs">Read the docs</a> — deployment, keys,
                  providers and every error we have hit.
                </p>
              </div>
            </Reveal>
            <Reveal index={1}>
              <ul className="lp-access-facts">
                <li><b>One administrator</b><span>The first visit claims the instance with a bootstrap token; signups close after that.</span></li>
                <li><b>Session cookies</b><span>HTTP-only, same-site, with CSRF double-submit on every mutation.</span></li>
                <li><b>Credentials</b><span>Provider keys are encrypted at rest and never read back through the API.</span></li>
                <li><b>Access</b><span>The control plane is not linked from the public site; administrators navigate to it directly.</span></li>
              </ul>
            </Reveal>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-footer-inner">
          <div className="lp-footer-brand">
            <a className="lp-brand" href="/">
              {MARK}
              <span>
                <span className="lp-wordmark">GlitchRoute</span>
                <span className="lp-wordmark-sub">AI gateway</span>
              </span>
            </a>
            <p>
              A Cloudflare-native gateway and model router. Worker, D1, KV, Durable Objects and
              Workers AI — no servers to keep alive.
            </p>
          </div>
          <div>
            <h4>Product</h4>
            <ul>
              <li><a href="/docs">Documentation</a></li>
              <li><a href="/docs#quickstart">Quickstart</a></li>
              <li><a href="/docs#api">API reference</a></li>
              <li><a href="/docs#errors">Troubleshooting</a></li>
              <li><a href="/playground">Playground</a></li>
            </ul>
          </div>
          <div>
            <h4>Project</h4>
            <ul>
              <li><a href="https://github.com/itzbyteglitch/GlitchRoute" target="_blank" rel="noreferrer noopener">GitHub</a></li>
              <li><a href="https://github.com/itzbyteglitch/GlitchRoute/issues" target="_blank" rel="noreferrer noopener">Issues</a></li>
              <li><a href="https://github.com/itzbyteglitch/GlitchRoute/blob/main/LICENSE" target="_blank" rel="noreferrer noopener">License</a></li>
              <li><a href="/health">Health</a></li>
              <li><a href="/.well-known/agent-card.json">Agent card</a></li>
            </ul>
          </div>
        </div>
        <p className="lp-legal">{INDEPENDENT_PROJECT_DISCLAIMER}</p>
        <div className="lp-footer-base">
          <span>
            GlitchRoute © 2026 · made by{" "}
            <a href="https://github.com/itzbyteglitch" target="_blank" rel="noreferrer noopener">itzbyteglitch</a>
          </span>
          <span className="lp-status">edge · production</span>
        </div>
      </footer>
    </div>
  );
}
