import { useEffect, useState } from "react";
import { api } from "../api";
import { Badge, Button, Card, Empty, PageHeader, Skeleton, Stat } from "../ui";

type Status = "pass" | "partial" | "gap";

interface Pillar {
  id: string;
  name: string;
  status: Status;
  detail: string;
  weight: number;
}

interface Capability {
  id: string;
  name: string;
  why: string;
  status: Status;
  evidence: string;
  effort: "small" | "medium" | "large";
}

interface Report {
  generatedAt: string;
  score: number;
  grade: string;
  verdict: string;
  pillars: Pillar[];
  capabilities: Capability[];
  missing: Capability[];
  snapshot: Record<string, string | number>;
}

const TONE: Record<Status, "good" | "warn" | "bad"> = { pass: "good", partial: "warn", gap: "bad" };
const LABEL: Record<Status, string> = { pass: "in place", partial: "partial", gap: "missing" };

function ScoreRing({ score }: { score: number }) {
  const [value, setValue] = useState(0);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setValue(score));
    return () => cancelAnimationFrame(frame);
  }, [score]);
  return (
    <div className="score-ring" style={{ ["--score" as string]: `${value * 3.6}deg` }}>
      <div className="score-ring-inner">
        <strong>{score}</strong>
        <span>/ 100</span>
      </div>
    </div>
  );
}

export default function Critic() {
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setBusy(true);
    setError(null);
    try {
      setReport(await api.get<Report>("/admin/api/critic"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Critique failed");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (error) {
    return (
      <div className="stack">
        <PageHeader title="Router critic" description="What this gateway has, and what a best-in-class router needs." />
        <Empty title="Could not run the critique" action={<Button onClick={load}>Retry</Button>}>
          {error}
        </Empty>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="stack">
        <Skeleton height={28} width={220} />
        <div className="grid cols-3">
          <Skeleton height={180} />
          <Skeleton height={180} />
          <Skeleton height={180} />
        </div>
        <Skeleton height={260} />
      </div>
    );
  }

  return (
    <div className="stack">
      <PageHeader
        title="Router critic"
        description="An audit of this installation against what a best-in-class LLM router must provide."
        actions={<Button onClick={load} disabled={busy}>{busy ? "Auditing…" : "Re-audit"}</Button>}
      />

      <div className="critic-hero">
        <ScoreRing score={report.score} />
        <div className="critic-verdict">
          <Badge tone={report.score >= 78 ? "good" : report.score >= 55 ? "warn" : "bad"}>{report.grade}</Badge>
          <h2>{report.verdict}</h2>
          <p className="muted">
            Generated {new Date(report.generatedAt).toLocaleString()} from live configuration — providers,
            accounts, catalog, keys, combos and the request ledger.
          </p>
        </div>
      </div>

      <div className="grid cols-4">
        <Stat label="Providers" value={String(report.snapshot.providers ?? 0)} />
        <Stat label="Accounts routable" value={`${report.snapshot.healthyAccounts ?? 0}/${report.snapshot.enabledAccounts ?? 0}`} />
        <Stat label="Models" value={String(report.snapshot.models ?? 0)} />
        <Stat label="Requests logged" value={String(report.snapshot.requests ?? 0)} />
      </div>

      <div className="grid cols-2 critic-columns">
        <Card title="Pillars" subtitle="Weighted operational readiness">
          <div className="critic-list">
            {report.pillars.map((pillar) => (
              <div className="critic-row" key={pillar.id}>
                <div className="critic-row-head">
                  <strong>{pillar.name}</strong>
                  <Badge tone={TONE[pillar.status]}>{LABEL[pillar.status]}</Badge>
                </div>
                <p className="muted">{pillar.detail}</p>
                <div className="critic-meter">
                  <span className={`fill ${pillar.status}`} style={{ width: `${(pillar.weight / 14) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card
          title="What a best router needs"
          subtitle={`${report.missing.length} item(s) still open`}
        >
          <div className="critic-list">
            {report.capabilities.map((capability) => (
              <div className={`critic-row${capability.status === "pass" ? " done" : ""}`} key={capability.id}>
                <div className="critic-row-head">
                  <strong>{capability.name}</strong>
                  <div className="row" style={{ gap: 6 }}>
                    <span className={`effort ${capability.effort}`}>{capability.effort}</span>
                    <Badge tone={TONE[capability.status]}>{LABEL[capability.status]}</Badge>
                  </div>
                </div>
                <p className="muted">{capability.why}</p>
                <p className="critic-evidence">{capability.evidence}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
