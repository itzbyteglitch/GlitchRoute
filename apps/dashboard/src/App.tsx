import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { ApiError, api, setCsrf } from "./api";
import { Badge, Button, ErrorBoundary, Field, Icon, RepoButton, SiteFooter, Skeleton, Spinner, useToast } from "./ui";
import { applyTheme, initialTheme, persistTheme, pinThemeInUrl, themeFromUrl, type Theme } from "./theme";
import { BrandMark } from "./BrandMark";
import { PUBLIC_MODE } from "./config";

const Overview = lazy(() => import("./pages/Overview"));
const ApiKeys = lazy(() => import("./pages/ApiKeys"));
const Providers = lazy(() => import("./pages/Providers"));
const Models = lazy(() => import("./pages/Models"));
const Routing = lazy(() => import("./pages/Routing"));
const Combos = lazy(() => import("./pages/Combos"));
const Analytics = lazy(() => import("./pages/Analytics"));
const Logs = lazy(() => import("./pages/Logs"));
const Settings = lazy(() => import("./pages/Settings"));
const Landing = lazy(() => import("./pages/Landing"));
const Docs = lazy(() => import("./pages/Docs"));
const Playground = lazy(() => import("./pages/Playground"));
const PlaygroundStudio = lazy(() => import("./pages/PlaygroundStudio"));
const Critic = lazy(() => import("./pages/Critic"));

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  email: string | null;
  bootstrapEnabled: boolean;
  environment: string;
}

type PageId =
  | "overview"
  | "playground"
  | "keys"
  | "logs"
  | "analytics"
  | "providers"
  | "models"
  | "routing"
  | "combos"
  | "critic"
  | "settings";

interface NavItem { id: PageId; label: string; icon: string; hint: string }

const NAV: Array<{ group: string; items: NavItem[] }> = [
  { group: "Operate", items: [
    { id: "overview", label: "Overview", icon: "overview", hint: "Traffic, health, spend" },
    { id: "playground", label: "Playground", icon: "play", hint: "Send requests, inspect responses" },
    { id: "keys", label: "API Keys", icon: "keys", hint: "Client credentials and quotas" },
    { id: "logs", label: "Logs", icon: "logs", hint: "Per-request history" },
    { id: "analytics", label: "Analytics", icon: "analytics", hint: "Usage over time" },
  ]},
  { group: "Configure", items: [
    { id: "providers", label: "Providers", icon: "providers", hint: "Upstream accounts" },
    { id: "models", label: "Models", icon: "models", hint: "Catalog and pricing" },
    { id: "routing", label: "Routing", icon: "routing", hint: "Strategy and fallbacks" },
    { id: "combos", label: "Combos", icon: "combos", hint: "Model groups" },
    { id: "critic", label: "Critic", icon: "critic", hint: "Gap analysis and router checklist" },
  ]},
  { group: "System", items: [
    { id: "settings", label: "Settings", icon: "settings", hint: "Retention and backups" },
  ]},
];

const PAGES = NAV.flatMap((section) => section.items);
const TITLES: Record<PageId, { title: string; hint: string }> = Object.fromEntries(
  PAGES.map((item) => [item.id, { title: item.label, hint: item.hint }]),
) as Record<PageId, { title: string; hint: string }>;

const normalisePath = () => window.location.pathname.replace(/\/+$/, "") || "/";
const isDocsPath = () => normalisePath() === "/docs";
const isSigninPath = () => normalisePath() === "/signin";
const isControlPath = () => normalisePath() === "/control";
const isPlaygroundPath = () => normalisePath() === "/playground";

// The control plane is reachable only by direct navigation; unauthenticated hits on it are sent to
// the sign-in page rather than rendering a login form anywhere in the public site.
function Redirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return (
    <div className="auth-wrap">
      <div className="row"><Spinner /><span className="muted">Redirecting…</span></div>
    </div>
  );
}

