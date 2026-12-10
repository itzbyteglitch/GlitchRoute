import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon, RepoButton, SiteFooter } from "../ui";

const PROVIDERS = [
  "OpenAI", "Anthropic", "Gemini", "Groq", "Mistral", "Cohere", "DeepSeek", "Together",
  "Fireworks", "OpenRouter", "xAI", "Perplexity", "Cerebras", "DeepInfra", "Hyperbolic",
  "Nebius", "Novita", "SambaNova", "Qwen", "Moonshot", "Zhipu", "Nvidia NIM", "Bedrock",
  "Vertex", "Azure OpenAI", "Scaleway", "Upstage", "Replicate", "Voyage", "Baseten",
];

const FEATURES = [
  {
    icon: "routing",
    title: "Strategy engine",
    body: "Priority, weighted, round-robin, least-used, p2c, strict-random, deck and auto — scored on health, cost, quota and latency on every request.",
  },
  {
    icon: "providers",
    title: "Quota-aware fallback",
    body: "Accounts cool down on rate limits, retry with jittered backoff, and rejoin the pool the moment their window reopens.",
  },
  {
    icon: "combos",
    title: "Combos",
    body: "Publish one model name backed by many upstreams. Callers never learn which provider answered.",
  },
  {
    icon: "models",
    title: "Live catalog",
    body: "Models discovered from upstreams with context windows, capability flags and per-million pricing.",
  },
  {
    icon: "logs",
    title: "Request ledger",
    body: "Every call logged with resolved model, provider, latency, tokens and cost — searchable and prunable.",
  },
  {
    icon: "keys",
    title: "Keyed access",
    body: "Hashed sk_gr_ keys, per-key quotas, rotation and instant revocation. Plaintext is shown once.",
  },
];

const STRATEGY_ROWS = [
  { name: "OpenRouter · sonnet", score: 0.91, cost: "$3.00", tag: "primary" },
  { name: "Groq · llama-4-70b", score: 0.74, cost: "$0.59", tag: "fallback" },
  { name: "Gemini · 4-neon", score: 0.62, cost: "$0.35", tag: "cheap" },
  { name: "Cerebras · qwen-3", score: 0.41, cost: "$0.12", tag: "cold" },
];

const jump = (id: string) => (event: React.MouseEvent) => {
  event.preventDefault();
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
};

function useInView<T extends HTMLElement>() {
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
      { threshold: 0.18, rootMargin: "0px 0px -40px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  return { ref, seen };
}

function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  const { ref, seen } = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className={`reveal${seen ? " in" : ""} ${className}`} style={{ transitionDelay: `${delay}ms` }}>
      {children}
    </div>
  );
}

function Counter({ to, suffix = "" }: { to: number; suffix?: string }) {
  const { ref, seen } = useInView<HTMLSpanElement>();
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (!seen) return;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 1200);
      setValue(to * (1 - Math.pow(1 - progress, 3)));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [seen, to]);
  return (
    <span ref={ref}>
      {Math.round(value)}
      {suffix}
    </span>
  );
}

/** Node graph with packets travelling along edges — the routing metaphor, drawn live. */
function RouteField() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let frame = 0;
    const nodes: Array<{ x: number; y: number; r: number; hub: boolean }> = [];
    const packets: Array<{ from: number; t: number; speed: number }> = [];

    const resize = () => {
      const ratio = window.devicePixelRatio || 1;
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      nodes.length = 0;
      const columns = width > 900 ? 4 : 3;
      for (let c = 0; c < columns; c++) {
        const count = c === columns - 1 ? 1 : 3;
        for (let i = 0; i < count; i++) {
          nodes.push({
            x: (width / (columns + 1)) * (c + 1),
            y: (height / (count + 1)) * (i + 1),
            r: c === columns - 1 ? 5 : 3,
            hub: c === columns - 1,
          });
        }
      }
    };

    const spawn = () => {
      if (nodes.length < 2) return;
      packets.push({ from: Math.floor(Math.random() * (nodes.length - 1)), t: 0, speed: 0.004 + Math.random() * 0.006 });
    };

    const draw = () => {
      context.clearRect(0, 0, width, height);
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#a855f7";
      const hub = nodes[nodes.length - 1];
      if (!hub) return;

      context.lineWidth = 1;
      for (const node of nodes.slice(0, -1)) {
        context.strokeStyle = "rgba(110,132,142,0.32)";
        context.beginPath();
        context.moveTo(node.x, node.y);
        context.bezierCurveTo(node.x + (hub.x - node.x) * 0.4, node.y, node.x + (hub.x - node.x) * 0.6, hub.y, hub.x, hub.y);
        context.stroke();
      }

      for (const node of nodes) {
        context.beginPath();
        context.arc(node.x, node.y, node.r, 0, Math.PI * 2);
        context.fillStyle = node.hub ? accent : "rgba(110,132,142,0.75)";
        context.fill();
        if (node.hub) {
          context.beginPath();
          context.arc(node.x, node.y, node.r + 6 + Math.sin(Date.now() / 600) * 2, 0, Math.PI * 2);
          context.strokeStyle = "rgba(216,255,0,0.35)";
          context.stroke();
        }
      }

      for (const packet of packets) {
        const a = nodes[packet.from];
        if (!a) continue;
        const t = packet.t;
        const cx = a.x + (hub.x - a.x) * 0.4;
        const dx = a.x + (hub.x - a.x) * 0.6;
        const x =
          Math.pow(1 - t, 3) * a.x + 3 * Math.pow(1 - t, 2) * t * cx + 3 * (1 - t) * t * t * dx + t * t * t * hub.x;
        const y =
          Math.pow(1 - t, 3) * a.y + 3 * Math.pow(1 - t, 2) * t * a.y + 3 * (1 - t) * t * t * hub.y + t * t * t * hub.y;
        context.beginPath();
        context.arc(x, y, 2.2, 0, Math.PI * 2);
        context.fillStyle = accent;
        context.shadowColor = accent;
        context.shadowBlur = 12;
        context.fill();
        context.shadowBlur = 0;
        packet.t += packet.speed;
      }
      for (let i = packets.length - 1; i >= 0; i--) {
        if (packets[i]!.t >= 1) packets.splice(i, 1);
      }
    };

    const loop = () => {
      draw();
      frame = requestAnimationFrame(loop);
    };

    resize();
    window.addEventListener("resize", resize);
    if (reduced) {
      draw();
      return () => window.removeEventListener("resize", resize);
    }
    loop();
    spawn();
    const spawner = window.setInterval(spawn, 420);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(spawner);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={canvasRef} className="route-field" aria-hidden="true" />;
}

