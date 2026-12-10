import { useState } from "react";
import { api } from "../api";
import { Button, Field, Modal, Spinner, useToast } from "../ui";

export interface CatalogEntry {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  authKind: string;
  supportsOAuth: boolean;
  supportsModelDiscovery: boolean;
}

export function AddProviderModal({ catalog, onClose, onCreated }: {
  catalog: CatalogEntry[];
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const toast = useToast();
  const [catalogId, setCatalogId] = useState(catalog[0]?.id ?? "openai");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [protocol, setProtocol] = useState("openai");
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post("/admin/api/providers", {
        catalogId,
        ...(name ? { name } : {}),
        ...(catalogId === "custom" ? { protocol, baseUrl } : {}),
      });
      toast.push("Provider added", "good");
      await onCreated();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not add provider", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add provider" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Provider" hint="Pick a catalog provider, or custom for any compatible endpoint.">
          <select className="select" value={catalogId} onChange={(e) => setCatalogId(e.target.value)}>
            {catalog.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.name} · {entry.protocol}</option>
            ))}
            <option value="custom">Custom (OpenAI-compatible)</option>
          </select>
        </Field>
        {catalogId === "custom" && (
          <>
            <Field label="Name">
              <input className="input" required value={name} onChange={(e) => setName(e.target.value)} placeholder="My provider" />
            </Field>
            <Field label="Base URL" hint="HTTPS only. Loopback, private ranges and metadata endpoints are blocked.">
              <input className="input" required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
            </Field>
            <Field label="Protocol">
              <select className="select" value={protocol} onChange={(e) => setProtocol(e.target.value)}>
                <option value="openai">OpenAI-compatible</option>
                <option value="anthropic">Anthropic-compatible</option>
                <option value="gemini">Gemini-compatible</option>
              </select>
            </Field>
          </>
        )}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Add provider"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function AddAccountModal({ providerId, providerName, onClose, onCreated }: {
  providerId: string;
  providerName: string;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const toast = useToast();
  const [label, setLabel] = useState(`${providerName} account`);
  const [apiKey, setApiKey] = useState("");
  const [priority, setPriority] = useState("100");
  const [weight, setWeight] = useState("1");
  const [quotaTotal, setQuotaTotal] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api.post<{ id: string }>(`/admin/api/providers/${providerId}/accounts`, {
        label,
        priority: Number(priority),
        weight: Number(weight),
        ...(quotaTotal ? { quotaTotal: Number(quotaTotal) } : {}),
      });
      if (apiKey.trim()) {
        await api.post(`/admin/api/accounts/${result.id}/credential`, { apiKey: apiKey.trim() });
      }
      toast.push("Account added", "good");
      await onCreated();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not add account", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Add account · ${providerName}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Label">
          <input className="input" required value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <Field label="API key" hint="Encrypted with AES-256-GCM before it is written to D1.">
          <input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" />
        </Field>
        <div className="grid cols-2">
          <Field label="Priority" hint="Lower value is preferred by priority routing.">
            <input className="input" type="number" value={priority} onChange={(e) => setPriority(e.target.value)} />
          </Field>
          <Field label="Weight" hint="Used by weighted strategies.">
            <input className="input" type="number" value={weight} onChange={(e) => setWeight(e.target.value)} />
          </Field>
          <Field label="Quota total" hint="Tokens or credits; enables headroom/expiry strategies.">
            <input className="input" type="number" value={quotaTotal} onChange={(e) => setQuotaTotal(e.target.value)} />
          </Field>
        </div>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Add account"}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function SetCredentialModal({ accountId, title, onClose, onSaved }: {
  accountId: string;
  title: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <Modal title={`Credential · ${title}`} onClose={onClose}>
      <form
        className="stack"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            await api.post(`/admin/api/accounts/${accountId}/credential`, { apiKey });
            toast.push("Credential stored", "good");
            await onSaved();
          } catch (error) {
            toast.push(error instanceof Error ? error.message : "Could not store credential", "bad");
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="API key" hint="Replaces any existing key for this account.">
          <input className="input" type="password" required value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
        </Field>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Save credential"}</Button>
        </div>
      </form>
    </Modal>
  );
}
