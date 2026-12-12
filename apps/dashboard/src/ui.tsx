import {
  Component,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

type ToastKind = "good" | "bad" | "info";
interface Toast { id: number; kind: ToastKind; message: string }
interface ToastApi { push: (message: string, kind?: ToastKind) => void }

const ToastContext = createContext<ToastApi>({ push: () => undefined });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((message: string, kind: ToastKind = "info") => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current, { id, kind, message }]);
    setTimeout(() => setToasts((current) => current.filter((t) => t.id !== id)), 3200);
  }, []);
  const value = useMemo(() => ({ push }), [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.kind}`}>{toast.message}</div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

const ICONS: Record<string, string> = {
  overview: "M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z",
  keys: "M14 7a4 4 0 1 0-3.2 3.9L9 12.7V15H6.7v2.3H4.4V20H3v-3.6l7-7A4 4 0 0 0 14 7Zm1.5-1.5v.01",
  logs: "M4 5h16M4 10h10M4 15h16M4 20h8",
  analytics: "M4 20V9M10 20V4M16 20v-7M22 20H2",
  providers: "M9 3v6M15 3v6M6 9h12v4a6 6 0 0 1-12 0zM12 19v2",
  models: "M12 3 3 8l9 5 9-5-9-5ZM3 13l9 5 9-5M3 17l9 5 9-5",
  routing: "M4 6h5l4 6 4-6h3M4 18h5l3-4.5M13 18h7",
  combos: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5",
  settings: "M4 7h10M18 7h2M4 17h4M12 17h8M16 4v6M8 14v6",
  sun: "M12 4V2M12 22v-2M4 12H2M22 12h-2M6 6 4.5 4.5M19.5 19.5 18 18M18 6l1.5-1.5M4.5 19.5 6 18M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
  moon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z",
  menu: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  play: "M8 5.5v13l11-6.5-11-6.5Z",
  refresh: "M20 12a8 8 0 1 1-2.6-5.9M20 4v4h-4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16 16l4.5 4.5",
  external: "M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  alert: "M12 4 2.5 20h19L12 4ZM12 10v4M12 17.5v.01",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  arrow: "M5 12h14M13 6l6 6-6 6",
  critic: "M12 3l2.6 5.6L21 9.6l-4.5 4.2 1.1 6.2L12 17l-5.6 3 1.1-6.2L3 9.6l6.4-1",
};

export function Icon({ name, size = 16 }: { name: keyof typeof ICONS | string; size?: number }) {
  const path = ICONS[name] ?? ICONS.overview!;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

export function IdChip({ value, label, short }: { value: string; label?: string; short?: number }) {
  const [copied, setCopied] = useState(false);
  const text = short ? value.slice(0, short) : value;
  return (
    <button
      type="button"
      className="id-chip mono"
      title={`Copy ${label ?? "identifier"}: ${value}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        } catch {
          setCopied(false);
        }
      }}
    >
      <span>{text}</span>
      <span className="id-chip-icon" aria-hidden="true">{copied ? "copied" : "copy"}</span>
    </button>
  );
}