function ScoreTicker() {
  const [rows, setRows] = useState(STRATEGY_ROWS);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => {
      setRows((current) =>
        current
          .map((row) => ({ ...row, score: Math.min(0.99, Math.max(0.18, row.score + (Math.random() - 0.5) * 0.12)) }))
          .sort((a, b) => b.score - a.score),
      );
    }, 2200);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="ticker-card" aria-hidden="true">
      <div className="ticker-head">
        <span className="ticker-dot" />
        route.plan()
        <span className="ticker-meta">live scoring</span>
      </div>
      {rows.map((row) => (
        <div className="ticker-row" key={row.name}>
          <div className="ticker-label">
            <span>{row.name}</span>
            <span className="ticker-tag">{row.tag}</span>
          </div>
          <div className="ticker-bar">
            <span style={{ width: `${row.score * 100}%` }} />
          </div>
          <span className="ticker-cost">{row.cost}</span>
        </div>
      ))}
    </div>
  );
}

function ScrollProgress() {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    const onScroll = () => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(max > 0 ? window.scrollY / max : 0);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return <div className="scroll-progress" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />;
}

interface LiveStats {
  providers: number;
  models: number;
  strategies: number;
}

export default function Landing({ children }: { children: ReactNode }) {
  const marquee = useMemo(() => [...PROVIDERS, ...PROVIDERS], []);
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

  useEffect(() => {
    const previous = document.title;
    document.title = "GlitchRoute — one endpoint, every model";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <div className="landing">
      <ScrollProgress />
      <div className="landing-aurora" aria-hidden="true">
        <span className="aurora-blob a" />
        <span className="aurora-blob b" />
        <span className="aurora-blob c" />
        <span className="landing-grid" />
      </div>

      <header className="landing-nav">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">AI Gateway</div>
          </div>
        </div>
        <nav className="landing-links" aria-label="Sections">
          <a href="#features" onClick={jump("features")}>Features</a>
          <a href="#routing" onClick={jump("routing")}>Routing</a>
          <a href="#providers" onClick={jump("providers")}>Providers</a>
          <a href="#start" onClick={jump("start")}>Quickstart</a>
        </nav>
        <div className="landing-actions">
          <RepoButton />
          <a className="btn primary landing-cta" href="#signin" onClick={jump("signin")}>Sign in</a>
        </div>
      </header>

      <main>
        <section className="landing-hero">
          <RouteField />
          <div className="hero-copy">
            <span className="hero-pill">
              <span className="pulse-dot" /> production · Cloudflare edge
            </span>
            <h1 className="hero-title">
              <span className="word" style={{ animationDelay: "0ms" }}>One</span>
              <span className="word" style={{ animationDelay: "90ms" }}>endpoint.</span>
              <span className="hero-accent word" style={{ animationDelay: "180ms" }}>Every model.</span>
            </h1>
            <p className="hero-sub">
              GlitchRoute is a routing layer for LLM traffic: OpenAI, Anthropic and Gemini compatible
              endpoints in front of every provider you own, with quota-aware fallback, combos and a
              request ledger that explains each decision.
            </p>
            <div className="hero-actions">
              <a className="btn primary" href="#signin" onClick={jump("signin")}>
                Open the control plane <Icon name="arrow" size={14} />
              </a>
              <a className="btn" href="#start" onClick={jump("start")}>Copy the curl</a>
            </div>
            <dl className="hero-stats">
              <div>
                <dt>Providers</dt>
                <dd>
                  <Counter to={stats ? stats.providers : 50} suffix={stats ? "" : "+"} />
                </dd>
              </div>
              <div>
                <dt>Models</dt>
                <dd><Counter to={stats?.models || 436} /></dd>
              </div>
              <div>
                <dt>Strategies</dt>
                <dd><Counter to={stats?.strategies || 13} /></dd>
              </div>
              <div>
                <dt>Cold starts</dt>
                <dd><Counter to={0} /></dd>
              </div>
            </dl>
          </div>
          <div className="hero-side">
            <ScoreTicker />
            <div className="hero-terminal">
              <div className="terminal-bar">
                <span /><span /><span />
                <em>POST /v1/chat/completions</em>
              </div>
              <pre>
                <code>
                  <span className="tok-key">curl</span> $GLITCHROUTE/v1/chat/completions \{"\n"}
                  {"  "}-H <span className="tok-str">&quot;Authorization: Bearer $GLITCH_KEY&quot;</span> \{"\n"}
                  {"  "}-d <span className="tok-str">&apos;{"{"}&quot;model&quot;:&quot;auto&quot;,&quot;stream&quot;:true{"}"}&apos;</span>
                  <span className="caret" />
                </code>
              </pre>
            </div>
          </div>
        </section>

        <section className="marquee-wrap" id="providers" aria-label="Supported providers">
          <div className="marquee">
            {marquee.map((name, index) => (
              <span className="marquee-item" key={`${name}-${index}`}>
                {name}
              </span>
            ))}
          </div>
        </section>

        <section className="landing-section" id="features">
          <Reveal>
            <h2 className="section-title">Built for the failure cases</h2>
            <p className="section-sub">
              A gateway earns its keep the moment a provider says no. Everything here exists to keep
              the request alive and the answer explainable.
            </p>
          </Reveal>
          <div className="feature-grid">
            {FEATURES.map((feature, index) => (
              <Reveal key={feature.title} delay={index * 70}>
                <article className="feature-card">
                  <span className="feature-icon">
                    <Icon name={feature.icon} size={18} />
                  </span>
                  <h3>{feature.title}</h3>
                  <p>{feature.body}</p>
                  <span className="feature-sheen" aria-hidden="true" />
                </article>
              </Reveal>
            ))}
          </div>
        </section>

        <section className="landing-section split" id="routing">
          <Reveal className="split-copy">
            <h2 className="section-title">Every hop, on the record</h2>
            <p className="section-sub">
              The router scores candidates on health, blended cost, remaining quota and latency, then
              retries down the list with exponential backoff. The ledger keeps the whole story: which
              account answered, what it cost, and why the first choice was skipped.
            </p>
            <ul className="tick-list">
              <li>Cooldowns expire on their own — a single 429 never strands an account.</li>
              <li>Streaming is translated between OpenAI, Anthropic and Gemini wire formats.</li>
              <li>Unset <code>max_tokens</code> gets a sane default instead of a provider 400.</li>
            </ul>
          </Reveal>
          <Reveal delay={120} className="split-visual">
            <div className="flow-diagram">
              {["client", "router", "account", "model"].map((stage, index) => (
                <div className="flow-stage" key={stage} style={{ animationDelay: `${index * 160}ms` }}>
                  <span className="flow-dot" />
                  <span className="flow-label">{stage}</span>
                  {index < 3 && <span className="flow-line" />}
                </div>
              ))}
            </div>
            <div className="metric-strip">
              <div><strong>p50</strong><span>420 ms</span></div>
              <div><strong>fallback</strong><span>automatic</span></div>
              <div><strong>retries</strong><span>jittered</span></div>
            </div>
          </Reveal>
        </section>

        <section className="landing-section" id="start">
          <Reveal>
            <h2 className="section-title">Two lines to migrate</h2>
            <p className="section-sub">Point the base URL at the gateway and keep your SDK.</p>
            <div className="start-grid">
              <div className="start-card">
                <span className="start-tag">OpenAI SDK</span>
                <pre><code>{`const client = new OpenAI({
  baseURL: "https://glitchroute.itzbyteglitch.workers.dev/v1",
  apiKey: process.env.GLITCH_KEY,
});`}</code></pre>
              </div>
              <div className="start-card">
                <span className="start-tag">Anthropic SDK</span>
                <pre><code>{`const client = new Anthropic({
  baseURL: "https://glitchroute.itzbyteglitch.workers.dev",
  apiKey: process.env.GLITCH_KEY,
});`}</code></pre>
              </div>
            </div>
          </Reveal>
        </section>

        <section className="landing-section signin-section" id="signin">
          <Reveal>
            <div className="signin-shell">{children}</div>
          </Reveal>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
