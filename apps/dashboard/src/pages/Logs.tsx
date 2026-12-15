import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate } from "../api";
import { Badge, Button, Card, Empty, IdChip, Modal, Spinner, useToast } from "../ui";

interface LogRow {
  id: string;
  request_id: string;
  ts: string;
  key_id: string | null;
  model: string | null;
  resolved_model: string | null;
  provider_id: string | null;
  account_id: string | null;
  protocol: string;
  stream: number;
  status: number;
  latency_ms: number;
  attempts: number;
  fallback_from: string | null;
  error_category: string | null;
  message: string | null;
}

interface AuditRow {
  id: string;
  ts: string;
  actor: string;
  action: string;
  target: string | null;
  ip: string | null;
}

interface Named { id: string; name: string }

const STATUS_OPTIONS: Array<[string, string]> = [
  ["", "All statuses"],
  ["200", "200 OK"],
  ["400", "400 Bad request"],
  ["401", "401 Unauthorized"],
  ["403", "403 Forbidden"],
  ["404", "404 Not found"],
  ["429", "429 Rate limited"],
  ["500", "500 Upstream error"],
  ["502", "502 Bad gateway"],
  ["503", "503 Unavailable"],
  ["504", "504 Timeout"],
];

function statusTone(status: number) {
  if (status < 400) return "good" as const;
  if (status < 500) return "warn" as const;
  return "bad" as const;
}

