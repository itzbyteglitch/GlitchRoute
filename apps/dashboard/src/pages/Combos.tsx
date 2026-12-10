import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Modal, Spinner, useToast } from "../ui";

interface ComboCandidate { providerId: string | null; model: string; weight: number; position: number }
interface Combo {
  id: string;
  name: string;
  strategy: string;
  enabled: boolean;
  description: string | null;
  candidates: ComboCandidate[];
}

interface TestResult {
  valid: boolean;
  resolution: Array<{ model: string; weight: number; resolvedProviders: string[]; resolvable: boolean }>;
}

export default function Combos() {
  const toast = useToast();
  const [combos, setCombos] = useState<Combo[]>([]);
  const [strategies, setStrategies] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Combo | null>(null);
  const [deleting, setDeleting] = useState<Combo | null>(null);
  const [test, setTest] = useState<TestResult | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.get<{ combos: Combo[]; strategies: string[] }>("/admin/api/combos");
      setCombos(result.combos);
      setStrategies(result.strategies);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load combos", "bad");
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
          <div className="eyebrow">Virtual models</div>
          <h1>Combos</h1>
          <p>Combos expose a single model name across several upstream candidates with weights and a routing strategy.</p>
        </div>
        <Button variant="primary" onClick={() => setCreating(true)}>Create combo</Button>
      </div>

      {loading ? (
        <div className="row"><Spinner /><span className="muted">Loading combos…</span></div>
      ) : combos.length === 0 ? (
        <Empty title="No combos" action={<Button variant="primary" onClick={() => setCreating(true)}>Create your first combo</Button>}>
          Combine providers under one model name, for example <span className="mono">fast</span> across Groq and OpenAI.
        </Empty>
      ) : (
        <div className="stack">
          {combos.map((combo) => (
            <Card
              key={combo.id}
              title={<span className="row" style={{ gap: 8 }}>{combo.name} <Badge tone={combo.enabled ? "good" : "warn"}>{combo.enabled ? "enabled" : "disabled"}</Badge><Badge tone="info">{combo.strategy}</Badge></span>}
              subtitle={combo.description ?? `${combo.candidates.length} candidates`}
              actions={
                <>
                  <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/admin/api/combos/${combo.id}`, { enabled: !combo.enabled }), "Combo updated")}>
                    {combo.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={async () => {
                    try {
                      setTest(await api.post<TestResult>(`/admin/api/combos/${combo.id}/test`, {}));
                    } catch (error) {
                      toast.push(error instanceof Error ? error.message : "Test failed", "bad");
                    }
                  }}>Test</Button>
                  <Button size="sm" onClick={() => setEditing(combo)}>Edit</Button>
                  <Button size="sm" variant="danger" onClick={() => setDeleting(combo)}>Delete</Button>
                </>
              }
            >
              <div className="table-wrap">
                <table>
                  <thead><tr><th>#</th><th>Model</th><th>Provider</th><th>Weight</th></tr></thead>
                  <tbody>
                    {combo.candidates.map((candidate) => (
                      <tr key={`${candidate.model}-${candidate.position}`}>
                        <td className="mono muted">{candidate.position + 1}</td>
                        <td className="mono">{candidate.model}</td>
                        <td className="muted">{candidate.providerId ?? "any"}</td>
                        <td className="mono">{candidate.weight}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}
        </div>
      )}

      {(creating || editing) && (
        <ComboModal
          combo={editing ?? undefined}
          strategies={strategies}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={async () => { setCreating(false); setEditing(null); await load(); }}
        />
      )}

      {test && (
        <Modal title="Combo resolution" onClose={() => setTest(null)}>
          <div className="stack">
            {test.resolution.map((entry) => (
              <div key={entry.model} className="row between">
                <span className="mono">{entry.model}</span>
                <span className="muted">{entry.resolvedProviders.join(", ") || "unresolved"}</span>
                <Badge tone={entry.resolvable ? "good" : "bad"}>{entry.resolvable ? "ok" : "missing"}</Badge>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {deleting && (
        <Confirm
          danger
          title={`Delete ${deleting.name}?`}
          message="Clients using this combo name will fall back to auto routing."
          confirmLabel="Delete combo"
          onClose={() => setDeleting(null)}
          onConfirm={() => act(() => api.del(`/admin/api/combos/${deleting.id}`), "Combo deleted")}
        />
      )}
    </div>
  );
}

function ComboModal({ combo, strategies, onClose, onSaved }: {
  combo?: Combo;
  strategies: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const toast = useToast();
  const [name, setName] = useState(combo?.name ?? "");
  const [strategy, setStrategy] = useState(combo?.strategy ?? "priority");
  const [description, setDescription] = useState(combo?.description ?? "");
  const [candidates, setCandidates] = useState<Array<{ model: string; providerId: string; weight: string }>>(
    combo?.candidates.map((c) => ({ model: c.model, providerId: c.providerId ?? "", weight: String(c.weight) })) ?? [{ model: "", providerId: "", weight: "1" }],
  );
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const payload = {
        name,
        strategy,
        description: description || null,
        candidates: candidates
          .filter((c) => c.model.trim())
          .map((c) => ({ model: c.model.trim(), providerId: c.providerId || null, weight: Number(c.weight) || 1 })),
      };
      if (combo) await api.patch(`/admin/api/combos/${combo.id}`, payload);
      else await api.post("/admin/api/combos", payload);
      toast.push("Combo saved", "good");
      await onSaved();
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not save combo", "bad");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={combo ? `Edit ${combo.name}` : "Create combo"} onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="grid cols-2">
          <Field label="Combo name" hint="Clients send this as the model name.">
            <input className="input" required value={name} onChange={(e) => setName(e.target.value)} placeholder="fast" />
          </Field>
          <Field label="Strategy">
            <select className="select" value={strategy} onChange={(e) => setStrategy(e.target.value)}>
              {strategies.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Description">
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="Candidates" hint="Order defines priority. Weight is used by weighted strategies.">
          <div className="stack" style={{ gap: 8 }}>
            {candidates.map((candidate, index) => (
              <div className="row" key={index}>
                <input
                  className="input"
                  placeholder="model id"
                  required
                  value={candidate.model}
                  onChange={(e) => setCandidates((current) => current.map((c, i) => (i === index ? { ...c, model: e.target.value } : c)))}
                />
                <input
                  className="input"
                  style={{ maxWidth: 160 }}
                  placeholder="provider (any)"
                  value={candidate.providerId}
                  onChange={(e) => setCandidates((current) => current.map((c, i) => (i === index ? { ...c, providerId: e.target.value } : c)))}
                />
                <input
                  className="input"
                  style={{ maxWidth: 90 }}
                  type="number"
                  min={1}
                  value={candidate.weight}
                  onChange={(e) => setCandidates((current) => current.map((c, i) => (i === index ? { ...c, weight: e.target.value } : c)))}
                />
                <Button type="button" variant="ghost" size="sm" onClick={() => setCandidates((current) => current.filter((_, i) => i !== index))}>✕</Button>
              </div>
            ))}
            <Button type="button" size="sm" onClick={() => setCandidates((current) => [...current, { model: "", providerId: "", weight: "1" }])}>Add candidate</Button>
          </div>
        </Field>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? <Spinner /> : "Save combo"}</Button>
        </div>
      </form>
    </Modal>
  );
}
