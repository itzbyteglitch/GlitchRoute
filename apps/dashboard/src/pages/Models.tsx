import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Modal, Spinner, useToast } from "../ui";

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
    if (!term) return models;
    return models.filter((m) => m.modelId.toLowerCase().includes(term) || m.providerId.toLowerCase().includes(term));
  }, [models, filter]);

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
          <div className="eyebrow">Catalog</div>
          <h1>Models</h1>
          <p>Registered upstream models, capability flags and context windows. Capabilities drive candidate filtering at routing time.</p>
        </div>
        <Button variant="primary" onClick={() => setAdding(true)} disabled={providers.length === 0}>Add model</Button>
      </div>

      <Card
        title="Model registry"
        subtitle={`${models.length} models across ${providers.length} providers`}
        actions={<input className="input" style={{ width: 240 }} placeholder="Filter by model or provider" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      >
        {loading ? (
          <div className="row"><Spinner /><span className="muted">Loading models…</span></div>
        ) : filtered.length === 0 ? (
          <Empty title="No models">Add a provider (seed models appear automatically) or register a model manually.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Model</th><th>Provider</th><th>Context</th><th>Cost in/out</th><th>Capabilities</th><th>Source</th><th className="right">Actions</th></tr></thead>
              <tbody>
                {filtered.map((model) => (
                  <tr key={model.id}>
                    <td>
                      <div className="mono">{model.modelId}</div>
                      <div className="faint" style={{ fontSize: 11 }}>{model.displayName}</div>
                    </td>
                    <td className="muted">{providers.find((p) => p.id === model.providerId)?.name ?? model.providerId}</td>
                    <td className="mono">{model.contextTokens.toLocaleString()}</td>
                    <td className="mono muted">${model.inputCostPerMTok}/${model.outputCostPerMTok}</td>
                    <td>
                      <div className="row wrap" style={{ gap: 4 }}>
                        {CAPS.filter((cap) => model.capabilities[cap]).map((cap) => <Badge key={cap} tone="info">{cap}</Badge>)}
                      </div>
                    </td>
                    <td className="muted">{model.source}</td>
                    <td className="right">
                      <div className="row" style={{ justifyContent: "flex-end" }}>
                        <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/admin/api/models/${model.id}`, { enabled: !model.enabled }), "Model updated")}>
                          {model.enabled ? "Disable" : "Enable"}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(model)}>Edit</Button>
                        <Button size="sm" variant="danger" onClick={() => setDeleting(model)}>Delete</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Model aliases" subtitle="Aliases and built-in auto targets resolve before exact model matching.">
        <div className="row wrap" style={{ marginBottom: 14 }}>
          {builtIn.map((alias) => <Badge key={alias} tone="info">{alias}</Badge>)}
        </div>
        {aliases.length > 0 && (
          <div className="table-wrap" style={{ marginBottom: 14 }}>
            <table>
              <thead><tr><th>Alias</th><th>Target</th><th className="right">Actions</th></tr></thead>
              <tbody>
                {aliases.map((alias) => (
                  <tr key={alias.id}>
                    <td className="mono">{alias.alias}</td>
                    <td className="mono muted">{alias.targetModel}</td>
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
