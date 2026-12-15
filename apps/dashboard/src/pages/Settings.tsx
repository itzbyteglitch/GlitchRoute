import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Field, Modal, PageHeader, Spinner, useToast } from "../ui";

interface SettingsData {
  settings: {
    defaultStrategy: string;
    usageRetentionDays: number;
    logRetentionDays: number;
    auditRetentionDays: number;
    publicBaseUrl: string | null;
    cacheEnabled: boolean;
    cacheTtlSeconds: number;
    guardrailMode: "off" | "redact" | "block";
    dailyBudgetUsd: number;
    budgetHardStop: boolean;
    budgetAlertWebhook: string | null;
    probesEnabled: boolean;
    semanticRouting: boolean;
    failoverMaxAttempts: number;
    failoverDeadlineMs: number;
    failoverBackoffMs: number;
  };
  system: Record<string, unknown>;
}

export default function Settings({ onStatusChange }: { onStatusChange: () => Promise<void> }) {
  const toast = useToast();
  const [data, setData] = useState<SettingsData | null>(null);
  const [usageDays, setUsageDays] = useState("30");
  const [logDays, setLogDays] = useState("14");
  const [auditDays, setAuditDays] = useState("10");
  const [baseUrl, setBaseUrl] = useState("");
  const [cacheEnabled, setCacheEnabled] = useState(true);
  const [cacheTtl, setCacheTtl] = useState("900");
  const [guardrailMode, setGuardrailMode] = useState<"off" | "redact" | "block">("off");
  const [dailyBudget, setDailyBudget] = useState("0");
  const [budgetHardStop, setBudgetHardStop] = useState(false);
  const [budgetWebhook, setBudgetWebhook] = useState("");
  const [probesEnabled, setProbesEnabled] = useState(true);
  const [semanticRouting, setSemanticRouting] = useState(true);
  const [failoverAttempts, setFailoverAttempts] = useState("4");
  const [failoverDeadline, setFailoverDeadline] = useState("20000");
  const [failoverBackoff, setFailoverBackoff] = useState("500");
  const [purging, setPurging] = useState(false);
  const [snapshots, setSnapshots] = useState<Array<{ key: string; size: number; uploaded: string }>>([]);
  const [r2Available, setR2Available] = useState(false);
  const [snapshotBusy, setSnapshotBusy] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmPrune, setConfirmPrune] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.get<SettingsData>("/admin/api/settings");
      setData(result);
      setUsageDays(String(result.settings.usageRetentionDays));
      setLogDays(String(result.settings.logRetentionDays));
      setAuditDays(String(result.settings.auditRetentionDays));
      setBaseUrl(result.settings.publicBaseUrl ?? "");
      setCacheEnabled(result.settings.cacheEnabled);
      setCacheTtl(String(result.settings.cacheTtlSeconds));
      setGuardrailMode(result.settings.guardrailMode);
      setDailyBudget(String(result.settings.dailyBudgetUsd));
      setBudgetHardStop(result.settings.budgetHardStop);
      setBudgetWebhook(result.settings.budgetAlertWebhook ?? "");
      setProbesEnabled(result.settings.probesEnabled);
      setSemanticRouting(result.settings.semanticRouting);
      setFailoverAttempts(String(result.settings.failoverMaxAttempts));
      setFailoverDeadline(String(result.settings.failoverDeadlineMs));
      setFailoverBackoff(String(result.settings.failoverBackoffMs));
      const backups = await api.get<{ available: boolean; snapshots: Array<{ key: string; size: number; uploaded: string }> }>(
        "/admin/api/backups",
      );
      setR2Available(backups.available);
      setSnapshots(backups.snapshots);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load settings", "bad");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty =
    usageDays !== String(data?.settings.usageRetentionDays ?? "") ||
    logDays !== String(data?.settings.logRetentionDays ?? "") ||
    auditDays !== String(data?.settings.auditRetentionDays ?? "") ||
    baseUrl !== (data?.settings.publicBaseUrl ?? "") ||
    cacheEnabled !== data?.settings.cacheEnabled ||
    cacheTtl !== String(data?.settings.cacheTtlSeconds ?? "") ||
    guardrailMode !== data?.settings.guardrailMode ||
    dailyBudget !== String(data?.settings.dailyBudgetUsd ?? 0) ||
    budgetHardStop !== data?.settings.budgetHardStop ||
    budgetWebhook !== (data?.settings.budgetAlertWebhook ?? "") ||
    probesEnabled !== data?.settings.probesEnabled ||
    semanticRouting !== data?.settings.semanticRouting ||
    failoverAttempts !== String(data?.settings.failoverMaxAttempts ?? 0) ||
    failoverDeadline !== String(data?.settings.failoverDeadlineMs ?? 20000) ||
    failoverBackoff !== String(data?.settings.failoverBackoffMs ?? 500);

  const save = async (event?: React.FormEvent) => {
    event?.preventDefault();
    setBusy(true);
    try {
      await api.patch("/admin/api/settings", {
        usageRetentionDays: Number(usageDays),
        logRetentionDays: Number(logDays),
        auditRetentionDays: Number(auditDays),
        cacheEnabled,
        cacheTtlSeconds: Number(cacheTtl),
        guardrailMode,
        dailyBudgetUsd: Number(dailyBudget),
        budgetHardStop,
        budgetAlertWebhook: budgetWebhook,
        probesEnabled,
        semanticRouting,
        failoverMaxAttempts: Number(failoverAttempts),
        failoverDeadlineMs: Number(failoverDeadline),
        failoverBackoffMs: Number(failoverBackoff),
        ...(baseUrl ? { publicBaseUrl: baseUrl } : {}),
      });
      toast.push("Settings saved", "good");
      await load();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not save settings", "bad");
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <div className="row"><Spinner /><span className="muted">Loading settings…</span></div>;

  return (
    <div className="stack">
      <PageHeader
        title="Settings"
        description="Retention, gateway URLs, guardrails and backups. Every value lives in D1 and takes effect on the next request."
        actions={
          <div className="row">
            <span className="faint" style={{ fontSize: 12 }}>{dirty ? "Unsaved changes" : "All changes saved"}</span>
            <Button variant="primary" onClick={() => void save()} disabled={busy || !dirty}>
              {busy ? <Spinner /> : "Save changes"}
            </Button>
          </div>
        }
      />

      <div className="grid cols-2">
        <Card title="Gateway" subtitle="Public base URL is used for OAuth redirects.">
          <form className="stack" onSubmit={save}>
            <Field label="Public base URL" hint="Example: https://glitchroute.example.com">
              <input className="input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://YOUR_GLITCHROUTE_DOMAIN" />
            </Field>
            <div className="grid cols-2">
              <Field label="Usage retention (days)">
                <input className="input" type="number" min={1} value={usageDays} onChange={(e) => setUsageDays(e.target.value)} />
              </Field>
              <Field label="Log retention (days)">
                <input className="input" type="number" min={1} value={logDays} onChange={(e) => setLogDays(e.target.value)} />
              </Field>
              <Field label="Audit retention (days)" hint="Sign-in and admin events. 1–30, default 10.">
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={30}
                  value={auditDays}
                  onChange={(e) => setAuditDays(e.target.value)}
                />
              </Field>
            </div>
            <div className="divider" />
            <div className="row between" style={{ gap: 12 }}>
              <label className="row" style={{ gap: 10, alignItems: "flex-start", flexWrap: "nowrap", flex: "1 1 280px", minWidth: 0 }}>
                <input
                  type="checkbox"
                  checked={cacheEnabled}
                  onChange={(e) => setCacheEnabled(e.target.checked)}
                  aria-label="Enable response cache"
                  style={{ marginTop: 3 }}
                />
                <span style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>Response cache</strong>
                  <p className="muted" style={{ margin: "2px 0 0", fontSize: 12 }}>
                    Serve byte-identical non-streaming prompts from KV instead of paying upstream twice.
                  </p>
                </span>
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={purging}
                onClick={async () => {
                  setPurging(true);
                  try {
                    const result = await api.del<{ purged: number }>("/admin/api/cache");
                    toast.push(`Purged ${result.purged} cached response(s)`, "good");
                  } catch (error) {
                    toast.push(error instanceof Error ? error.message : "Purge failed", "bad");
                  } finally {
                    setPurging(false);
                  }
                }}
              >
                {purging ? "Purging…" : "Purge cache"}
              </Button>
            </div>
            <Field label="Cache TTL (seconds)" hint="30 – 86400">
              <input className="input" type="number" min={30} max={86400} value={cacheTtl} onChange={(e) => setCacheTtl(e.target.value)} />
            </Field>
          </form>
        </Card>

        <Card title="System" subtitle="Runtime configuration detected from bindings and secrets.">
          <div className="stack" style={{ gap: 10 }}>
            {Object.entries(data.system).map(([key, value]) => (
              <div key={key} className="row between">
                <span className="muted mono" style={{ fontSize: 12 }}>{key}</span>
                {typeof value === "boolean" ? (
                  <Badge tone={value ? "good" : "bad"}>{value ? "configured" : "missing"}</Badge>
                ) : (
                  <span className="mono">{String(value)}</span>
                )}
              </div>
            ))}
            <div className="divider" />
            <div className="row between">
              <span className="muted mono" style={{ fontSize: 12 }}>default strategy</span>
              <Badge tone="info">{data.settings.defaultStrategy}</Badge>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid cols-2">
        <Card title="Guardrails" subtitle="Scanned on every prompt, before it leaves the gateway.">
          <div className="stack">
            <Field label="Mode" hint="Block rejects prompts containing live secrets; redact masks personal data and secrets in place.">
              <select className="input" value={guardrailMode} onChange={(e) => setGuardrailMode(e.target.value as typeof guardrailMode)}>
                <option value="off">Off — no scanning</option>
                <option value="redact">Redact — mask matches before forwarding</option>
                <option value="block">Block — reject prompts with secrets</option>
              </select>
            </Field>
            <p className="muted" style={{ fontSize: 12, margin: 0 }}>
              Detects emails, phone numbers, card numbers (Luhn-checked), SSNs, JWTs, cloud keys and private key blocks.
              Matches are reported on the response as <code className="mono">x-glitchroute-guardrails</code>.
            </p>
          </div>
        </Card>

        <Card
          title="Failover"
          subtitle="How far a single request may travel before it gives up, and how long it waits between providers."
        >
          <div className="stack">
            <div className="grid cols-3">
              <Field label="Max attempts" hint="Upstream calls per request, 0 = try every candidate">
                <input className="input" type="number" min={0} max={32} value={failoverAttempts} onChange={(e) => setFailoverAttempts(e.target.value)} />
              </Field>
              <Field label="Deadline (ms)" hint="No new attempt starts after this">
                <input className="input" type="number" min={1000} max={120000} step={1000} value={failoverDeadline} onChange={(e) => setFailoverDeadline(e.target.value)} />
              </Field>
              <Field label="Backoff (ms)" hint="Pause between attempts, 0-5000">
                <input className="input" type="number" min={0} max={5000} step={50} value={failoverBackoff} onChange={(e) => setFailoverBackoff(e.target.value)} />
              </Field>
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              Failover is per model on an account, so one provider with six models offers six chances.
              Leave attempts at 0 to walk every eligible candidate once; the deadline is the hard stop.
              A request never spends more attempts than it has candidates, so a model with one candidate
              fails once instead of retrying itself.
            </p>
          </div>
        </Card>

        <Card title="Budget and probes" subtitle="A ceiling on daily spend, and a five-minute health probe per account.">
          <div className="stack">
            <div className="grid cols-2">
              <Field label="Daily budget (USD)" hint="0 disables the ceiling">
                <input className="input" type="number" min={0} step="0.01" value={dailyBudget} onChange={(e) => setDailyBudget(e.target.value)} />
              </Field>
              <Field label="Alert webhook" hint="HTTPS endpoint notified at 80% and 100%">
                <input className="input" value={budgetWebhook} onChange={(e) => setBudgetWebhook(e.target.value)} placeholder="https://hooks.example.com/budget" />
              </Field>
            </div>
            <label className="row between" style={{ gap: 12 }}>
              <span>
                <strong style={{ fontSize: 13 }}>Hard stop at the ceiling</strong>
                <p className="muted" style={{ margin: "2px 0 0", fontSize: 12 }}>Reject new requests once the daily budget is spent.</p>
              </span>
              <input type="checkbox" checked={budgetHardStop} onChange={(e) => setBudgetHardStop(e.target.checked)} aria-label="Hard stop at the daily budget" />
            </label>
            <div className="divider" />
            <label className="row between" style={{ gap: 12 }}>
              <span>
                <strong style={{ fontSize: 13 }}>Active health probes</strong>
                <p className="muted" style={{ margin: "2px 0 0", fontSize: 12 }}>Credential-checked model list call every five minutes; failures cool the account.</p>
              </span>
              <input type="checkbox" checked={probesEnabled} onChange={(e) => setProbesEnabled(e.target.checked)} aria-label="Enable active health probes" />
            </label>
            <label className="row between" style={{ gap: 12 }}>
              <span>
                <strong style={{ fontSize: 13 }}>Semantic routing</strong>
                <p className="muted" style={{ margin: "2px 0 0", fontSize: 12 }}>Embed the prompt with Workers AI and let the detected intent add capability requirements.</p>
              </span>
              <input type="checkbox" checked={semanticRouting} onChange={(e) => setSemanticRouting(e.target.checked)} aria-label="Enable semantic routing" />
            </label>
          </div>
        </Card>
      </div>

      <div className="grid cols-2">
        <Card title="Change password" subtitle="Rotates the administrator password and revokes all sessions.">
          <form
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault();
              try {
                await api.post("/admin/api/auth/password", { currentPassword, newPassword });
                toast.push("Password changed. Sign in again.", "good");
                setCurrentPassword("");
                setNewPassword("");
                await onStatusChange();
              } catch (error) {
                toast.push(error instanceof Error ? error.message : "Could not change password", "bad");
              }
            }}
          >
            <Field label="Current password">
              <input className="input" type="password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
            </Field>
            <Field label="New password" hint="Minimum 12 characters.">
              <input className="input" type="password" required minLength={12} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
            </Field>
            <div className="row right">
              <Button type="submit">Update password</Button>
            </div>
          </form>
        </Card>

        <Card
          title="Backups and maintenance"
          subtitle={
            r2Available
              ? "Snapshots are stored in R2; exports download directly."
              : "Exports download directly. Enable R2 on the account to keep dated snapshots."
          }
        >
          <div className="stack">
            <div className="row">
              <Button
                disabled={!r2Available || snapshotBusy}
                onClick={async () => {
                  setSnapshotBusy(true);
                  try {
                    await api.post("/admin/api/backups", { reason: "manual" });
                    toast.push("Snapshot stored in R2", "good");
                    await load();
                  } catch (error) {
                    toast.push(error instanceof Error ? error.message : "Snapshot failed", "bad");
                  } finally {
                    setSnapshotBusy(false);
                  }
                }}
              >
                {snapshotBusy ? "Snapshotting…" : "Snapshot to R2"}
              </Button>
              <span className="muted" style={{ fontSize: 12 }}>
                {r2Available ? `${snapshots.length} snapshot(s)` : "R2 not enabled on this account"}
              </span>
            </div>
            {snapshots.length > 0 && (
              <div className="stack" style={{ gap: 6 }}>
                {snapshots.slice(0, 5).map((snapshot) => (
                  <div key={snapshot.key} className="row between">
                    <span className="mono" style={{ fontSize: 11 }}>
                      {snapshot.key.replace("snapshots/", "")}
                    </span>
                    <div className="row" style={{ gap: 8 }}>
                      <span className="muted" style={{ fontSize: 11 }}>{Math.round(snapshot.size / 1024)} KB</span>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          window.location.href = `/admin/api/backups/${encodeURIComponent(snapshot.key)}`;
                        }}
                      >
                        Download
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="row">
              <Button onClick={() => { window.location.href = "/admin/api/backup/export"; }}>
                Download configuration export
              </Button>
            </div>
            <div className="row">
              <Button variant="danger" onClick={() => setConfirmPrune(true)}>
                Prune old telemetry now
              </Button>
            </div>
            <p className="inline-note">
              Exports contain configuration and hashed key metadata. Provider credentials remain encrypted with the Worker secret,
              so restore them with the same ENCRYPTION_KEY.
            </p>
            <p className="inline-note">
              Pruning deletes usage summaries and request logs older than the <strong>saved</strong> retention windows
              ({data.settings.usageRetentionDays} / {data.settings.logRetentionDays} days) and audit events older than{" "}
              {data.settings.auditRetentionDays} days. Save changes first to use new values.
            </p>
          </div>
        </Card>
      </div>

      {confirmPrune && (
        <Modal title="Prune old telemetry?" onClose={() => setConfirmPrune(false)}>
          <div className="stack">
            <p className="muted" style={{ fontSize: 13 }}>
              This permanently deletes usage summaries older than{" "}
              <strong>{data.settings.usageRetentionDays} days</strong> and request logs older than{" "}
              <strong>{data.settings.logRetentionDays} days</strong>, plus audit events older than{" "}
              <strong>{data.settings.auditRetentionDays} days</strong>. It cannot be undone.
            </p>
            <div className="row right">
              <Button onClick={() => setConfirmPrune(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={async () => {
                  setConfirmPrune(false);
                  try {
                    const result = await api.post<{ usageDays: number; logDays: number; auditDays: number }>(
                      "/admin/api/maintenance/prune",
                      {
                        usageRetentionDays: data.settings.usageRetentionDays,
                        logRetentionDays: data.settings.logRetentionDays,
                        auditRetentionDays: data.settings.auditRetentionDays,
                      },
                    );
                    toast.push(
                      `Pruned data older than ${result.usageDays}/${result.logDays}/${result.auditDays} days`,
                      "good",
                    );
                  } catch (error) {
                    toast.push(error instanceof Error ? error.message : "Prune failed", "bad");
                  }
                }}
              >
                Delete old data
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
