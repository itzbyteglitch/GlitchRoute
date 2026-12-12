import { useEffect, useMemo, useState } from "react";
import { api, formatNumber } from "../api";
import { padDays, ratio } from "../lib/series";
import { RankList, TimeSeriesChart, type Point } from "../charts";
import { Badge, Card, Empty, PageHeader, Spinner, Stat } from "../ui";

interface Totals {
  requests: number;
  successes: number;
  failures: number;
  tokens: number;
  latencyTotal: number;
}

interface AnalyticsData {
  range: { days: number; since: string };
  daily: Array<Record<string, unknown>>;
  byProvider: Array<Record<string, unknown>>;
  byModel: Array<Record<string, unknown>>;
  byKey: Array<Record<string, unknown>>;
  current: Totals;
  previous: Totals;
}

const RANGES = [7, 14, 30, 90];

const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);

export default function Analytics() {
  const [days, setDays] = useState(14);
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    void (async () => {
      try {
        const next = await api.get<AnalyticsData>(`/admin/api/analytics?days=${days}`);
        if (!cancelled) setData(next);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load analytics");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [days, reloadKey]);

  const series = useMemo(() => {
    const rows = padDays(data?.daily ?? [], days);
    return {
      traffic: rows.map<Point>((row) => ({
        label: String(row.day),
        values: { successes: num(row.successes), failures: num(row.failures) },
      })),
      tokens: rows.map<Point>((row) => ({ label: String(row.day), values: { tokens: num(row.tokens) } })),
      latency: rows.map<Point>((row) => {
        const requests = num(row.requests);
        return { label: String(row.day), values: { latency: requests > 0 ? Math.round(num(row.latency_total) / requests) : 0 } };
      }),
      successRate: rows.map<Point>((row) => {
        const requests = num(row.requests);
        return { label: String(row.day), values: { rate: requests > 0 ? (num(row.successes) / requests) * 100 : 0 } };
      }),
    };
  }, [data, days]);

  if (error) {
    return (
      <Empty
        title="Could not load analytics"
        action={<button className="btn" onClick={() => setReloadKey((key) => key + 1)}>Try again</button>}
      >
        {error}
      </Empty>
    );
  }

  const current = data?.current;
  const previous = data?.previous;
  const successRate = current && current.requests > 0 ? (current.successes / current.requests) * 100 : 0;
  const previousRate = previous && previous.requests > 0 ? (previous.successes / previous.requests) * 100 : 0;
  const avgLatency = current && current.requests > 0 ? current.latencyTotal / current.requests : 0;
  const previousLatency = previous && previous.requests > 0 ? previous.latencyTotal / previous.requests : 0;
  const hasTraffic = (current?.requests ?? 0) > 0;

  const providerRows = (data?.byProvider ?? []).map((row) => ({
    id: String(row.provider_id ?? ""),
    name: row.provider_name ? String(row.provider_name) : null,
    requests: num(row.requests),
    failures: num(row.failures),
    latency: num(row.requests) > 0 ? Math.round(num(row.latency_total) / num(row.requests)) : 0,
  }));
  const topProvider = Math.max(1, ...providerRows.map((row) => row.requests));
  const modelRows = data?.byModel ?? [];
  const keyRows = data?.byKey ?? [];

  return (
    <div className="stack">
      <PageHeader
        title="Analytics"
        description="Aggregated from D1 usage summaries — one row per day, key, provider and served model. Nothing is sampled."
        actions={
          <div className="segmented" role="group" aria-label="Time range">
            {RANGES.map((value) => (
              <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)}>
                {value}d
              </button>
            ))}
          </div>
        }
      />

      {!data ? (
        <div className="row"><Spinner /><span className="muted">Loading analytics…</span></div>
      ) : (
        <>
          <div className="grid cols-4">
            <Stat
              label="Requests"
              value={formatNumber(current?.requests ?? 0)}
              delta={ratio(current?.requests ?? 0, previous?.requests ?? 0)}
              hint={`${formatNumber(previous?.requests ?? 0)} in the previous ${days} days`}
            />
            <Stat
              label="Success rate"
              value={current && current.requests > 0 ? `${successRate.toFixed(1)}%` : "—"}
              delta={previous && previous.requests > 0 ? (successRate - previousRate) / Math.max(previousRate, 0.01) : null}
              hint={`${formatNumber(current?.successes ?? 0)} of ${formatNumber(current?.requests ?? 0)} answered`}
            />
            <Stat
              label="Failures"
              value={formatNumber(current?.failures ?? 0)}
              delta={ratio(current?.failures ?? 0, previous?.failures ?? 0)}
              hint={hasTraffic ? `${((current!.failures / current!.requests) * 100).toFixed(1)}% of requests` : "no traffic yet"}
            />
            <Stat
              label="Avg latency"
              value={avgLatency > 0 ? `${Math.round(avgLatency)} ms` : "—"}
              delta={ratio(avgLatency, previousLatency)}
              hint={`${formatNumber(current?.tokens ?? 0)} tokens billed`}
            />
          </div>

          <Card
            title="Traffic"
            subtitle="Every request, split by outcome. Days without traffic keep their slot instead of being skipped."
          >
            <TimeSeriesChart
              data={series.traffic}
              series={[
                { key: "successes", label: "Answered", color: "var(--chart-1)" },
                { key: "failures", label: "Failed", color: "var(--chart-2)" },
              ]}
              stacked
              height={240}
              ariaLabel={`Requests per day over the last ${days} days`}
              emptyLabel="No requests recorded in this range"
            />
          </Card>

          <div className="grid cols-2">
            <Card title="Tokens per day" subtitle="Prompt plus completion tokens reported by the upstream.">
              <TimeSeriesChart
                data={series.tokens}
                series={[{ key: "tokens", label: "Tokens", color: "var(--chart-3)" }]}
                height={200}
                ariaLabel={`Tokens per day over the last ${days} days`}
                emptyLabel="No tokens recorded in this range"
              />
            </Card>
            <Card title="Average latency" subtitle="Wall-clock time per request, including failed attempts.">
              <TimeSeriesChart
                data={series.latency}
                series={[{ key: "latency", label: "Latency", color: "var(--chart-4)" }]}
                kind="line"
                height={200}
                unit=" ms"
                ariaLabel={`Average latency per day over the last ${days} days`}
                emptyLabel="No latency samples in this range"
              />
            </Card>
          </div>

          <Card title="Success rate" subtitle="Answered requests divided by all requests, per day.">
            <TimeSeriesChart
              data={series.successRate}
              series={[{ key: "rate", label: "Success rate", color: "var(--chart-3)" }]}
              kind="line"
              height={200}
              unit="%"
              formatValue={(value) => `${Math.round(value)}`}
              ariaLabel={`Success rate per day over the last ${days} days`}
              emptyLabel="No requests to score in this range"
            />
          </Card>

          <div className="grid cols-2">
            <Card title="By provider" subtitle="Requests, failures, average latency and share of traffic.">
              {providerRows.length === 0 ? (
                <p className="chart-empty">No provider usage yet</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Provider</th>
                        <th scope="col" className="right">Requests</th>
                        <th scope="col" className="right">Failed</th>
                        <th scope="col" className="right">Latency</th>
                        <th scope="col">Share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {providerRows.map((row) => (
                        <tr key={row.id}>
                          <td data-label="Provider">
                            {row.name ?? <span className="muted" title={row.id}>Removed · {row.id.slice(0, 8)}</span>}
                          </td>
                          <td className="mono right" data-label="Requests">{formatNumber(row.requests)}</td>
                          <td data-label="Failed" className="right">
                            {row.failures > 0 ? <Badge tone="bad">{formatNumber(row.failures)}</Badge> : <span className="faint">0</span>}
                          </td>
                          <td className="mono right" data-label="Latency">{row.latency > 0 ? `${row.latency} ms` : "—"}</td>
                          <td data-label="Share">
                            <div className="rank-track" aria-hidden="true">
                              <span style={{ width: `${Math.max(2, (row.requests / topProvider) * 100)}%`, background: "var(--chart-1)" }} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card title="By served model" subtitle="The model that answered, after aliases such as auto were resolved.">
              <RankList
                emptyLabel="No model usage yet"
                rows={modelRows.map((row) => ({
                  label: <span className="mono">{String(row.model ?? "—")}</span>,
                  value: num(row.requests),
                  hint: `${formatNumber(num(row.tokens))} tokens${num(row.failures) > 0 ? ` · ${num(row.failures)} failed` : ""}`,
                }))}
              />
            </Card>
          </div>

          <Card title="By API key" subtitle="Requests and tokens attributed to each client key.">
            <RankList
              emptyLabel="No key usage yet"
              rows={keyRows.map((row) => ({
                label: String(row.name ?? row.key_id ?? "—"),
                value: num(row.requests),
                hint: `${formatNumber(num(row.tokens))} tokens`,
              }))}
            />
          </Card>
        </>
      )}
    </div>
  );
}
