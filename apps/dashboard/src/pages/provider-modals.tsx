import { useMemo, useState } from "react";
import { api } from "../api";
import { Badge, Button, Field, Icon, Modal, Spinner, useToast } from "../ui";

export interface CatalogEntry {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  authKind: string;
  category?: string;
  supportsOAuth: boolean;
  supportsModelDiscovery: boolean;
  requiresBaseUrlEdit?: boolean;
  note?: string | null;
  docsUrl?: string;
  modelCount?: number;
}

const CATEGORY_LABEL: Record<string, string> = {
  frontier: "Frontier labs",
  "fast-inference": "Fast inference",
  aggregator: "Aggregators",
  enterprise: "Enterprise clouds",
  regional: "Regional clouds",
  community: "Community",
};

export function AddProviderModal({ catalog, onClose, onCreated }: {
  catalog: CatalogEntry[];
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const toast = useToast();
  const [query, setQuery] = useState("");
  const [catalogId, setCatalogId] = useState(catalog[0]?.id ?? "openai");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [protocol, setProtocol] = useState("openai");
  const [busy, setBusy] = useState(false);

  const selected = catalog.find((entry) => entry.id === catalogId);
  const custom = catalogId === "custom";

  const grouped = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matches = catalog.filter(
      (entry) => !term || entry.name.toLowerCase().includes(term) || entry.id.includes(term) || (entry.category ?? "").includes(term),
    );
    const byCategory = new Map<string, CatalogEntry[]>();
    for (const entry of matches) {
      const key = entry.category ?? "community";
      byCategory.set(key, [...(byCategory.get(key) ?? []), entry]);
    }
    return [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [catalog, query]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const override = baseUrl.trim();
      await api.post("/admin/api/providers", {
        catalogId,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(custom
          ? { protocol, baseUrl: override }
          : override && override !== selected?.baseUrl
            ? { baseUrl: override }
            : {}),
      });
      toast.push("Provider added", "good");
      await onCreated();
      onClose();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not add provider", "bad");
    } finally {
      setBusy(false);
    }
  };

  const presetButton = (entry: CatalogEntry) => {
    const active = entry.id === catalogId;
    return (
      <button
        key={entry.id}
        type="button"
        role="radio"
        aria-checked={active}
        onClick={() => {
          setCatalogId(entry.id);
          setBaseUrl("");
        }}
        className="card tight"
        style={{
          textAlign: "left",
          cursor: "pointer",
          padding: "10px 12px",
          borderColor: active ? "var(--ink)" : "var(--border-subtle)",
          boxShadow: active ? "0 0 0 3px var(--accent-soft)" : "none",
          background: active ? "var(--surface-subtle)" : "var(--surface)",
        }}
      >
        <div className="row between" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}>{entry.name}</strong>
          {entry.requiresBaseUrlEdit && <Badge tone="warn">edit URL</Badge>}
        </div>
        <div className="faint" style={{ fontSize: 11, marginTop: 2 }}>
          {entry.protocol} · {entry.modelCount ? `${entry.modelCount} seeded` : "discovery"}
        </div>
      </button>
    );
  };

  return (
    <Modal title="Add provider" onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <Field label="Search presets">
              <div style={{ position: "relative" }}>
                <span style={{ position: "absolute", left: 10, top: 9, color: "var(--faint)" }}>
                  <Icon name="search" size={14} />
                </span>
                <input
                  className="input"
                  style={{ paddingLeft: 32 }}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="OpenAI, Groq, Qwen, enterprise…"
                />
              </div>
            </Field>
          </div>
          <Badge>{catalog.length} presets</Badge>
        </div>

        <div
          role="radiogroup"
          aria-label="Provider preset"
          style={{ display: "grid", gap: 12, maxHeight: "min(40dvh, 320px)", overflowY: "auto", paddingRight: 4 }}
        >
          {grouped.map(([category, entries]) => (
            <div key={category}>
              <div className="nav-group" style={{ padding: "0 0 6px" }}>{CATEGORY_LABEL[category] ?? category}</div>
              <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 8 }}>
                {entries.map(presetButton)}
              </div>
            </div>
          ))}
          <div>
            <div className="nav-group" style={{ padding: "0 0 6px" }}>Anything else</div>
            <button
              type="button"
              role="radio"
              aria-checked={custom}
              onClick={() => {
                setCatalogId("custom");
                setBaseUrl("");
              }}
              className="card tight"
              style={{
                textAlign: "left",
                cursor: "pointer",
                padding: "10px 12px",
                borderColor: custom ? "var(--ink)" : "var(--border-subtle)",
                boxShadow: custom ? "0 0 0 3px var(--accent-soft)" : "none",
              }}
            >
              <strong style={{ fontSize: 13 }}>Custom endpoint</strong>
              <div className="faint" style={{ fontSize: 11, marginTop: 2 }}>
                Any OpenAI, Anthropic or Gemini compatible API
              </div>
            </button>
          </div>
        </div>

        {selected?.note && <div className="inline-note">{selected.note}</div>}

        {custom ? (
          <>
            <Field label="Name">
              <input className="input" required value={name} onChange={(e) => setName(e.target.value)} placeholder="My provider" />
            </Field>
            <Field label="Base URL" hint="HTTPS only. Loopback, private ranges and metadata endpoints are blocked.">
              <input
                className="input"
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
              />
            </Field>
            <Field label="Protocol">
              <select className="select" value={protocol} onChange={(e) => setProtocol(e.target.value)}>
                <option value="openai">OpenAI-compatible</option>
                <option value="anthropic">Anthropic-compatible</option>
                <option value="gemini">Gemini-compatible</option>
              </select>
            </Field>
          </>
        ) : (
          <Field
            label="Base URL"
            hint={
              selected?.requiresBaseUrlEdit
                ? "This preset needs your own resource name, project or region before it will work."
                : "Pre-filled from the preset. Change it for gateways, proxies or regional endpoints."
            }
          >
            <input
              className="input"
              value={baseUrl || selected?.baseUrl || ""}
              onChange={(e) => setBaseUrl(e.target.value)}
              spellCheck={false}
            />
          </Field>
        )}

        <div className="row right">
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
      onClose();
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
          <input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" autoComplete="off" />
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
        <div className="row right">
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
            onClose();
          } catch (error) {
            toast.push(error instanceof Error ? error.message : "Could not store credential", "bad");
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="API key" hint="Replaces any existing key for this account.">
          <input className="input" type="password" required value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
        </Field>
        <div className="row right">
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Save credential"}</Button>
        </div>
      </form>
    </Modal>
  );
}
