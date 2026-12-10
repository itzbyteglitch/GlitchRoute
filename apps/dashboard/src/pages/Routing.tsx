import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Spinner, useToast } from "../ui";

interface Policy {
  id: string;
  scope: string;
  target: string;
  strategy: string;
  enabled: boolean;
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

export default function Routing() {
  const toast = useToast();
  const [strategies, setStrategies] = useState<string[]>([]);
  const [defaultStrategy, setDefaultStrategy] = useState("auto");
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [loading, setLoading] = useState(true);
  const [scope, setScope] = useState("model");
  const [target, setTarget] = useState("");
  const [strategy, setStrategy] = useState("auto");
  const [deleting, setDeleting] = useState<Policy | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ strategies: string[]; defaultStrategy: string; policies: Policy[] }>("/admin/api/routing");
      setStrategies(result.strategies);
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

  if (loading) return <div className="row"><Spinner /><span className="muted">Loading routing…</span></div>;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="eyebrow">Policy</div>
          <h1>Routing</h1>
          <p>The default strategy applies to every request; per-model policies override it. Combos may declare their own strategy.</p>
        </div>
        <Badge tone="info">default: {defaultStrategy}</Badge>
      </div>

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
            <Button variant="primary" type="submit">Save policy</Button>
          </form>
        </Card>
      </div>

      <Card title="Active policies" subtitle={`${policies.length} configured`}>
        {policies.length === 0 ? (
          <Empty title="No overrides">The default strategy applies to every request.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Scope</th><th>Target</th><th>Strategy</th><th>Status</th><th className="right">Actions</th></tr></thead>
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
        <div className="grid cols-2">
          {strategies.map((name) => (
            <div key={name} className="row" style={{ alignItems: "flex-start", gap: 10 }}>
              <span className="mono" style={{ minWidth: 150 }}>{name}</span>
              <span className="muted" style={{ fontSize: 12.5 }}>{STRATEGY_NOTES[name] ?? "—"}</span>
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
