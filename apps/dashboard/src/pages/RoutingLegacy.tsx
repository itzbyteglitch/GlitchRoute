import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Spinner, useToast } from "../ui";

interface Profile {
  id: string;
  label: string;
  summary: string;
  strategy: string;
  requiresConfirmation?: boolean;
}

interface Policy {
  id: string;
  scope: string;
  target: string;
  strategy: string;
  enabled: boolean;
}

interface PreviewPick {
  provider?: string;
  account?: string;
  model?: string;
  priority?: number;
  weight?: number;
  latencyMs?: number | null;
  healthy?: boolean;
  reason?: string;
}
interface PreviewResult {
  requested: string;
  kind: string;
  strategy: string;
  label: string;
  aliasNote: string | null;
  candidates: number;
  eligible: number;
  picks: PreviewPick[];
}
const STRATEGY_NOTES: Record<string, string> = {
  auto: "Rules + composite score across capability, cost, health, latency and quota.",
  "cache-optimized": "Prefers accounts with the highest observed cache hit rate.",
  "context-optimized": "Smallest context window that still fits the request.",
  "context-relay": "Largest context window available.",
  "cost-optimized": "Lowest blended input/output token cost.",
  "expiry-first": "Spends quota that is closest to expiring first.",
  "fill-first": "First eligible candidate by priority (deterministic).",
  fusion: "Blends the winners of independent health, cost, latency and quota axes.",
  headroom: "Largest remaining absolute quota.",
  jev: "Local prompt-feature classifier, then composite score.",
  "least-used": "Least recently used account first.",
  lkgp: "Last known good provider (most recent success).",
  p2c: "Power of two choices: sample two, keep the better.",
  pipeline: "Priority-ordered pipeline stages.",
  priority: "Lowest priority value wins.",
  "quota-weighted": "Weighted random by remaining quota fraction.",
  random: "Uniform random selection.",
  "reset-aware": "Soonest quota reset with remaining quota.",
  "reset-window": "Weekly reset window ordering.",
  "round-robin": "Rotates accounts, honouring recent usage.",
  "strict-random": "Deck shuffle: every candidate once per cycle.",
  weighted: "Weighted random by account weight.",
};

