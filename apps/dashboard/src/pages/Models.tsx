import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Icon, Modal, Spinner, useToast } from "../ui";
import { FreeBadge } from "../free-badge";

interface Model {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string;
  capabilities: Record<string, boolean>;
  contextTokens: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  enabled: boolean;
  source: string;
  freeTier: boolean | null;
  freeConfidence: string;
  freeReason: string | null;
  pricingKnown: boolean;
}

interface Provider { id: string; name: string }
interface Alias { id: string; alias: string; targetModel: string }

const CAPS = ["chat", "streaming", "tools", "structuredOutput", "vision", "audioInput", "audioOutput", "embeddings", "imageGeneration"];

export default function Models() {
  const toast = useToast();
  const [models, setModels] = useState<Model[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [builtIn, setBuiltIn] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [capFilter, setCapFilter] = useState("");
  const [priceFilter, setPriceFilter] = useState("all");
  const [sort, setSort] = useState<{ key: "modelId" | "contextTokens" | "inputCostPerMTok"; dir: 1 | -1 }>({ key: "modelId", dir: 1 });
  const [visibleCount, setVisibleCount] = useState(25);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Model | null>(null);
  const [deleting, setDeleting] = useState<Model | null>(null);
  const [aliasName, setAliasName] = useState("");
  const [aliasTarget, setAliasTarget] = useState("");

  const load = useCallback(async () => {
    try {
      const [modelResult, providerResult, aliasResult] = await Promise.all([
        api.get<{ models: Model[] }>("/admin/api/models"),
        api.get<{ providers: Provider[] }>("/admin/api/providers"),
        api.get<{ aliases: Alias[]; builtInAliases: string[] }>("/admin/api/aliases"),
      ]);
      setModels(modelResult.models);
      setProviders(providerResult.providers);
      setAliases(aliasResult.aliases);
      setBuiltIn(aliasResult.builtInAliases);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load models", "bad");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const term = filter.trim().toLowerCase();
    const rows = models.filter((m) => {
      const matchesTerm =
        !term ||
        m.modelId.toLowerCase().includes(term) ||
        m.displayName.toLowerCase().includes(term) ||
        m.providerId.toLowerCase().includes(term);
      const matchesPrice =
        priceFilter === "all" ||
        (priceFilter === "free" && m.freeTier === true) ||
        (priceFilter === "paid" && m.freeTier === false) ||
        (priceFilter === "unknown" && m.freeTier === null);
      return matchesTerm && matchesPrice && (!capFilter || m.capabilities[capFilter]);
    });
    return [...rows].sort((a, b) => {
      const left = a[sort.key];
      const right = b[sort.key];
      if (typeof left === "number" && typeof right === "number") return (left - right) * sort.dir;
      return String(left).localeCompare(String(right)) * sort.dir;
    });
  }, [models, filter, capFilter, priceFilter, sort]);

  const toggleSort = (key: "modelId" | "contextTokens" | "inputCostPerMTok") =>
    setSort((current) => ({ key, dir: current.key === key && current.dir === 1 ? -1 : 1 }));

  const sortMark = (key: "modelId" | "contextTokens" | "inputCostPerMTok") =>
    sort.key === key ? (sort.dir === 1 ? " ↑" : " ↓") : "";

  const visible = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);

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
          <h1>Models</h1>
          <p>Registered upstream models, capability flags and context windows. Capabilities drive candidate filtering at routing time.</p>
        </div>
        <div className="row">
          <Button
            variant="ghost"
            title="Recompute free-tier evidence from stored pricing and provider metadata"
            onClick={() => act(() => api.post("/admin/api/models/reclassify"), "Free-tier classification refreshed")}
          >
            Reclassify free tiers
          </Button>
          <Button variant="primary" onClick={() => setAdding(true)} disabled={providers.length === 0}>Add model</Button>
        </div>
      </div>

      <Card
        title="Model registry"
        subtitle={`${models.length} models across ${providers.length} provider${providers.length === 1 ? "" : "s"}`}
        actions={
          <div className="row wrap">
            <select className="select" style={{ width: 150 }} value={priceFilter} onChange={(e) => { setPriceFilter(e.target.value); setVisibleCount(25); }} aria-label="Filter by price class">
              <option value="all">All prices</option>
              <option value="free">Free only</option>
              <option value="paid">Paid only</option>
              <option value="unknown">Unknown price</option>
            </select>
            <select className="select" style={{ width: 170 }} value={capFilter} aria-label="Filter by capability" onChange={(e) => { setCapFilter(e.target.value); setVisibleCount(25); }}>
              <option value="">All capabilities</option>
              {CAPS.map((cap) => <option key={cap} value={cap}>{cap}</option>)}
            </select>
            <input
              className="input"
              style={{ width: 220 }}
              placeholder="Filter by model or provider"
              aria-label="Filter models"
              value={filter}
              onChange={(e) => { setFilter(e.target.value); setVisibleCount(25); }}
            />
          </div>
        }
      >
        {loading ? (
          <div className="row"><Spinner /><span className="muted">Loading models…</span></div>
        ) : filtered.length === 0 ? (
          <Empty title="No models">Add a provider (seed models appear automatically) or register a model manually.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table-tight">
              <thead>
                <tr>
                  <th scope="col"><button type="button" className="th-sort" onClick={() => toggleSort("modelId")}>Model{sortMark("modelId")}</button></th>
                  <th scope="col">Provider</th>
                  <th scope="col"><button type="button" className="th-sort" onClick={() => toggleSort("contextTokens")}>Context{sortMark("contextTokens")}</button></th>
                  <th scope="col"><button type="button" className="th-sort" onClick={() => toggleSort("inputCostPerMTok")}>Cost / 1M{sortMark("inputCostPerMTok")}</button></th>
                  <th scope="col">Free</th>
                  <th scope="col">Capabilities</th>
                  <th scope="col" className="right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((model) => (
                  <tr key={model.id}>
                    <td data-label="Model">
                      <div className="mono nowrap cell-truncate" title={model.modelId}>{model.modelId}</div>
                      {model.displayName && model.displayName !== model.modelId && (
                        <div className="faint" style={{ fontSize: 11 }}>{model.displayName}</div>
                      )}
                      {!model.enabled && <div className="faint" style={{ fontSize: 11 }}>disabled</div>}
                    </td>
                    <td className="muted" data-label="Provider">{providers.find((p) => p.id === model.providerId)?.name ?? model.providerId}</td>
                    <td className="mono" data-label="Context">{model.contextTokens.toLocaleString()}</td>
                    <td className="mono muted nowrap" data-label="Cost / 1M">
                      {model.pricingKnown
                        ? `$${model.inputCostPerMTok.toFixed(2)} / $${model.outputCostPerMTok.toFixed(2)}`
                        : "not published"}
                    </td>
                    <td data-label="Free">
                      <div className="row" style={{ gap: 6 }}>
                        <FreeBadge model={model} />
                        <button
                          type="button"
                          className="mini-action"
                          title={model.freeTier === true ? "Override: mark this model as paid" : "Override: mark this model as free"}
                          aria-label={model.freeTier === true ? `Mark ${model.modelId} as paid` : `Mark ${model.modelId} as free`}
                          onClick={() =>
                            act(
                              () => api.patch(`/admin/api/models/${model.id}`, { freeTier: model.freeTier === true ? false : true }),
                              "Free-tier classification overridden",
                            )
                          }
                        >
                          {model.freeTier === true ? "→ paid" : "→ free"}
                        </button>
                      </div>
                    </td>
                    <td data-label="Capabilities">
                      <div className="row wrap" style={{ gap: 4 }}>
                        {CAPS.filter((cap) => model.capabilities[cap]).map((cap) => <Badge key={cap} className="cap">{cap}</Badge>)}
                      </div>
                    </td>
                    <td className="right">
                      <div className="row" style={{ justifyContent: "flex-end" }}>
                        <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/admin/api/models/${model.id}`, { enabled: !model.enabled }), "Model updated")}>
                          {model.enabled ? "Disable" : "Enable"}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(model)}>Edit</Button>
                        <button
                          type="button"
                          className="icon-btn danger"
                          title={`Delete ${model.modelId}`}
                          aria-label={`Delete ${model.modelId}`}
                          onClick={() => setDeleting(model)}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row between" style={{ padding: "10px 4px 0" }}>
              <span className="faint" style={{ fontSize: 12 }}>
                Showing {visible.length} of {filtered.length} models
                {filtered.length !== models.length ? ` (${models.length} registered)` : ""}
              </span>
              {filtered.length > visible.length && (
                <Button size="sm" onClick={() => setVisibleCount((count) => count + 50)}>Show 50 more</Button>
              )}
            </div>
          </div>
        )}
      </Card>

      <Card title="Model aliases" subtitle="Aliases and built-in auto targets resolve before exact model matching.">
        <div className="row wrap" style={{ marginBottom: 14 }}>
          {builtIn.map((alias) => <Badge key={alias} className="cap mono">{alias}</Badge>)}
        </div>
        {aliases.length > 0 && (
          <div className="table-wrap" style={{ marginBottom: 14 }}>
            <table>
              <thead><tr><th scope="col">Alias</th><th scope="col">Target</th><th scope="col" className="right">Actions</th></tr></thead>
              <tbody>
                {aliases.map((alias) => (
                  <tr key={alias.id}>
                    <td className="mono" data-label="Alias">{alias.alias}</td>
                    <td className="mono muted" data-label="Target">{alias.targetModel}</td>
                    <td className="right">
                      <Button size="sm" variant="danger" onClick={() => act(() => api.del(`/admin/api/aliases/${encodeURIComponent(alias.alias)}`), "Alias removed")}>Remove</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <form
          className="row wrap"
          onSubmit={(event) => {
            event.preventDefault();
            void act(() => api.post("/admin/api/aliases", { alias: aliasName, targetModel: aliasTarget }), "Alias saved").then(() => {
              setAliasName("");
              setAliasTarget("");
            });
          }}
        >
          <input className="input" style={{ maxWidth: 220 }} placeholder="alias (e.g. fast)" required value={aliasName} onChange={(e) => setAliasName(e.target.value)} />
          <input className="input" style={{ maxWidth: 260 }} placeholder="target model id" required value={aliasTarget} onChange={(e) => setAliasTarget(e.target.value)} />
          <Button type="submit">Add alias</Button>
        </form>
      </Card>

      {adding && <ModelModal providers={providers} onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); await load(); }} />}
      {editing && <ModelModal providers={providers} model={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await load(); }} />}
      {deleting && (
        <Confirm
          danger
          title={`Delete ${deleting.modelId}?`}
          message="Combos referencing this model will no longer resolve it."
          confirmLabel="Delete model"
          onClose={() => setDeleting(null)}
          onConfirm={() => act(() => api.del(`/admin/api/models/${deleting.id}`), "Model deleted")}
        />
      )}
    </div>
  );
}

function ModelModal({ providers, model, onClose, onSaved }: {
  providers: Provider[];
  model?: Model;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [providerId, setProviderId] = useState(model?.providerId ?? providers[0]?.id ?? "");
  const [modelId, setModelId] = useState(model?.modelId ?? "");
  const [displayName, setDisplayName] = useState(model?.displayName ?? "");
  const [contextTokens, setContextTokens] = useState(String(model?.contextTokens ?? 128000));
  const [inputCost, setInputCost] = useState(String(model?.inputCostPerMTok ?? 0));
  const [outputCost, setOutputCost] = useState(String(model?.outputCostPerMTok ?? 0));
  const [caps, setCaps] = useState<Record<string, boolean>>(model?.capabilities ?? { chat: true, streaming: true, tools: true, structuredOutput: true });
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      if (model) {
        await api.patch(`/admin/api/models/${model.id}`, {
          displayName,
          contextTokens: Number(contextTokens),
          inputCostPerMTok: Number(inputCost),
          outputCostPerMTok: Number(outputCost),
          capabilities: caps,
        });
      } else {
        await api.post("/admin/api/models", {
          providerId,
          modelId,
          displayName: displayName || modelId,
          contextTokens: Number(contextTokens),
          inputCostPerMTok: Number(inputCost),
          outputCostPerMTok: Number(outputCost),
          capabilities: caps,
        });
      }
      toast.push("Model saved", "good");
      await onSaved();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not save model", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={model ? `Edit ${model.modelId}` : "Add model"} onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        {!model && (
          <>
            <Field label="Provider">
              <select className="select" value={providerId} onChange={(e) => setProviderId(e.target.value)}>
                {providers.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
              </select>
            </Field>
            <Field label="Upstream model id" hint="Exactly as the provider expects it.">
              <input className="input" required value={modelId} onChange={(e) => setModelId(e.target.value)} placeholder="gpt-4o-mini" />
            </Field>
          </>
        )}
        <Field label="Display name">
          <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <div className="grid cols-3">
          <Field label="Context tokens">
            <input className="input" type="number" min={1} value={contextTokens} onChange={(e) => setContextTokens(e.target.value)} />
          </Field>
          <Field label="Input $/Mtok">
            <input className="input" type="number" step="0.01" min={0} value={inputCost} onChange={(e) => setInputCost(e.target.value)} />
          </Field>
          <Field label="Output $/Mtok">
            <input className="input" type="number" step="0.01" min={0} value={outputCost} onChange={(e) => setOutputCost(e.target.value)} />
          </Field>
        </div>
        <Field label="Capabilities">
          <div className="row wrap" style={{ gap: 14 }}>
            {CAPS.map((cap) => (
              <label key={cap} className="checkbox">
                <input type="checkbox" checked={Boolean(caps[cap])} onChange={(e) => setCaps((current) => ({ ...current, [cap]: e.target.checked }))} />
                {cap}
              </label>
            ))}
          </div>
        </Field>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Save model"}</Button>
        </div>
      </form>
    </Modal>
  );
}
