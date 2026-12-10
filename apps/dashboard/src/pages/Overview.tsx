import { useEffect, useState } from "react";
import { api, formatDate, formatNumber } from "../api";
import { BarChart, Badge, Card, Empty, Spinner, Stat } from "../ui";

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

export default function Overview() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await api.get<OverviewData>("/admin/api/overview");
        if (!cancelled) setData(next);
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

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="eyebrow">Operations</div>
          <h1>Overview</h1>
          <p>Live request volume, routing health and usage for this GlitchRoute installation.</p>
        </div>
        <Badge tone={data.failures === 0 ? "good" : "warn"}>
          <span className="dot" /> {data.failures === 0 ? "All systems nominal" : `${data.failures} failed requests`}
        </Badge>
      </div>

      <div className="grid cols-4">
        <Card tight><Stat label="Requests" value={formatNumber(data.requests)} hint={`${successRate.toFixed(1)}% success`} /></Card>
        <Card tight><Stat label="Avg latency" value={`${formatNumber(data.avgLatencyMs)} ms`} hint="Across all providers" /></Card>
        <Card tight><Stat label="Tokens" value={formatNumber(data.tokens)} hint={`$${data.costUsd.toFixed(4)} estimated spend`} /></Card>
        <Card tight><Stat label="Active keys" value={formatNumber(data.activeKeys)} hint={`${data.providers} providers · ${data.models} models`} /></Card>
      </div>

      <div className="grid cols-2">
        <Card title="Request volume" subtitle="Last 14 days">
          <BarChart data={data.daily} labelKey="day" valueKey="requests" />
        </Card>
        <Card title="Failures" subtitle="Last 14 days">
          <BarChart data={data.daily} labelKey="day" valueKey="failures" />
        </Card>
      </div>

      <div className="grid cols-2">
        <Card title="Provider health" subtitle="Accounts and observed latency">
          {data.providerHealth.length === 0 ? (
            <Empty title="No providers configured">Add a provider to start routing requests.</Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Provider</th><th>Accounts</th><th>Healthy</th><th className="right">Avg latency</th></tr></thead>
                <tbody>
                  {data.providerHealth.map((row, index) => {
                    const accounts = Number(row.accounts ?? 0);
                    const healthy = Number(row.healthy_accounts ?? 0);
                    return (
                      <tr key={index}>
                        <td>{String(row.provider_name ?? row.provider_id ?? "—")}</td>
                        <td className="muted">{accounts}</td>
                        <td>
                          <Badge tone={healthy === accounts && accounts > 0 ? "good" : healthy > 0 ? "warn" : "bad"}>
                            {healthy}/{accounts}
                          </Badge>
                        </td>
                        <td className="right mono">{row.avg_latency ? `${Math.round(Number(row.avg_latency))} ms` : "—"}</td>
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
                <thead><tr><th>Time</th><th>Model</th><th>Provider</th><th className="right">Status</th></tr></thead>
                <tbody>
                  {data.recentRequests.map((row, index) => {
                    const status = Number(row.status ?? 0);
                    return (
                      <tr key={index}>
                        <td className="muted nowrap">{formatDate(String(row.ts ?? ""))}</td>
                        <td className="mono">{String(row.model ?? "—")}</td>
                        <td className="muted">{String(row.provider_id ?? "—")}</td>
                        <td className="right"><Badge tone={status < 400 ? "good" : "bad"}>{status}</Badge></td>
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