function useTheme() {
  const [pinned] = useState(() => themeFromUrl() !== null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  useEffect(() => {
    applyTheme(theme);
    if (pinned) pinThemeInUrl(theme);
    else persistTheme(theme);
  }, [theme, pinned]);
  return {
    theme,
    pinned,
    toggle: () => setTheme((current) => (current === "dark" ? "light" : "dark")),
  };
}

export default function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [page, setPage] = useState<PageId>(() => {
    const hash = window.location.hash.replace("#", "");
    return PAGES.some((item) => item.id === hash) ? (hash as PageId) : "overview";
  });
  const [navOpen, setNavOpen] = useState(false);
  const { theme, pinned, toggle } = useTheme();
  const toast = useToast();

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.get<AuthStatus>("/admin/api/auth/status"));
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to reach the gateway", "bad");
      setStatus({ initialized: true, authenticated: false, email: null, bootstrapEnabled: false, environment: "unknown" });
    }
  }, [toast]);

  useEffect(() => { void refreshStatus(); }, [refreshStatus]);

  useEffect(() => {
    if (isDocsPath()) {
      document.title = "Docs · GlitchRoute";
      return;
    }
    if (isPlaygroundPath()) {
      document.title = "Playground · GlitchRoute";
      return;
    }
    if (isSigninPath()) {
      document.title = "Sign in · GlitchRoute";
      return;
    }
    document.title = status && !status.authenticated
      ? "GlitchRoute — one endpoint, every model"
      : "GlitchRoute · Control Plane";
  }, [status]);

  // Only the control plane keeps a page hash; public routes must stay clean enough to share.
  useEffect(() => {
    if (!status?.authenticated) return;
    if (isDocsPath() || isPlaygroundPath() || isSigninPath()) return;
    window.location.hash = page;
    window.scrollTo({ top: 0 });
    setNavOpen(false);
  }, [page, status?.authenticated]);

  useEffect(() => {
    const onHashChange = () => {
      const next = window.location.hash.replace("#", "");
      if (PAGES.some((item) => item.id === next)) setPage(next as PageId);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // A private installation has no marketing site: its documentation and playground live behind
  // the sign-in page, so an unauthenticated visitor is sent straight to it.
  if (isDocsPath()) {
    if (!PUBLIC_MODE) return <Redirect to="/signin" />;
    return (
      <Suspense fallback={<div className="auth-wrap"><Spinner /></div>}>
        <Docs />
      </Suspense>
    );
  }

  if (isPlaygroundPath()) {
    if (!PUBLIC_MODE && !status?.authenticated) return <Redirect to="/signin" />;
    // Signed-in administrators get the studio; anonymous visitors get the raw request console.
    return (
      <Suspense fallback={<div className="auth-wrap"><Spinner /></div>}>
        {status?.authenticated ? <PlaygroundStudio /> : <Playground />}
      </Suspense>
    );
  }

  if (!status) {
    return (
      <div className="auth-wrap">
        <div className="row"><Spinner /><span className="muted">Connecting to GlitchRoute…</span></div>
      </div>
    );
  }

  if (!status.initialized) return <Bootstrap onDone={refreshStatus} />;
  if (!status.authenticated) {
    if (isSigninPath()) {
      return <Login onDone={refreshStatus} />;
    }
    if (isControlPath()) return <Redirect to="/signin" />;
    if (!PUBLIC_MODE) return <Login onDone={refreshStatus} />;
    return (
      <Suspense fallback={<div className="auth-wrap"><Spinner /></div>}>
        <Landing />
      </Suspense>
    );
  }
  if (isSigninPath()) return <Redirect to="/control" />;

  const logout = async () => {
    try {
      await api.post("/admin/api/auth/logout");
    } finally {
      setCsrf(null);
      await refreshStatus();
    }
  };

  return (
    <div className={`shell${navOpen ? " nav-open" : ""}`}>
      <a className="skip-link" href="#main">Skip to content</a>
      <div className="scrim" onClick={() => setNavOpen(false)} aria-hidden="true" />
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand">
          <BrandMark />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">Control Plane</div>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((section) => (
            <div key={section.group}>
              <div className="nav-group">{section.group}</div>
              {section.items.map((item) => (
                <button
                  key={item.id}
                  className={`nav-item${page === item.id ? " active" : ""}`}
                  onClick={() => setPage(item.id)}
                  aria-current={page === item.id ? "page" : undefined}
                >
                  <Icon name={item.icon} />
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span className="mono" title={status.email ?? ""}>{status.email}</span>
          <a className="sidebar-docs" href="/docs">Docs ↗</a>
        </div>
      </aside>

      <div className="main">
        <div className="mobile-bar">
          <Button variant="ghost" size="sm" aria-label="Open navigation" aria-expanded={navOpen} onClick={() => setNavOpen(true)}>
            <Icon name="menu" size={18} />
          </Button>
          <BrandMark size={22} />
          <strong style={{ fontSize: 14 }}>{TITLES[page].title}</strong>
          <span className="topbar-spacer" />
          <RepoButton compact className="mobile-repo" />
          <Button
            variant="ghost"
            size="sm"
            aria-label="Toggle theme"
            onClick={toggle}
            title={pinned ? "Theme pinned by the URL (?ui=…)" : "Toggle theme"}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </Button>
        </div>

        <header className="topbar">
          <span className="topbar-hint">{TITLES[page].hint}</span>
          <div className="topbar-spacer" />
          <RepoButton compact className="topbar-repo" />
          <Badge tone={status.environment === "production" ? "good" : "default"}>
            <span className="dot" /> {status.environment}
          </Badge>
          <Button
            variant="ghost"
            size="sm"
            aria-label="Toggle colour theme"
            onClick={toggle}
            title={pinned ? "Theme pinned by the URL (?ui=…)" : "Toggle theme"}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} />
          </Button>
          <Button variant="ghost" size="sm" onClick={logout}>Sign out</Button>
        </header>

        <main className="content" id="main">
          <Suspense fallback={<PageSkeleton />}>
            <ErrorBoundary resetKey={page}>
            <div className="page" key={page}>
              {page === "overview" && <Overview onNavigate={(next) => setPage(next as PageId)} />}
              {page === "playground" && <PlaygroundStudio />}
              {page === "keys" && <ApiKeys />}
              {page === "providers" && <Providers />}
              {page === "models" && <Models />}
              {page === "routing" && <Routing />}
              {page === "combos" && <Combos />}
              {page === "critic" && <Critic />}
              {page === "analytics" && <Analytics />}
              {page === "logs" && <Logs />}
              {page === "settings" && <Settings onStatusChange={refreshStatus} />}
            </div>
            </ErrorBoundary>
          </Suspense>
        </main>
        <SiteFooter />
      </div>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div className="stack">
      <div className="stack" style={{ gap: 8 }}>
        <Skeleton height={12} width={90} />
        <Skeleton height={28} width={220} />
      </div>
      <div className="grid cols-4">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} height={92} />)}
      </div>
      <Skeleton height={280} />
    </div>
  );
}

function Bootstrap({ onDone }: { onDone: () => Promise<void> }) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<{ csrfToken: string }>("/admin/api/auth/bootstrap", { email, password, bootstrapToken: token });
      setCsrf(result.csrfToken);
      toast.push("Administrator created. Welcome to GlitchRoute.", "good");
      await onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Bootstrap failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="card">
        <div className="auth-logo">
          <BrandMark />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">First-run setup</div>
          </div>
        </div>
        <h1 style={{ fontSize: 20, marginBottom: 6 }}>Create the administrator</h1>
        <p className="muted" style={{ fontSize: 13, marginBottom: 18 }}>
          One administrator owns this installation. The bootstrap token is the Worker secret you configured.
        </p>
        <form className="stack" onSubmit={submit}>
          <Field label="Email">
            <input className="input" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" />
          </Field>
          <Field label="Password" hint="Minimum 12 characters. Stored as PBKDF2-SHA256.">
            <input className="input" type="password" required minLength={12} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Bootstrap token">
            <input className="input" type="password" required value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
          {error && <div className="badge bad">{error}</div>}
          <Button variant="primary" disabled={busy} type="submit">{busy ? <Spinner /> : "Create administrator"}</Button>
        </form>
      </div>
    </div>
  );
}

function Login({ onDone }: { onDone: () => Promise<void> }) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.post<{ csrfToken: string }>("/admin/api/auth/login", { email, password });
      setCsrf(result.csrfToken);
      toast.push("Signed in", "good");
      await onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="card">
        <div className="auth-logo">
          <BrandMark />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">Control Plane</div>
          </div>
        </div>
        <h1 style={{ fontSize: 20, marginBottom: 6 }}>Sign in</h1>
        <p className="muted" style={{ fontSize: 13, marginBottom: 18 }}>Administrator access to the gateway control plane.</p>
        <form className="stack" onSubmit={submit}>
          <Field label="Email">
            <input className="input" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password">
            <input className="input" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <div className="badge bad">{error}</div>}
          <Button variant="primary" disabled={busy} type="submit">{busy ? <Spinner /> : "Sign in"}</Button>
        </form>
        <p className="muted" style={{ fontSize: 12, marginTop: 16 }}>
          Lost the password? The docs describe how to reset the administrator with <code>wrangler d1</code>.
        </p>
      </div>
    </div>
  );
}
