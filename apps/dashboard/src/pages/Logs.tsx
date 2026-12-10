import { useCallback, useEffect, useState } from "react";
import { api, formatDate } from "../api";
import { Badge, Button, Empty, Spinner, useToast } from "../ui";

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
  error_category: string | null;
  message: string | null;
}

interface AuditRow {
  id: string;
  ts: string;
  actor: string;
  action: string;
  target: string | null;
}

export default function Logs() {
  const toast = useToast();
  const [tab, setTab] = useState<"requests" | "audit">("requests");
  const [logs, setLogs] = useState<LogRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);

  const load = useCallback(async () => {
    try {
      if (tab === "requests") {
        const query = statusFilter ? `&status=${statusFilter}` : "";
        const result = await api.get<{ logs: LogRow[] }>(`/admin/api/logs?limit=200${query}`);
        setLogs(result.logs);
      } else {
        const result = await api.get<{ audit: AuditRow[] }>("/admin/api/audit?limit=200");
        setAudit(result.audit);
      }
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load logs", "bad");
    } finally {
      setLoading(false);
    }
  }, [tab, statusFilter, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!auto) return;
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [auto, load]);

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="eyebrow">Observability</div>
          <h1>Logs</h1>
          <p>Request metadata with centralized redaction. Secrets are never written to logs.</p>
        </div>
        <div className="row">
          <label className="checkbox"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> auto-refresh</label>
          <Button onClick={() => void load()}>Refresh</Button>
        </div>
      </div>

      <div className="row">
        <Button variant={tab === "requests" ? "primary" : "ghost"} onClick={() => setTab("requests")}>Requests</Button>
        <Button variant={tab === "audit" ? "primary" : "ghost"} onClick={() => setTab("audit")}>Audit trail</Button>
        {tab === "requests" && (
          <select className="select" style={{ width: 170 }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All statuses</option>
            <option value="200">200 OK</option>
            <option value="401">401 Unauthorized</option>
            <option value="403">403 Forbidden</option>
            <option value="429">429 Rate limited</option>
            <option value="503">503 Unavailable</option>
          </select>
        )}
      </div>

      {loading ? (
        <div className="row"><Spinner /><span className="muted">Loading logs…</span></div>
      ) : tab === "requests" ? (
        logs.length === 0 ? <Empty title="No request logs">Requests appear here after clients start using the gateway.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Time</th><th>Request</th><th>Model</th><th>Upstream</th><th>Provider</th><th>Protocol</th><th>Status</th><th>Latency</th><th>Attempts</th></tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="muted nowrap">{formatDate(log.ts)}</td>
                    <td className="mono faint" title={log.request_id}>{log.request_id.slice(4, 16)}</td>
                    <td className="mono">{log.model ?? "—"}</td>
                    <td className="mono muted">{log.resolved_model ?? "—"}</td>
                    <td className="muted">{log.provider_id ?? "—"}</td>
                    <td className="muted">{log.protocol}{log.stream ? " · sse" : ""}</td>
                    <td><Badge tone={log.status < 400 ? "good" : log.status < 500 ? "warn" : "bad"}>{log.status}</Badge></td>
                    <td className="mono">{log.latency_ms} ms</td>
                    <td className="mono muted">{log.attempts}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : audit.length === 0 ? (
        <Empty title="No audit events" />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th></tr></thead>
            <tbody>
              {audit.map((row) => (
                <tr key={row.id}>
                  <td className="muted nowrap">{formatDate(row.ts)}</td>
                  <td className="mono">{row.actor}</td>
                  <td><Badge>{row.action}</Badge></td>
                  <td className="muted">{row.target ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
