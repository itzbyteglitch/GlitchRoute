import { useCallback, useEffect, useState } from "react";
import { ApiError, api, setCsrf } from "./api";
import { Button, Card, Field, Spinner, useToast } from "./ui";
import Overview from "./pages/Overview";
import ApiKeys from "./pages/ApiKeys";
import Providers from "./pages/Providers";
import Models from "./pages/Models";
import Routing from "./pages/Routing";
import Combos from "./pages/Combos";
import Analytics from "./pages/Analytics";
import Logs from "./pages/Logs";
import Settings from "./pages/Settings";

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  email: string | null;
  bootstrapEnabled: boolean;
  environment: string;
}

const NAV = [
  { group: "Operate", items: [
    { id: "overview", label: "Overview" },
    { id: "keys", label: "API Keys" },
    { id: "logs", label: "Logs" },
    { id: "analytics", label: "Analytics" },
  ]},
  { group: "Configure", items: [
    { id: "providers", label: "Providers" },
    { id: "models", label: "Models" },
    { id: "routing", label: "Routing" },
    { id: "combos", label: "Combos" },
  ]},
  { group: "System", items: [
    { id: "settings", label: "Settings" },
  ]},
] as const;

type PageId = (typeof NAV)[number]["items"][number]["id"];

export default function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [page, setPage] = useState<PageId>("overview");
  const toast = useToast();

  const refreshStatus = useCallback(async () => {
    try {
      const next = await api.get<AuthStatus>("/admin/api/auth/status");
      setStatus(next);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to reach the gateway", "bad");
      setStatus({ initialized: true, authenticated: false, email: null, bootstrapEnabled: false, environment: "unknown" });
    }
  }, [toast]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  if (!status) {
    return (
      <div className="auth-wrap">
        <div className="row"><Spinner /><span className="muted">Connecting to GlitchRoute…</span></div>
      </div>
    );
  }

  if (!status.initialized) {
    return <Bootstrap onDone={refreshStatus} />;
  }

  if (!status.authenticated) {
    return <Login onDone={refreshStatus} />;
  }

  const logout = async () => {
    try {
      await api.post("/admin/api/auth/logout");
    } finally {
      setCsrf(null);
      await refreshStatus();
    }
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">Control Plane</div>
          </div>
        </div>
        <nav className="nav" aria-label="Primary">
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
                  {item.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="row between">
            <span className="mono">{status.email}</span>
            <button className="btn ghost sm" onClick={logout}>Sign out</button>
          </div>
          <div style={{ marginTop: 8 }}>env: {status.environment}</div>
        </div>
      </aside>
      <main className="main">
        {page === "overview" && <Overview />}
        {page === "keys" && <ApiKeys />}
        {page === "providers" && <Providers />}
        {page === "models" && <Models />}
        {page === "routing" && <Routing />}
        {page === "combos" && <Combos />}
        {page === "analytics" && <Analytics />}
        {page === "logs" && <Logs />}
        {page === "settings" && <Settings onStatusChange={refreshStatus} />}
      </main>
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
      const result = await api.post<{ csrfToken: string }>("/admin/api/auth/bootstrap", {
        email,
        password,
        bootstrapToken: token,
      });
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
      <Card title="First-run setup" subtitle="Create the single administrator account for this installation.">
        <div className="auth-logo">
          <div className="brand-mark" />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">Cloudflare-native AI gateway</div>
          </div>
        </div>
        <form className="stack" onSubmit={submit}>
          <Field label="Administrator email">
            <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="admin@example.com" />
          </Field>
          <Field label="Password" hint="Minimum 12 characters. Stored as PBKDF2-SHA256.">
            <input className="input" type="password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Bootstrap token" hint="The BOOTSTRAP_TOKEN Worker secret you configured.">
            <input className="input" type="password" required value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
          {error && <div className="badge bad">{error}</div>}
          <Button variant="primary" disabled={busy} type="submit">{busy ? <Spinner /> : "Create administrator"}</Button>
        </form>
      </Card>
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
      <Card title="Sign in" subtitle="Administrator access to the GlitchRoute control plane.">
        <div className="auth-logo">
          <div className="brand-mark" />
          <div>
            <div className="brand-name">GlitchRoute</div>
            <div className="brand-sub">Control Plane</div>
          </div>
        </div>
        <form className="stack" onSubmit={submit}>
          <Field label="Email">
            <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password">
            <input className="input" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <div className="badge bad">{error}</div>}
          <Button variant="primary" disabled={busy} type="submit">{busy ? <Spinner /> : "Sign in"}</Button>
        </form>
      </Card>
    </div>
  );
}
