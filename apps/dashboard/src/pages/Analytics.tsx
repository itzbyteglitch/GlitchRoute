import { useEffect, useState } from "react";
import { api, formatNumber } from "../api";
import { padDays } from "../lib/series";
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
  const successSeries = padDays(data?.daily ?? [], days).map((row) => {
    const requests = Number(row.requests ?? 0);
    return { day: row.day, rate: requests > 0 ? Number(((Number(row.successes ?? 0) / requests) * 100).toFixed(1)) : 0 };
  });

  return (
    <div className="stack">
      <div className="page-head">
        <div>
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
            <Stat label="Requests" value={formatNumber(totals.requests)} />
            <Stat label="Success" value={formatNumber(totals.successes)} hint={totals.requests ? `${((totals.successes / totals.requests) * 100).toFixed(1)}% of requests` : "—"} />
            <Stat label="Failures" value={formatNumber(totals.failures)} />
            <Stat label="Avg latency" value={`${Math.round(avgLatency)} ms`} hint={`${formatNumber(totals.tokens)} tokens billed`} />
          </div>

          <div className="grid cols-2">
            <Card title="Requests per day">
              <BarChart data={padDays(data.daily, days)} labelKey="day" valueKey="requests" />
            </Card>
            <Card title="Failures per day">
              <BarChart data={padDays(data.daily, days)} labelKey="day" valueKey="failures" tone="bad" />
            </Card>
          </div>

          <div className="grid cols-2">
            <Card title="Tokens per day">
              <BarChart data={padDays(data.daily, days)} labelKey="day" valueKey="tokens" />
            </Card>
            <Card title="Success rate per day (%)">
              <BarChart data={successSeries} labelKey="day" valueKey="rate" unit="%" />
            </Card>
          </div>

          <div className="grid cols-2">
            <Card title="By provider">
              {data.byProvider.length === 0 ? <Empty title="No provider usage yet" /> : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th scope="col">Provider</th><th scope="col">Requests</th><th scope="col">Failures</th><th scope="col" className="right">Tokens</th></tr></thead>
                    <tbody>
                      {data.byProvider.map((row, index) => (
                        <tr key={index}>
                          <td data-label="Provider">
                            {row.provider_name ? String(row.provider_name) : (
                              <span className="muted" title={String(row.provider_id ?? "")}>Removed · {String(row.provider_id ?? "—").slice(0, 8)}</span>
                            )}
                          </td>
                          <td className="mono" data-label="Requests">{formatNumber(Number(row.requests ?? 0))}</td>
                          <td data-label="Failures">{Number(row.failures ?? 0) > 0 ? <Badge tone="bad">{Number(row.failures)}</Badge> : <Badge tone="good">0</Badge>}</td>
                          <td className="right mono" data-label="Tokens">{formatNumber(Number(row.tokens ?? 0))}</td>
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
                    <thead><tr><th scope="col">Model</th><th scope="col">Requests</th><th scope="col" className="right">Tokens</th></tr></thead>
                    <tbody>
                      {data.byModel.map((row, index) => (
                        <tr key={index}>
                          <td className="mono" data-label="Model">{String(row.model ?? "—")}</td>
                          <td className="mono" data-label="Requests">{formatNumber(Number(row.requests ?? 0))}</td>
                          <td className="right mono" data-label="Tokens">{formatNumber(Number(row.tokens ?? 0))}</td>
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
                  <thead><tr><th scope="col">Key</th><th scope="col">Requests</th><th scope="col" className="right">Tokens</th></tr></thead>
                  <tbody>
                    {data.byKey.map((row, index) => (
                      <tr key={index}>
                        <td data-label="Key">{String(row.name ?? row.key_id ?? "—")}</td>
                        <td className="mono" data-label="Requests">{formatNumber(Number(row.requests ?? 0))}</td>
                        <td className="right mono" data-label="Tokens">{formatNumber(Number(row.tokens ?? 0))}</td>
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
