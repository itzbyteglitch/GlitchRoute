import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Field, Modal, Spinner, useToast } from "../ui";

interface SettingsData {
  settings: {
    defaultStrategy: string;
    usageRetentionDays: number;
    logRetentionDays: number;
    publicBaseUrl: string | null;
  };
  system: Record<string, unknown>;
}

export default function Settings({ onStatusChange }: { onStatusChange: () => Promise<void> }) {
  const toast = useToast();
  const [data, setData] = useState<SettingsData | null>(null);
  const [usageDays, setUsageDays] = useState("30");
  const [logDays, setLogDays] = useState("14");
  const [baseUrl, setBaseUrl] = useState("");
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
      setBaseUrl(result.settings.publicBaseUrl ?? "");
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
    baseUrl !== (data?.settings.publicBaseUrl ?? "");

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.patch("/admin/api/settings", {
        usageRetentionDays: Number(usageDays),
        logRetentionDays: Number(logDays),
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
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Retention, gateway URLs, credentials and backups. All configuration lives in D1.</p>
        </div>
      </div>

      <div className="grid cols-2">
        <Card title="Gateway" subtitle="Public base URL is used for OAuth redirects.">
          <form className="stack" onSubmit={save}>
            <Field label="Public base URL" hint="Example: https://glitchroute.example.com">
              <input className="input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://your-worker.workers.dev" />
            </Field>
            <div className="grid cols-2">
              <Field label="Usage retention (days)">
                <input className="input" type="number" min={1} value={usageDays} onChange={(e) => setUsageDays(e.target.value)} />
              </Field>
              <Field label="Log retention (days)">
                <input className="input" type="number" min={1} value={logDays} onChange={(e) => setLogDays(e.target.value)} />
              </Field>
            </div>
            <div className="row right">
              <Button variant="primary" type="submit" disabled={busy || !dirty}>
                {busy ? <Spinner /> : dirty ? "Save changes" : "All changes saved"}
              </Button>
            </div>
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

        <Card title="Backups and maintenance" subtitle="Exports download directly — no object storage is required.">
          <div className="stack">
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
              ({data.settings.usageRetentionDays} / {data.settings.logRetentionDays} days). Save changes first to use new values.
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
              <strong>{data.settings.logRetentionDays} days</strong>. It cannot be undone.
            </p>
            <div className="row right">
              <Button onClick={() => setConfirmPrune(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={async () => {
                  setConfirmPrune(false);
                  try {
                    const result = await api.post<{ usageDays: number; logDays: number }>("/admin/api/maintenance/prune", {
                      usageRetentionDays: data.settings.usageRetentionDays,
                      logRetentionDays: data.settings.logRetentionDays,
                    });
                    toast.push(`Pruned data older than ${result.usageDays}/${result.logDays} days`, "good");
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
