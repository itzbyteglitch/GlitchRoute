import { useCallback, useEffect, useState } from "react";
import { api, formatDate, timeAgo } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Modal, Spinner, useToast } from "../ui";

interface KeyPolicy {
  allowed_models: string[] | null;
  max_requests_per_minute: number | null;
  max_requests_per_day: number | null;
  max_tokens_per_day: number | null;
  max_concurrent: number | null;
}

interface ApiKey {
  id: string;
  name: string;
  masked: string;
  enabled: boolean;
  revokedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  policy: KeyPolicy;
  usage: { requests: number; tokens: number };
}

export default function ApiKeys() {
  const toast = useToast();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [rotating, setRotating] = useState<ApiKey | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ keys: ApiKey[] }>("/admin/api/api-keys");
      setKeys(result.keys);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load keys", "bad");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>, message: string) => {
    try {
      await fn();
      toast.push(message, "good");
      await load();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Operation failed", "bad");
    }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>API Keys</h1>
          <p>Client keys use the <span className="mono">sk_gr_</span> prefix. Only a SHA-256 hash is stored — the full key is shown once.</p>
        </div>
        <Button variant="primary" onClick={() => setCreating(true)}>Create key</Button>
      </div>

      <Card title="Client keys" subtitle={`${keys.filter((k) => k.enabled && !k.revokedAt).length} active`}>
        {loading ? (
          <div className="row"><Spinner /><span className="muted">Loading keys…</span></div>
        ) : keys.length === 0 ? (
          <Empty title="No API keys yet" action={<Button variant="primary" onClick={() => setCreating(true)}>Create your first key</Button>}>
            Create a key, then point any OpenAI-compatible client at <span className="mono">/v1</span>.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th scope="col">Name</th><th scope="col">Key</th><th scope="col">Status</th><th scope="col">Requests</th><th scope="col">Last used</th><th scope="col">Expires</th><th scope="col" className="right">Actions</th></tr>
              </thead>
              <tbody>
                {keys.map((key) => {
                  const revoked = Boolean(key.revokedAt);
                  return (
                    <tr key={key.id}>
                      <td>
                        <div className="nowrap">{key.name}</div>
                        <div className="faint mono nowrap" style={{ fontSize: 11 }}>{key.id.slice(0, 8)}</div>
                      </td>
                      <td className="mono muted" data-label="Key">{key.masked}</td>
                      <td>
                        {revoked ? <Badge tone="bad">revoked</Badge> : key.enabled ? <Badge tone="good">active</Badge> : <Badge tone="warn">disabled</Badge>}
                      </td>
                      <td className="mono" data-label="Requests">{key.usage.requests}</td>
                      <td className="muted nowrap" data-label="Last used">{timeAgo(key.lastUsedAt)}</td>
                      <td className="muted nowrap" data-label="Expires">{key.expiresAt ? formatDate(key.expiresAt) : "never"}</td>
                      <td className="right">
                        <div className="row" style={{ justifyContent: "flex-end" }}>
                          <Button size="sm" variant="ghost" onClick={() => setRotating(key)}>Rotate</Button>
                          {!revoked && (
                            <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/admin/api/api-keys/${key.id}`, { enabled: !key.enabled }), "Key updated")}>
                              {key.enabled ? "Disable" : "Enable"}
                            </Button>
                          )}
                          <Button size="sm" variant="danger" onClick={() => setRevoking(key)}>Delete</Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {creating && (
        <CreateKeyModal
          onClose={() => setCreating(false)}
          onCreated={async (key) => {
            setCreating(false);
            setCreated(key);
            await load();
          }}
        />
      )}

      {created && (
        <Modal title="API key created" onClose={() => setCreated(null)}>
          <p className="muted" style={{ marginBottom: 12 }}>
            Copy this key now. GlitchRoute stores only its hash, so it cannot be shown again.
          </p>
          <div className="code-block"><code>{created}</code></div>
          <div className="row" style={{ marginTop: 14, justifyContent: "flex-end" }}>
            <Button onClick={() => { void navigator.clipboard.writeText(created); toast.push("Key copied", "good"); }}>Copy</Button>
            <Button variant="primary" onClick={() => setCreated(null)}>Done</Button>
          </div>
        </Modal>
      )}

      {rotating && (
        <Confirm
          title={`Rotate ${rotating.name}?`}
          message="The current key is revoked immediately and a new key is issued. Update your clients with the new key."
          confirmLabel="Rotate key"
          onClose={() => setRotating(null)}
          onConfirm={async () => {
            try {
              const result = await api.post<{ key: string }>(`/admin/api/api-keys/${rotating.id}/rotate`, {});
              setCreated(result.key);
              toast.push("Key rotated", "good");
              await load();
            } catch (error) {
              toast.push(error instanceof Error ? error.message : "Rotation failed", "bad");
            }
          }}
        />
      )}

      {revoking && (
        <Confirm
          danger
          title={`Delete ${revoking.name}?`}
          message="This permanently deletes the key record. Requests using it will be rejected immediately."
          confirmLabel="Delete key"
          onClose={() => setRevoking(null)}
          onConfirm={() => act(() => api.del(`/admin/api/api-keys/${revoking.id}`), "Key deleted")}
        />
      )}
    </div>
  );
}

function CreateKeyModal({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [perMinute, setPerMinute] = useState("");
  const [perDay, setPerDay] = useState("");
  const [tokensPerDay, setTokensPerDay] = useState("");
  const [maxConcurrent, setMaxConcurrent] = useState("");
  const [allowedModels, setAllowedModels] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const body: Record<string, unknown> = { name };
      if (expiresInDays) body.expiresInDays = Number(expiresInDays);
      if (perMinute) body.maxRequestsPerMinute = Number(perMinute);
      if (perDay) body.maxRequestsPerDay = Number(perDay);
      if (tokensPerDay) body.maxTokensPerDay = Number(tokensPerDay);
      if (maxConcurrent) body.maxConcurrent = Number(maxConcurrent);
      if (allowedModels.trim()) body.allowedModels = allowedModels.split(",").map((v) => v.trim()).filter(Boolean);
      const result = await api.post<{ key: string }>("/admin/api/api-keys", body);
      await onCreated(result.key);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not create key", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create API key" onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <Field label="Name" hint="Visible only in the dashboard.">
          <input className="input" required value={name} onChange={(e) => setName(e.target.value)} placeholder="Production client" />
        </Field>
        <div className="grid cols-2">
          <Field label="Expires in (days)" hint="Leave empty for no expiry.">
            <input className="input" type="number" min={1} value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)} />
          </Field>
          <Field label="Max concurrent requests" hint="Enforced atomically by Durable Objects.">
            <input className="input" type="number" min={1} value={maxConcurrent} onChange={(e) => setMaxConcurrent(e.target.value)} />
          </Field>
          <Field label="Requests / minute">
            <input className="input" type="number" min={1} value={perMinute} onChange={(e) => setPerMinute(e.target.value)} />
          </Field>
          <Field label="Requests / day">
            <input className="input" type="number" min={1} value={perDay} onChange={(e) => setPerDay(e.target.value)} />
          </Field>
          <Field label="Tokens / day">
            <input className="input" type="number" min={1} value={tokensPerDay} onChange={(e) => setTokensPerDay(e.target.value)} />
          </Field>
          <Field label="Allowed models" hint="Comma separated. Empty means every enabled model and combo.">
            <input className="input" value={allowedModels} onChange={(e) => setAllowedModels(e.target.value)} placeholder="auto, gpt-4o" />
          </Field>
        </div>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Create key"}</Button>
        </div>
      </form>
    </Modal>
  );
}
