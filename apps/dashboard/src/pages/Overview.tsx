import { useEffect, useState } from "react";
import { api, formatDate, formatExact, formatNumber } from "../api";
import { padDays } from "../lib/series";
import { AnimatedNumber, Badge, Button, Card, Empty, Icon, IdChip, PageHeader, Spinner, Stat } from "../ui";
import { Sparkline, TimeSeriesChart, formatCompact } from "../charts";

interface OverviewData {
  requests: number;
  successes: number;
  failures: number;
  avgLatencyMs: number;
  tokens: number;
  costUsd: number;
  activeKeys: number;
  providers: number;
  models: number;
  recentRequests: Array<Record<string, unknown>>;
  providerHealth: Array<Record<string, unknown>>;
  daily: Array<Record<string, unknown>>;
}

interface RoutingStatus {
  defaultStrategy: string;
  policies: Array<{ id: string }>;
}

export default function Overview({ onNavigate }: { onNavigate?: (page: string) => void }) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [routing, setRouting] = useState<RoutingStatus | null>(null);
  const [providerNames, setProviderNames] = useState<Record<string, string>>({});
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [next, routingStatus, providerList] = await Promise.all([
          api.get<OverviewData>("/admin/api/overview"),
          api.get<RoutingStatus>("/admin/api/routing").catch(() => null),
          api.get<{ providers: Array<{ id: string; name: string }> }>("/admin/api/providers").catch(() => null),
        ]);
        if (!cancelled) {
          setData(next);
          setUpdatedAt(new Date());
          if (routingStatus) setRouting(routingStatus);
          if (providerList) {
            setProviderNames(Object.fromEntries(providerList.providers.map((p) => [p.id, p.name])));
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load overview");
      }
    };
    void load();
    const timer = setInterval(load, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (error) return <Empty title="Could not load overview">{error}</Empty>;
  if (!data) return <div className="row"><Spinner /><span className="muted">Loading metrics…</span></div>;

  const successRate = data.requests > 0 ? (data.successes / data.requests) * 100 : 0;
  const daily = padDays(data.daily, 14);
  const trend = daily.map((row) => Number(row.requests ?? 0));
  const traffic = daily.map((row) => ({
    label: String(row.day ?? ""),
    values: { successes: Number(row.successes ?? 0), failures: Number(row.failures ?? 0) },
  }));
  const latencySeries = daily.map((row) => {
    const requests = Number(row.requests ?? 0);
    return { label: String(row.day ?? ""), values: { latency: requests > 0 ? Math.round(Number(row.latency_total ?? 0) / requests) : 0 } };
  });
  const fresh = data.providers === 0;

  return (
    <div className="stack">
      <PageHeader
        title="Overview"
        description={`Live request volume, routing health and usage${updatedAt ? ` · updated ${updatedAt.toLocaleTimeString()}` : ""}`}
        actions={
          <Badge tone={data.failures === 0 ? "good" : "warn"}>
            <span className="dot" /> {data.failures === 0 ? "All systems nominal" : `${formatNumber(data.failures)} failed requests`}
          </Badge>
        }
      />

      <section className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="hero-split">
          <div className="hero-main">
            <div className="stat-label">Requests routed</div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 4 }}>
              <span style={{ fontSize: "clamp(34px, 5vw, 46px)", fontWeight: 600, letterSpacing: "-0.04em", color: "var(--ink)", fontVariantNumeric: "tabular-nums" }}>
                <AnimatedNumber value={data.requests} format={formatNumber} />
              </span>
              <Badge tone={successRate >= 99 ? "good" : successRate >= 90 ? "warn" : "bad"}>{successRate.toFixed(1)}% success</Badge>
            </div>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
              {formatNumber(data.tokens)} tokens · ${data.costUsd.toFixed(2)} spend · {formatExact(data.avgLatencyMs)} ms average
            </p>
            <div className="hero-endpoint">
              <span className="stat-label">OpenAI-compatible endpoint</span>
              <IdChip value={`${window.location.origin}/v1`} label="base URL" />
            </div>
            {trend.filter((value) => value > 0).length >= 3 && (
              <div style={{ marginTop: 18 }}>
                <Sparkline values={trend} height={72} label="Request trend, last 14 days" />
              </div>
            )}
          </div>
          <div className="hero-side">
            <div className="stat-label" style={{ marginBottom: 10 }}>Installation</div>
            <div className="stack" style={{ gap: 10 }}>
              <div className="row between">
                <span className="muted" style={{ fontSize: 12.5 }}>Providers</span>
                <strong>{formatNumber(data.providers)}</strong>
              </div>
              <div className="row between">
                <span className="muted" style={{ fontSize: 12.5 }}>Models</span>
                <strong>{formatNumber(data.models)}</strong>
              </div>
              <div className="row between">
                <span className="muted" style={{ fontSize: 12.5 }}>Active keys</span>
                <strong>{formatNumber(data.activeKeys)}</strong>
              </div>
              <div className="row between">
                <span className="muted" style={{ fontSize: 12.5 }}>Failures</span>
                <strong style={{ color: data.failures > 0 ? "var(--bad)" : "var(--good)" }}>{formatNumber(data.failures)}</strong>
              </div>
            </div>
            <div className="divider" style={{ margin: "14px 0" }} />
            <div className="row" style={{ gap: 8 }}>
              <Button size="sm" onClick={() => onNavigate?.("providers")}>
                <Icon name="plus" size={14} /> Provider
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onNavigate?.("keys")}>
                <Icon name="keys" size={14} /> API key
              </Button>
            </div>
          </div>
        </div>
      </section>

      {fresh && (
        <Card title="Finish the setup" subtitle="Three steps until the gateway routes real traffic.">
          <div className="stack" style={{ gap: 10 }}>
            {[
              { step: "01", title: "Add a provider", body: "Pick one of 50 presets and paste an upstream key.", page: "providers" },
              { step: "02", title: "Confirm models", body: "Discovery fills the catalog, or keep the seeded models.", page: "models" },
              { step: "03", title: "Create a client key", body: "Hand out sk_gr_ keys with quotas and rate limits.", page: "keys" },
            ].map((item) => (
              <div key={item.step} className="row between" style={{ padding: "10px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                <div className="row" style={{ gap: 12 }}>
                  <span className="mono faint">{item.step}</span>
                  <div>
                    <strong style={{ fontSize: 13 }}>{item.title}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>{item.body}</div>
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => onNavigate?.(item.page)}>
                  Open <Icon name="external" size={13} />
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {data.activeKeys === 0 && (
        <div className="banner banner-bad" role="status">
          <Icon name="alert" size={16} />
          <div>
            <strong>No active API key — every request is being rejected.</strong>
            <div className="muted" style={{ fontSize: 12.5 }}>
              Create a client key, then send a request through <span className="mono">/v1/chat/completions</span> to start collecting traffic.
            </div>
          </div>
          <Button size="sm" onClick={() => onNavigate?.("keys")}>Create key</Button>
        </div>
      )}

      <div className="grid cols-4 stagger">
        <Stat
          label="Requests"
          value={<AnimatedNumber value={data.requests} format={formatNumber} />}
          hint={`${formatNumber(data.successes)} ok · ${formatNumber(data.failures)} failed`}
        />
        <Stat
          label="Success rate"
          value={`${successRate.toFixed(1)}%`}
          hint={data.requests === 0 ? "No traffic yet" : `over ${formatNumber(data.requests)} requests`}
        />
        <Stat
          label="Spend"
          value={`$${data.costUsd.toFixed(2)}`}
          hint={`${formatNumber(data.tokens)} tokens billed`}
        />
        <Stat
          label="Avg latency"
          value={<><AnimatedNumber value={data.avgLatencyMs} format={formatExact} /> ms</>}
          hint="All calls, including failures"
        />
      </div>

      {routing && (
        <div className="status-strip">
          <span className="stat-label">Routing</span>
          <Badge tone="info">default · {routing.defaultStrategy}</Badge>
          <span className="muted" style={{ fontSize: 12.5 }}>
            {routing.policies.length === 0
              ? "No overrides — every request uses the default strategy."
              : `${routing.policies.length} model override${routing.policies.length === 1 ? "" : "s"} active`}
          </span>
          <Button size="sm" variant="ghost" onClick={() => onNavigate?.("routing")}>
            Configure <Icon name="arrow" size={13} />
          </Button>
        </div>
      )}

      <Card title="Request volume" subtitle="Answered and failed requests per day, last 14 days.">
        <TimeSeriesChart
          data={traffic}
          series={[
            { key: "successes", label: "Answered", color: "var(--chart-1)" },
            { key: "failures", label: "Failed", color: "var(--chart-2)" },
          ]}
          stacked
          height={220}
          ariaLabel="Requests per day over the last 14 days"
          emptyLabel="No requests in the last 14 days"
        />
      </Card>

      <Card title="Latency" subtitle="Average wall-clock time per request, including failed attempts.">
        <TimeSeriesChart
          data={latencySeries}
          series={[{ key: "latency", label: "Average latency", color: "var(--chart-4)" }]}
          kind="line"
          height={180}
          unit=" ms"
          formatValue={formatCompact}
          ariaLabel="Average latency per day over the last 14 days"
          emptyLabel="No latency samples in the last 14 days"
        />
      </Card>

      <div className="grid cols-2">
        <Card title="Provider health" subtitle="Accounts and observed latency">
          {data.providerHealth.length === 0 ? (
            <Empty title="No providers configured">Add a provider to start routing requests.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Provider</th><th scope="col">Accounts</th><th scope="col">Healthy</th><th scope="col" className="right">Avg latency</th></tr></thead>
                <tbody>
                  {data.providerHealth.map((row, index) => {
                    const accounts = Number(row.accounts ?? 0);
                    const healthy = Number(row.healthy_accounts ?? 0);
                    return (
                      <tr key={index}>
                        <td data-label="Provider">{String(row.provider_name ?? row.provider_id ?? "—")}</td>
                        <td className="muted" data-label="Accounts">{accounts}</td>
                        <td data-label="Healthy">
                          <Badge tone={healthy === accounts && accounts > 0 ? "good" : healthy > 0 ? "warn" : "bad"}>
                            {healthy}/{accounts}
                          </Badge>
                        </td>
                        <td className="right mono" data-label="Avg latency">{row.avg_latency ? `${Math.round(Number(row.avg_latency))} ms` : "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Recent requests" subtitle="Newest first">
          {data.recentRequests.length === 0 ? (
            <Empty title="No requests yet">Send your first request through the gateway to see it here.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Time</th><th scope="col">Model</th><th scope="col">Provider</th><th scope="col" className="right">Status</th></tr></thead>
                <tbody>
                  {data.recentRequests.map((row, index) => {
                    const status = Number(row.status ?? 0);
                    return (
                      <tr key={index}>
                        <td className="muted nowrap" data-label="Time">{formatDate(String(row.ts ?? ""))}</td>
                        <td className="mono nowrap" data-label="Model" title={String(row.resolved_model ?? row.model ?? "")}>
                          {String(row.resolved_model ?? row.model ?? "—")}
                        </td>
                        <td className="muted nowrap" data-label="Provider">
                          {row.provider_id ? providerNames[String(row.provider_id)] ?? `${String(row.provider_id).slice(0, 8)}…` : "—"}
                        </td>
                        <td className="right" data-label="Status"><Badge tone={status < 400 ? "good" : "bad"}>{status}</Badge></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
