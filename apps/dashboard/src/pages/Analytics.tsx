import { useEffect, useState } from "react";
import { api, formatNumber } from "../api";
import { BarChart, Badge, Card, Empty, Spinner, Stat } from "../ui";

interface AnalyticsData {
  daily: Array<Record<string, unknown>>;
  byProvider: Array<Record<string, unknown>>;
  byModel: Array<Record<string, unknown>>;
  byKey: Array<Record<string, unknown>>;
}

export default function Analytics() {
  const [days, setDays] = useState(14);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const next = await api.get<AnalyticsData>(`/admin/api/analytics?days=${days}`);
        if (!cancelled) setData(next);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load analytics");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [days]);

  if (error) return <Empty title="Could not load analytics">{error}</Empty>;

  const totals = (data?.daily ?? []).reduce<{
    requests: number; successes: number; failures: number; tokens: number; latency: number;
  }>(
    (acc, row) => ({
      requests: acc.requests + Number(row.requests ?? 0),
      successes: acc.successes + Number(row.successes ?? 0),
      failures: acc.failures + Number(row.failures ?? 0),
      tokens: acc.tokens + Number(row.tokens ?? 0),
      latency: acc.latency + Number(row.latency_total ?? 0),
    }),
    { requests: 0, successes: 0, failures: 0, tokens: 0, latency: 0 },
  );
  const avgLatency = totals.requests > 0 ? totals.latency / totals.requests : 0;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="eyebrow">Insights</div>
          <h1>Analytics</h1>
          <p>Aggregated from D1 usage summaries — no per-chunk writes during streaming.</p>
        </div>
        <select className="select" style={{ width: 140 }} value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={7}>Last 7 days</option>
          <option value={14}>Last 14 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
        </select>
      </div>

      {!data ? (
        <div className="row"><Spinner /><span className="muted">Loading analytics…</span></div>
      ) : (
        <>
          <div className="grid cols-4">
            <Card tight><Stat label="Requests" value={formatNumber(totals.requests)} /></Card>
            <Card tight><Stat label="Success" value={formatNumber(totals.successes)} hint={totals.requests ? `${((totals.successes / totals.requests) * 100).toFixed(1)}%` : "—"} /></Card>
            <Card tight><Stat label="Failures" value={formatNumber(totals.failures)} /></Card>
            <Card tight><Stat label="Avg latency" value={`${Math.round(avgLatency)} ms`} hint={`${formatNumber(totals.tokens)} tokens`} /></Card>
          </div>

          <Card title="Requests per day">
            <BarChart data={data.daily} labelKey="day" valueKey="requests" />
          </Card>

          <div className="grid cols-2">
            <Card title="By provider">
              {data.byProvider.length === 0 ? <Empty title="No provider usage yet" /> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Provider</th><th>Requests</th><th>Failures</th><th className="right">Tokens</th></tr></thead>
                    <tbody>
                      {data.byProvider.map((row, index) => (
                        <tr key={index}>
                          <td className="mono">{String(row.provider_id ?? "—")}</td>
                          <td className="mono">{formatNumber(Number(row.requests ?? 0))}</td>
                          <td>{Number(row.failures ?? 0) > 0 ? <Badge tone="bad">{Number(row.failures)}</Badge> : <Badge tone="good">0</Badge>}</td>
                          <td className="right mono">{formatNumber(Number(row.tokens ?? 0))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card title="By model">
              {data.byModel.length === 0 ? <Empty title="No model usage yet" /> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Model</th><th>Requests</th><th className="right">Tokens</th></tr></thead>
                    <tbody>
                      {data.byModel.map((row, index) => (
                        <tr key={index}>
                          <td className="mono">{String(row.model ?? "—")}</td>
                          <td className="mono">{formatNumber(Number(row.requests ?? 0))}</td>
                          <td className="right mono">{formatNumber(Number(row.tokens ?? 0))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          <Card title="By API key">
            {data.byKey.length === 0 ? <Empty title="No key usage yet" /> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Key</th><th>Requests</th><th className="right">Tokens</th></tr></thead>
                  <tbody>
                    {data.byKey.map((row, index) => (
                      <tr key={index}>
                        <td>{String(row.name ?? row.key_id ?? "—")}</td>
                        <td className="mono">{formatNumber(Number(row.requests ?? 0))}</td>
                        <td className="right mono">{formatNumber(Number(row.tokens ?? 0))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