export default function Logs() {
  const toast = useToast();
  const [tab, setTab] = useState<"requests" | "audit">("requests");
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [providers, setProviders] = useState<Named[]>([]);
  const [keys, setKeys] = useState<Named[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [providerFilter, setProviderFilter] = useState("");
  const [keyFilter, setKeyFilter] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [selected, setSelected] = useState<LogRow | null>(null);

  const copyCurl = async (log: LogRow) => {
    const model = log.resolved_model ?? log.model ?? "auto";
    const curl = [
      `curl -sS ${window.location.origin}/v1/chat/completions \\`,
      '  -H "Authorization: Bearer $GLITCHROUTE_KEY" \\',
      '  -H "content-type: application/json" \\',
      `  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}]}'`,
    ].join("\n");
    try {
      await navigator.clipboard.writeText(curl);
      toast.push("cURL copied — paste your client key for the bearer token", "good");
    } catch {
      toast.push("Clipboard unavailable in this browser", "bad");
    }
  };

  const load = useCallback(async () => {
    try {
      if (tab === "requests") {
        const params = new URLSearchParams({ limit: "200" });
        if (statusFilter) params.set("status", statusFilter);
        if (providerFilter) params.set("providerId", providerFilter);
        if (keyFilter) params.set("keyId", keyFilter);
        if (search.trim()) params.set("search", search.trim());
        const result = await api.get<{ logs: LogRow[] }>(`/admin/api/logs?${params.toString()}`);
        setLogs(result.logs);
      } else {
        const result = await api.get<{ audit: AuditRow[] }>("/admin/api/audit?limit=200");
        setAudit(result.audit);
      }
      setUpdatedAt(new Date());
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load logs", "bad");
    } finally {
      setLoading(false);
    }
  }, [tab, statusFilter, providerFilter, keyFilter, search, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void (async () => {
      try {
        const [providerResult, keyResult] = await Promise.all([
          api.get<{ providers: Named[] }>("/admin/api/providers"),
          api.get<{ keys: Array<{ id: string; name: string; keyPrefix?: string }> }>("/admin/api/api-keys"),
        ]);
        setProviders(providerResult.providers);
        setKeys(
          keyResult.keys.map((key) => ({ id: key.id, name: key.keyPrefix ? `${key.name} · ${key.keyPrefix}` : key.name })),
        );
      } catch {
        /* names are a nicety; raw ids still render */
      }
    })();
  }, []);

  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [auto, load]);

  const providerName = useMemo(() => new Map(providers.map((p) => [p.id, p.name])), [providers]);
  const keyName = useMemo(() => new Map(keys.map((k) => [k.id, k.name])), [keys]);
  const failures = logs.filter((log) => log.status >= 400).length;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Logs</h1>
          <p>Request metadata with centralized redaction. Secrets are never written to logs.</p>
        </div>
        <div className="row">
          <label className="checkbox"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> auto-refresh</label>
          <Button onClick={() => void load()}>Refresh</Button>
        </div>
      </div>

      <div className="row wrap between">
        <div className="row">
          <Button variant={tab === "requests" ? "primary" : "ghost"} onClick={() => setTab("requests")}>Requests</Button>
          <Button variant={tab === "audit" ? "primary" : "ghost"} onClick={() => setTab("audit")}>Audit trail</Button>
          {tab === "requests" && (
            <>
              <select className="select" style={{ width: 170 }} value={statusFilter} aria-label="Filter by status" onChange={(e) => setStatusFilter(e.target.value)}>
                {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select className="select" style={{ width: 170 }} value={providerFilter} aria-label="Filter by provider" onChange={(e) => setProviderFilter(e.target.value)}>
                <option value="">All providers</option>
                {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
              </select>
              <select className="select" style={{ width: 170 }} value={keyFilter} aria-label="Filter by API key" onChange={(e) => setKeyFilter(e.target.value)}>
                <option value="">All keys</option>
                {keys.map((key) => <option key={key.id} value={key.id}>{key.name}</option>)}
              </select>
              <input
                className="input"
                style={{ width: 200 }}
                placeholder="Request id or model"
                aria-label="Search request id or model"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </>
          )}
        </div>
        {tab === "requests" && (
          <span className="faint" style={{ fontSize: 12 }}>
            {logs.length} rows · {failures} failed
            {updatedAt ? ` · updated ${updatedAt.toLocaleTimeString()}` : ""}
          </span>
        )}
      </div>

      {loading ? (
        <div className="row"><Spinner /><span className="muted">Loading logs…</span></div>
      ) : tab === "requests" ? (
        logs.length === 0 ? (
          <Empty title="No request logs">
            {statusFilter || providerFilter || keyFilter || search
              ? "No requests match these filters."
              : "Requests appear here after clients start using the gateway."}
          </Empty>
        ) : (
          <Card tight>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Request</th>
                    <th scope="col">Model</th>
                    <th scope="col">Provider</th>
                    <th scope="col">Key</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="right">Latency</th>
                    <th scope="col" className="right">Attempts</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log) => (
                    <tr key={log.id} className="clickable" onClick={() => setSelected(log)} title="Open request trace">
                      <td className="muted nowrap" data-label="Time">{formatDate(log.ts)}</td>
                      <td data-label="Request"><IdChip value={log.request_id} label="request id" short={12} /></td>
                      <td className="mono nowrap" data-label="Model">{log.model ?? "—"}</td>
                      <td className="muted nowrap" data-label="Provider" title={log.provider_id ?? ""}>
                        {log.provider_id ? providerName.get(log.provider_id) ?? `${log.provider_id.slice(0, 8)}…` : "—"}
                      </td>
                      <td className="muted nowrap" data-label="Key" title={log.key_id ?? ""}>
                        {log.key_id ? keyName.get(log.key_id) ?? `${log.key_id.slice(0, 8)}…` : "—"}
                      </td>
                      <td data-label="Status">
                        <div className="row" style={{ gap: 6 }}>
                          <Badge tone={statusTone(log.status)}>{log.status}</Badge>
                          {log.error_category && <span className="faint" style={{ fontSize: 11 }}>{log.error_category}</span>}
                        </div>
                      </td>
                      <td className="mono right nowrap" data-label="Latency">{log.latency_ms} ms</td>
                      <td className="mono muted right" data-label="Attempts">{log.attempts}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )
      ) : audit.length === 0 ? (
        <Empty title="No audit events" />
      ) : (
        <Card tight>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Action</th>
                  <th scope="col">Target</th>
                  <th scope="col">IP</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((row) => (
                  <tr key={row.id}>
                    <td className="muted nowrap" data-label="Time">{formatDate(row.ts)}</td>
                    <td className="mono" data-label="Actor">{row.actor}</td>
                    <td data-label="Action"><Badge>{row.action}</Badge></td>
                    <td className="muted" data-label="Target">{row.target ?? "—"}</td>
                    <td className="mono muted" data-label="IP">{row.ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {selected && (
        <Modal title="Request trace" wide onClose={() => setSelected(null)}>
          <div className="stack">
            <div className="row wrap between">
              <Badge tone={statusTone(selected.status)}>{selected.status}</Badge>
              <div className="row" style={{ gap: 8 }}>
                <IdChip value={selected.request_id} label="request id" />
                <Button size="sm" variant="ghost" onClick={() => void copyCurl(selected)}>Copy as cURL</Button>
              </div>
            </div>
            <dl className="trace-grid">
              <dt>Timestamp</dt><dd>{new Date(selected.ts).toLocaleString()}</dd>
              <dt>Requested model</dt><dd className="mono">{selected.model ?? "—"}</dd>
              <dt>Resolved model</dt><dd className="mono">{selected.resolved_model ?? "—"}</dd>
              <dt>Provider</dt>
              <dd title={selected.provider_id ?? undefined}>
                {selected.provider_id ? providerName.get(selected.provider_id) ?? selected.provider_id.slice(0, 8) : "—"}
              </dd>
              <dt>Account</dt>
              <dd className="mono" title={selected.account_id ?? undefined}>
                {selected.account_id ? selected.account_id.slice(0, 8) : "—"}
              </dd>
              <dt>Client key</dt><dd>{selected.key_id ? keyName.get(selected.key_id) ?? selected.key_id : "—"}</dd>
              <dt>Protocol</dt><dd>{selected.protocol}{selected.stream ? " · streaming" : ""}</dd>
              <dt>Latency</dt><dd className="mono">{selected.latency_ms} ms</dd>
              <dt>Attempts</dt><dd className="mono">{selected.attempts}</dd>
              <dt>Fallback from</dt><dd className="mono">{selected.fallback_from ?? "—"}</dd>
              <dt>Error category</dt><dd>{selected.error_category ?? "—"}</dd>
            </dl>
            <div>
              <div className="label">Upstream message</div>
              <pre className="trace-message">{selected.message ?? "No message recorded for this request."}</pre>
            </div>
            {selected.status >= 400 && selected.attempts === 0 && (
              <p className="inline-note">
                No upstream attempt was made: the gateway rejected the request before dispatch (auth, routing or candidate
                selection). Check the key, model status and eligible accounts.
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