export function Card({ title, subtitle, actions, children, tight }: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  tight?: boolean;
}) {
  return (
    <section className={`card${tight ? " tight" : ""}`}>
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {subtitle && <p>{subtitle}</p>}
          </div>
          {actions && <div className="row">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, description, actions }: {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

export function Button({ children, variant = "default", size, ...props }: {
  children: ReactNode;
  variant?: "default" | "primary" | "danger" | "ghost";
  size?: "sm";
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button className={`btn ${variant === "default" ? "" : variant}${size ? ` ${size}` : ""}`} {...props}>
      {children}
    </button>
  );
}

export const REPO_URL = "https://github.com/itzbyteglitch/GlitchRoute";
export const OWNER_URL = "https://github.com/itzbyteglitch";
export const OWNER_NAME = "ItzByteGlitch";
export const REPO_LABEL = "itzbyteglitch/GlitchRoute";

/** Official octocat mark: filled, so it needs its own component rather than the stroke icon set. */
export function GitHubMark({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.4 7.4 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

export function RepoButton({ compact = false, className = "" }: { compact?: boolean; className?: string }) {
  return (
    <a
      className={`repo-btn${compact ? " compact" : ""}${className ? ` ${className}` : ""}`}
      href={REPO_URL}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`${REPO_LABEL} on GitHub`}
      title={`${REPO_LABEL} on GitHub`}
    >
      <span className="repo-btn-mark"><GitHubMark size={compact ? 16 : 18} /></span>
      <span className="repo-btn-label">{REPO_LABEL}</span>
    </a>
  );
}

export const INDEPENDENT_PROJECT_DISCLAIMER =
  "GlitchRoute is an independent, community-developed project. It is not affiliated with, " +
  "endorsed by, sponsored by, or officially associated with OpenAI, Cloudflare, or any other " +
  "third-party provider or service mentioned on this website. All product names, logos, and " +
  "trademarks belong to their respective owners.";

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <p>
        Made by{" "}
        <a href={OWNER_URL} target="_blank" rel="noreferrer noopener">{OWNER_NAME}</a>
        {" | "}GlitchRoute © 2026
      </p>
      <p className="site-footer-legal">{INDEPENDENT_PROJECT_DISCLAIMER}</p>
    </footer>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const generated = useId();
  const child = isValidElement<{ id?: string; "aria-describedby"?: string }>(children) ? children : null;
  const id = child?.props.id ?? generated;
  const describedBy = [child?.props["aria-describedby"], hint ? `${id}-hint` : null].filter(Boolean).join(" ") || undefined;
  const control = child
    ? cloneElement(child, { id, "aria-describedby": describedBy })
    : children;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {control}
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

export function Badge({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "good" | "warn" | "bad" | "info" }) {
  return <span className={`badge${tone === "default" ? "" : ` ${tone}`}`}>{children}</span>;
}

export function Spinner() {
  return <span className="spinner" role="status" aria-label="Loading" />;
}

export function Skeleton({ height = 16, width = "100%" }: { height?: number; width?: number | string }) {
  return <span className="skeleton" style={{ display: "block", height, width }} aria-hidden="true" />;
}

export function Empty({ title, children, action, compact }: { title: string; children?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={compact ? "empty compact" : "empty"}>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action && <div style={{ marginTop: 10 }}>{action}</div>}
    </div>
  );
}

export function Modal({ title, children, onClose, wide }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
            <Icon name="close" size={14} />
          </Button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint && <span className="stat-hint">{hint}</span>}
    </div>
  );
}

export function AnimatedNumber({ value, format }: { value: number; format?: (n: number) => string }) {
  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [shown, setShown] = useState(reduced ? value : 0);
  const from = useRef(reduced ? value : 0);

  useEffect(() => {
    if (reduced) {
      setShown(value);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    const delta = value - origin;
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 520);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(origin + delta * eased);
      if (t < 1) frame = requestAnimationFrame(tick);
      else from.current = value;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduced]);

  const rounded = Math.abs(shown) >= 100 ? Math.round(shown) : Math.round(shown * 10) / 10;
  return <>{format ? format(rounded) : rounded.toLocaleString()}</>;
}

export function Confirm({ title, message, confirmLabel = "Confirm", onConfirm, onClose, danger }: {
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
  danger?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <p className="muted" style={{ marginBottom: 18 }}>{message}</p>
      <div className="row right">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button
          variant={danger ? "danger" : "primary"}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
              onClose();
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Spinner /> : confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

export function Sparkline({ values, height = 64, label }: { values: number[]; height?: number; label?: string }) {
  if (values.length === 0) return null;
  const max = Math.max(1, ...values);
  const series = values.length === 1 ? [values[0]!, values[0]!] : values;
  const step = 100 / (series.length - 1);
  const points = series.map((value, index) => [index * step, 100 - (value / max) * 88 - 6] as const);
  const line = points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const area = `${line} L100,100 L0,100 Z`;
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      style={{ width: "100%", height, display: "block", overflow: "visible" }}
      role="img"
      aria-label={label ?? "Trend"}
    >
      <defs>
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.55" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#spark-fill)" />
      <path
        d={line}
        fill="none"
        stroke="var(--ink)"
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
        style={{ strokeDasharray: 1, animation: "spark-draw 900ms var(--ease) both" }}
      />
    </svg>
  );
}

export function BarChart({ data, labelKey, valueKey, tone = "good", unit = "" }: {
  data: Array<Record<string, unknown>>;
  labelKey: string;
  valueKey: string;
  tone?: "good" | "bad";
  unit?: string;
}) {
  const values = data.map((row) => Number(row[valueKey] ?? 0));
  const max = Math.max(1, ...values);
  if (data.length === 0) return <div className="empty">No data yet</div>;
  const total = values.reduce((sum, value) => sum + value, 0);
  const peak = values.indexOf(Math.max(...values));
  const short = (value: unknown) => String(value ?? "").replace(/^\d{4}-/, "");
  return (
    <div className="chart">
      <div className="chart-scale">
        <span>{max}{unit}</span>
        <span>0</span>
      </div>
      <div className="chart-body">
        <div className={`bar-chart ${tone}`} role="img" aria-label={`${valueKey} by ${labelKey}`}>
          {data.map((row, index) => (
            <div
              key={index}
              className={`bar${values[index] === 0 ? " zero" : ""}`}
              style={{
                height: values[index] === 0 ? "2%" : `${Math.max(4, (values[index]! / max) * 100)}%`,
                animationDelay: `${index * 22}ms`,
              }}
              title={`${String(row[labelKey])}: ${values[index]}${unit}`}
            />
          ))}
        </div>
        <div className="bar-legend">
          <span>{short(data[0]?.[labelKey])}</span>
          <span className="faint">
            {total}{unit} total · peak {values[peak] ?? 0}{unit} on {short(data[peak]?.[labelKey])}
          </span>
          <span>{short(data[data.length - 1]?.[labelKey])}</span>
        </div>
      </div>
    </div>
  );
}

export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidUpdate(previous: { resetKey?: string }) {
    if (previous.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null });
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card">
        <h2 style={{ fontSize: 15, marginBottom: 6 }}>This view failed to render</h2>
        <p className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
          Reload the page to recover. The error below is shown so it can be reported precisely.
        </p>
        <pre className="code-block">{this.state.error.message}</pre>
        <div className="row" style={{ marginTop: 12 }}>
          <Button size="sm" onClick={() => window.location.reload()}>Reload</Button>
        </div>
      </div>
    );
  }
}