export default function AdvancedRouting() {
  const toast = useToast();
  const [strategies, setStrategies] = useState<string[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [defaultStrategy, setDefaultStrategy] = useState("auto");
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState("model");
  const [target, setTarget] = useState("");
  const [previewModel, setPreviewModel] = useState("");
  const [previewTokens, setPreviewTokens] = useState(1000);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [strategy, setStrategy] = useState("auto");
  const [deleting, setDeleting] = useState<Policy | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ strategies: string[]; profiles: Profile[]; defaultStrategy: string; policies: Policy[] }>("/admin/api/routing");
      setStrategies(result.strategies);
      setProfiles(result.profiles ?? []);
      setDefaultStrategy(result.defaultStrategy);
      setPolicies(result.policies);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load routing", "bad");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveDefault = async (value: string) => {
    setDefaultStrategy(value);
    try {
      await api.post("/admin/api/routing", { scope: "global", target: "*", strategy: value });
      toast.push(`Default strategy set to ${value}`, "good");
      await load();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not save strategy", "bad");
    }
  };

  const addPolicy = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await api.post("/admin/api/routing", { scope, target: target || "*", strategy });
      toast.push("Routing policy saved", "good");
      setTarget("");
      await load();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not save policy", "bad");
    }
  };

  const previewModelName = async (model: string) => {
    setPreviewLoading(true);
    try {
      const params = new URLSearchParams({ model: model.trim() || "auto", tokens: String(previewTokens) });
      setPreview(await api.get<PreviewResult>(`/admin/api/routing/preview?${params.toString()}`));
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Preview failed", "bad");
    } finally {
      setPreviewLoading(false);
    }
  };

  const runPreview = async (event: React.FormEvent) => {
    event.preventDefault();
    await previewModelName(previewModel);
  };

  if (loading) return <div className="row"><Spinner /><span className="muted">Loading routing…</span></div>;

  return (
    <div className="stack">
      <div className="row between">
        <p className="muted" style={{ fontSize: 13 }}>
          The default strategy applies when no workflow answers. Per-model policies still override it, and combos may
          declare their own strategy.
        </p>
        <Badge tone="info">default: {defaultStrategy}</Badge>
      </div>

      <Card
        title="Routing profiles"
        subtitle="Pick a profile name as the model in any request. Each one is a fixed policy, not a claim about speed or price."
      >
        <div className="profile-grid">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              className="profile-card"
              onClick={() => {
                setPreviewModel(profile.id);
                void previewModelName(profile.id);
              }}
            >
              <div className="row" style={{ gap: 8 }}>
                <span className="mono profile-name">{profile.id}</span>
                {profile.requiresConfirmation && <Badge tone="good">free only</Badge>}
              </div>
              <p className="faint">{profile.summary}</p>
              <span className="faint" style={{ fontSize: 11 }}>strategy: {profile.strategy}</span>
            </button>
          ))}
        </div>
      </Card>

      <Card title="Routing preview" subtitle="Resolve a model exactly the way the gateway would, without sending a request.">
        <form className="row wrap" onSubmit={runPreview} style={{ gap: 10 }}>
          <input className="input" style={{ maxWidth: 260 }} value={previewModel} onChange={(e) => setPreviewModel(e.target.value)} placeholder="model, combo or auto" />
          <input className="input mono" style={{ width: 130 }} type="number" min={1} value={previewTokens} onChange={(e) => setPreviewTokens(Number(e.target.value) || 1)} aria-label="Estimated prompt tokens" />
          <Button type="submit" disabled={previewLoading}>{previewLoading ? "Resolving…" : "Preview"}</Button>
        </form>
        {preview && (
          <div className="stack" style={{ marginTop: 12 }}>
            <div className="row wrap" style={{ gap: 8 }}>
              <Badge tone="info">{preview.kind}</Badge>
              <Badge>{preview.strategy}</Badge>
              <span className="faint" style={{ fontSize: 12 }}>
                {preview.candidates} candidates · {preview.eligible} eligible at {previewTokens.toLocaleString()} tokens
              </span>
            </div>
            {preview.aliasNote && <p className="inline-note">{preview.aliasNote}</p>}
            {preview.picks.length === 0 ? (
              <Empty title="Nothing eligible">No enabled account can serve this model. Add a provider account or relax the strategy.</Empty>
            ) : (
              <ol className="preview-list">
                {preview.picks.map((pick, index) => (
                  <li key={index}>
                    {pick.reason ? <span className="muted">{pick.reason}</span> : (
                      <>
                        <span className="mono">{pick.model}</span>
                        <span className="faint"> · {pick.provider} / {pick.account}</span>
                        <span className="faint" style={{ fontSize: 12 }}> · priority {pick.priority} · weight {pick.weight}{pick.latencyMs ? ` · ${pick.latencyMs} ms` : ""}{pick.healthy ? "" : " · unhealthy"}</span>
                      </>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </Card>

      <div className="grid cols-2">
        <Card title="Default strategy" subtitle="Used when a model or combo has no override.">
          <Field label="Strategy">
            <select className="select" value={defaultStrategy} onChange={(e) => void saveDefault(e.target.value)}>
              {strategies.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </Field>
          <p className="inline-note" style={{ marginTop: 10 }}>{STRATEGY_NOTES[defaultStrategy] ?? ""}</p>
        </Card>

        <Card title="Add model policy" subtitle="Pin a strategy to a specific model or alias.">
          <form className="stack" onSubmit={addPolicy}>
            <Field label="Scope">
              <select className="select" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="model">Model</option>
                <option value="provider">Provider</option>
                <option value="global">Global</option>
              </select>
            </Field>
            <Field label="Target" hint="Model id, alias or provider id. Use * for global.">
              <input className="input" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="gpt-4o-mini" />
            </Field>
            <Field label="Strategy">
              <select className="select" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                {strategies.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </Field>
            <div className="row right">
              <Button variant="primary" type="submit">Save policy</Button>
            </div>
          </form>
        </Card>
      </div>

      <Card title="Active policies" subtitle={`${policies.length} configured`}>
        {policies.length === 0 ? (
          <Empty compact title="No overrides">The default strategy applies to every request.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Scope</th><th scope="col">Target</th><th scope="col">Strategy</th><th scope="col">Status</th><th scope="col" className="right">Actions</th></tr></thead>
              <tbody>
                {policies.map((policy) => (
                  <tr key={policy.id}>
                    <td><Badge>{policy.scope}</Badge></td>
                    <td className="mono">{policy.target}</td>
                    <td className="mono">{policy.strategy}</td>
                    <td>{policy.enabled ? <Badge tone="good">enabled</Badge> : <Badge tone="warn">disabled</Badge>}</td>
                    <td className="right">
                      <Button size="sm" variant="danger" onClick={() => setDeleting(policy)}>Delete</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Strategy reference" subtitle="Semantics implemented by the routing engine.">
        <div className="grid cols-2" style={{ gap: "10px 28px" }}>
          {strategies.map((name) => (
            <div key={name} style={{ paddingBottom: 10, borderBottom: "1px solid var(--border-subtle)" }}>
              <div className="mono" style={{ color: "var(--ink)" }}>{name}</div>
              <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{STRATEGY_NOTES[name] ?? "—"}</div>
            </div>
          ))}
        </div>
      </Card>

      {deleting && (
        <Confirm
          danger
          title="Delete routing policy?"
          message={`${deleting.scope}:${deleting.target} will fall back to the default strategy.`}
          confirmLabel="Delete policy"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await api.del(`/admin/api/routing/${deleting.id}`);
              toast.push("Policy deleted", "good");
              await load();
            } catch (error) {
              toast.push(error instanceof Error ? error.message : "Delete failed", "bad");
            }
          }}
        />
      )}
    </div>
  );
}
