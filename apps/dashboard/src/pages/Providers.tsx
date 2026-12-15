import { useCallback, useEffect, useMemo, useState } from "react";
import { api, timeAgo } from "../api";
import { Badge, Button, Card, Confirm, Empty, Field, Icon, Spinner, useToast } from "../ui";
import { ProviderMark } from "../provider-icons";
import { FreeBadge } from "../free-badge";
import { AddAccountModal, SetCredentialModal, type CatalogEntry } from "./provider-modals";

interface Account {
  id: string;
  label: string;
  authKind: string;
  hasCredential: boolean;
  priority: number;
  weight: number;
  enabled: boolean;
  healthy: boolean;
  cooldownUntil: number | null;
  latencyMs: number | null;
  lastUsedAt: string | null;
  modelMode: string;
  modelInclude: string[];
  modelExclude: string[];
  modelsSelected: string[];
}

interface Provider {
  id: string;
  catalogId: string;
  name: string;
  baseUrl: string;
  protocol: string;
  enabled: boolean;
  supportsOAuth: boolean;
  supportsModelDiscovery: boolean;
  accounts: Account[];
}

interface CatalogueEntry extends CatalogEntry {
  connected: boolean;
  providerId: string | null;
  enabled: boolean;
  accountCount: number;
  healthyAccountCount: number;
  modelCount: number;
  enabledModelCount?: number;
  freeModelCount: number;
  verifiedFreeModelCount?: number;
  providerFreeModelCount?: number;
  possiblyFreeModelCount?: number;
  unknownPriceModelCount?: number;
  freeModelAccessible?: boolean;
  lastCatalogUpdate?: string | null;
}

type FreeFilter = "verified" | "provider" | "possibly" | "paid";
type ConnectionFilter = "all" | "connected" | "disconnected";

interface Model {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  freeTier: boolean | null;
  freeConfidence: string;
  freeReason: string | null;
  enabled: boolean;
}

const CATEGORY_LABEL: Record<string, string> = {
  frontier: "Frontier labs",
  "fast-inference": "Fast inference",
  aggregator: "Aggregators",
  enterprise: "Enterprise clouds",
  regional: "Regional clouds",
  community: "Community",
};

const MODE_LABEL: Record<string, string> = {
  all: "all models",
  free: "free models only",
  selected: "selected models",
  filter: "custom patterns",
};

export default function Providers() {
  const toast = useToast();
  const [catalog, setCatalog] = useState<CatalogueEntry[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [freeFilters, setFreeFilters] = useState<FreeFilter[]>([]);
  const [connection, setConnection] = useState<ConnectionFilter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [accountFor, setAccountFor] = useState<Provider | null>(null);
  const [credentialFor, setCredentialFor] = useState<{ title: string; accountId: string } | null>(null);
  const [deleting, setDeleting] = useState<Provider | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<{ label: string; id: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [catalogResult, providerResult, modelResult] = await Promise.all([
        api.get<{ providers: CatalogueEntry[] }>("/admin/api/providers/catalog"),
        api.get<{ providers: Provider[] }>("/admin/api/providers"),
        api.get<{ models: Model[] }>("/admin/api/models"),
      ]);
      setCatalog(catalogResult.providers);
      setProviders(providerResult.providers);
      setModels(modelResult.models);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load providers", "bad");
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (key: string, fn: () => Promise<unknown>, message: string) => {
      setBusy(key);
      try {
        await fn();
        toast.push(message, "good");
        await load();
      } catch (error) {
        toast.push(error instanceof Error ? error.message : "Operation failed", "bad");
      } finally {
        setBusy(null);
      }
    },
    [load, toast],
  );

  const categories = useMemo(() => {
    const seen = new Set(catalog.map((entry) => entry.category ?? "community"));
    return ["all", ...[...seen].sort()];
  }, [catalog]);

  const freeCount = (entry: CatalogueEntry, filter: FreeFilter) => {
    if (filter === "verified") return entry.verifiedFreeModelCount ?? 0;
    if (filter === "provider") return entry.providerFreeModelCount ?? 0;
    if (filter === "possibly") return entry.possiblyFreeModelCount ?? 0;
    return 0;
  };

  const isPaidOnly = (entry: CatalogueEntry) =>
    entry.modelCount > 0 && entry.freeModelCount === 0 && (entry.possiblyFreeModelCount ?? 0) === 0;

  const matchesFreeFilter = (entry: CatalogueEntry) => {
    if (freeFilters.length === 0) return true;
    return freeFilters.some((filter) => (filter === "paid" ? isPaidOnly(entry) : freeCount(entry, filter) > 0));
  };

  const toggleFreeFilter = (filter: FreeFilter) =>
    setFreeFilters((current) =>
      current.includes(filter) ? current.filter((value) => value !== filter) : [...current, filter],
    );

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return catalog
      .filter((entry) => (category === "all" ? true : (entry.category ?? "community") === category))
      .filter((entry) => (connection === "all" ? true : connection === "connected" ? entry.connected : !entry.connected))
      .filter(matchesFreeFilter)
      .filter(
        (entry) =>
          !term ||
          entry.name.toLowerCase().includes(term) ||
          entry.id.includes(term) ||
          (CATEGORY_LABEL[entry.category ?? ""] ?? "").toLowerCase().includes(term),
      )
      .sort((a, b) => Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name));
  }, [catalog, query, category, connection, freeFilters]);

  const activeProvider = providers.find((p) => p.catalogId === selected) ?? null;
  const activeEntry = catalog.find((entry) => entry.id === selected) ?? null;

  if (loading) {
    return <div className="row"><Spinner /><span className="muted">Loading provider catalogue…</span></div>;
  }

  // Modals live above the two return branches: the detail view returns early, so rendering them
  // only in the catalogue branch would leave Add account, Set key and Remove dead while open.
  const modals = (
    <>
      {accountFor && (
        <AddAccountModal
          providerId={accountFor.id}
          providerName={accountFor.name}
          onClose={() => setAccountFor(null)}
          onCreated={async () => { setAccountFor(null); await load(); }}
        />
      )}
      {credentialFor && (
        <SetCredentialModal
          accountId={credentialFor.accountId}
          title={credentialFor.title}
          onClose={() => setCredentialFor(null)}
          onSaved={async () => { setCredentialFor(null); await load(); }}
        />
      )}
      {deleting && (
        <Confirm
          danger
          title={`Remove ${deleting.name}?`}
          message="This removes the provider, its accounts, models and stored credentials."
          confirmLabel="Remove provider"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await act("delete-provider", () => api.del(`/admin/api/providers/${deleting.id}`), "Provider removed");
            setDeleting(null);
            setSelected(null);
          }}
        />
      )}
      {deletingAccount && (
        <Confirm
          danger
          title={`Remove ${deletingAccount.label}?`}
          message="Requests stop routing to this account immediately."
          confirmLabel="Remove account"
          onClose={() => setDeletingAccount(null)}
          onConfirm={async () => {
            await act("delete-account", () => api.del(`/admin/api/accounts/${deletingAccount.id}`), "Account removed");
            setDeletingAccount(null);
          }}
        />
      )}
    </>
  );

  if (selected) {
    return (
      <>
        <ProviderDetail
          entry={activeEntry}
          provider={activeProvider}
          models={models.filter((m) => m.providerId === activeProvider?.id)}
          busy={busy}
          onBack={() => setSelected(null)}
          act={act}
          onAddAccount={() => activeProvider && setAccountFor(activeProvider)}
          onSetCredential={(account) =>
            setCredentialFor({
              title: `${activeProvider?.name ?? activeEntry?.name ?? "Provider"} / ${account.label}`,
              accountId: account.id,
            })
          }
          onDeleteProvider={() => activeProvider && setDeleting(activeProvider)}
          onDeleteAccount={(account) => setDeletingAccount({ label: account.label, id: account.id })}
        />
        {modals}
      </>
    );
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Providers</h1>
          <p>Browse the catalogue, connect an account, then decide which models that account may serve.</p>
        </div>
        <Button variant="primary" onClick={() => setSelected("custom")}>Custom endpoint</Button>
      </div>

      <div className="catalog-toolbar">
        <label className="search-box">
          <Icon name="search" size={15} />
          <input
            className="input"
            type="search"
            placeholder="Search providers"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search providers"
          />
        </label>
        <div className="chip-row" role="group" aria-label="Filter by category">
          {categories.map((value) => (
            <button
              key={value}
              type="button"
              className={`chip ${category === value ? "chip-active" : ""}`}
              aria-pressed={category === value}
              onClick={() => setCategory(value)}
            >
              {value === "all" ? "All" : CATEGORY_LABEL[value] ?? value}
            </button>
          ))}
        </div>
      </div>

      <div className="catalog-filters">
        <div className="chip-row" role="group" aria-label="Filter by free models">
          <span className="filter-label">Free models</span>
          {([
            ["verified", "Verified free", "Published zero price, or classified by hand"],
            ["provider", "Provider-designated", "The provider itself runs the model for free"],
            ["possibly", "Possibly free", "The name says free; no price evidence yet"],
            ["paid", "Paid only", "No free or uncertain model in the catalogue"],
          ] as Array<[FreeFilter, string, string]>).map(([value, label, hint]) => (
            <button
              key={value}
              type="button"
              className={`chip ${freeFilters.includes(value) ? "chip-active" : ""}`}
              aria-pressed={freeFilters.includes(value)}
              title={hint}
              onClick={() => toggleFreeFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="chip-row" role="group" aria-label="Filter by connection">
          <span className="filter-label">Connection</span>
          {([
            ["all", "All"],
            ["connected", "Connected"],
            ["disconnected", "Not connected"],
          ] as Array<[ConnectionFilter, string]>).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`chip ${connection === value ? "chip-active" : ""}`}
              aria-pressed={connection === value}
              onClick={() => setConnection(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <Empty title="No provider matches that filter">Clear the search or pick another category.</Empty>
      ) : (
        <div className="provider-grid">
          {filtered.map((entry) => (
            <article
              key={entry.id}
              className={`provider-card ${entry.connected ? "provider-card-connected" : ""}`}
            >
              <div className="provider-card-head">
                <ProviderMark id={entry.id} name={entry.name} size={38} />
                <div className="provider-card-title">
                  <strong>{entry.name}</strong>
                  <span className="faint">{CATEGORY_LABEL[entry.category ?? "community"] ?? entry.category}</span>
                </div>
                {entry.connected ? <Badge tone="good">connected</Badge> : <Badge>available</Badge>}
              </div>
              <p className="provider-card-note">
                {entry.note ??
                  `${entry.authKind === "none" ? "No credential" : entry.authKind === "oauth" ? "OAuth" : "API key"} · ${entry.protocol}`}
              </p>
              <div className="provider-card-stats">
                <span>{entry.accountCount} account{entry.accountCount === 1 ? "" : "s"}</span>
                <span>{entry.modelCount} models</span>
                {entry.freeModelCount > 0 && (
                  <span className="good">
                    {entry.freeModelCount} free
                    {(entry.providerFreeModelCount ?? 0) > 0 && (entry.verifiedFreeModelCount ?? 0) > 0
                      ? ` (${entry.verifiedFreeModelCount} verified · ${entry.providerFreeModelCount} provider)`
                      : ""}
                  </span>
                )}
                {(entry.possiblyFreeModelCount ?? 0) > 0 && <span>{entry.possiblyFreeModelCount} possibly free</span>}
              </div>
              {entry.connected && (
                <div className="provider-card-foot">
                  <span className="faint">
                    Catalogue updated {entry.lastCatalogUpdate ? timeAgo(entry.lastCatalogUpdate) : "never"}
                  </span>
                  {entry.freeModelCount > 0 && entry.freeModelAccessible === false && (
                    <Badge tone="warn">free models, no enabled account</Badge>
                  )}
                </div>
              )}
              <button
                type="button"
                className="provider-card-open"
                onClick={() => setSelected(entry.id)}
                aria-label={`Open ${entry.name}`}
              >
                {entry.connected ? "Manage" : "Configure"} <Icon name="arrow" size={13} />
              </button>
            </article>
          ))}
        </div>
      )}

      {modals}
    </div>
  );
}

function ProviderDetail({
  entry,
  provider,
  models,
  busy,
  onBack,
  act,
  onAddAccount,
  onSetCredential,
  onDeleteProvider,
  onDeleteAccount,
}: {
  entry: CatalogueEntry | null;
  provider: Provider | null;
  models: Model[];
  busy: string | null;
  onBack: () => void;
  act: (key: string, fn: () => Promise<unknown>, message: string) => Promise<void>;
  onAddAccount: () => void;
  onSetCredential: (account: Account) => void;
  onDeleteProvider: () => void;
  onDeleteAccount: (account: Account) => void;
}) {
  const toast = useToast();
  const name = provider?.name ?? entry?.name ?? "Provider";
  const id = entry?.id ?? provider?.catalogId ?? "custom";

  return (
    <div className="stack">
      <div className="page-head">
        <div className="row" style={{ gap: 12 }}>
          <ProviderMark id={id} name={name} size={44} />
          <div>
            <h1>{name}</h1>
            <p>{provider ? provider.baseUrl : entry?.note ?? "Not connected yet"}</p>
          </div>
        </div>
        <div className="row">
          <Button variant="ghost" onClick={onBack}>Back to catalogue</Button>
          {provider && (
            <>
              <Button onClick={onAddAccount}>Add account</Button>
              <Button variant="danger" onClick={onDeleteProvider}>Remove</Button>
            </>
          )}
        </div>
      </div>

      {!provider ? (
        <Card title="Connect this provider" subtitle={entry?.note ?? undefined}>
          <p className="muted" style={{ marginBottom: 12 }}>
            Connecting registers the provider and its seed models. You then add one or more accounts,
            each with its own credential and model access.
          </p>
          <div className="row">
            <Button
              variant="primary"
              disabled={busy === `connect:${id}` || !entry}
              onClick={async () => {
                if (!entry) return;
                await act(`connect:${id}`, () => api.post("/admin/api/providers", { catalogId: entry.id }), `${entry.name} connected`);
              }}
            >
              {busy === `connect:${id}` ? "Connecting…" : "Connect provider"}
            </Button>
            {entry?.docsUrl && (
              <a className="btn btn-ghost" href={entry.docsUrl} target="_blank" rel="noreferrer">
                Provider docs ↗
              </a>
            )}
          </div>
        </Card>
      ) : (
        <>
          <Card
            title="Accounts"
            subtitle="Every account is an independent routing source with its own credential and model access."
            actions={
              <div className="row">
                <Button size="sm" variant="ghost" onClick={() => act("toggle-provider", () => api.patch(`/admin/api/providers/${provider.id}`, { enabled: !provider.enabled }), "Provider updated")}>
                  {provider.enabled ? "Disable provider" : "Enable provider"}
                </Button>
                {provider.supportsModelDiscovery && (
                  <Button size="sm" onClick={() => act("discover", () => api.post(`/admin/api/providers/${provider.id}/discover`), "Model discovery finished")}>
                    Discover models
                  </Button>
                )}
                {provider.supportsOAuth && (
                  <Button size="sm" onClick={async () => {
                    try {
                      const result = await api.post<{ authorizeUrl: string }>(`/admin/api/providers/${provider.id}/oauth/start`, {});
                      window.location.href = result.authorizeUrl;
                    } catch (error) {
                      toast.push(error instanceof Error ? error.message : "OAuth start failed", "bad");
                    }
                  }}>
                    Connect OAuth
                  </Button>
                )}
              </div>
            }
          >
            {provider.accounts.length === 0 ? (
              <Empty title="No accounts yet" action={<Button variant="primary" onClick={onAddAccount}>Add account</Button>}>
                Add an API key, or a keyless account for free tiers, to start routing.
              </Empty>
            ) : (
              <div className="stack">
                {provider.accounts.map((account) => (
                  <AccountRow
                    key={account.id}
                    account={account}
                    models={models}
                    busy={busy}
                    act={act}
                    onSetCredential={() => onSetCredential(account)}
                    onDelete={() => onDeleteAccount(account)}
                  />
                ))}
              </div>
            )}
          </Card>

          <ProviderModels models={models} act={act} />
        </>
      )}
    </div>
  );
}

function ProviderModels({
  models,
  act,
}: {
  models: Model[];
  act: (key: string, fn: () => Promise<unknown>, message: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [visible, setVisible] = useState(40);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return models;
    return models.filter(
      (model) => model.modelId.toLowerCase().includes(needle) || (model.displayName ?? "").toLowerCase().includes(needle),
    );
  }, [models, query]);
  const shown = filtered.slice(0, visible);

  return (
    <Card
      title="Models"
      subtitle={`${models.length} registered for this provider${query ? ` · ${filtered.length} match` : ""}.`}
      actions={
        <input
          className="input"
          style={{ width: 240 }}
          placeholder="Filter this catalogue"
          aria-label="Filter provider models"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setVisible(40);
          }}
        />
      }
    >
      {models.length === 0 ? (
        <Empty title="No models yet">Run model discovery, or add models manually from the Models page.</Empty>
      ) : filtered.length === 0 ? (
        <Empty title="No model matches" compact>Clear the filter to see the full catalogue.</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th scope="col">Model</th><th scope="col">Pricing</th><th scope="col">Free</th><th scope="col" className="right">Enabled</th></tr>
              </thead>
              <tbody>
                {shown.map((model) => (
                  <tr key={model.id}>
                    <td data-label="Model">
                      <div className="mono">{model.modelId}</div>
                      {model.displayName && model.displayName !== model.modelId && (
                        <div className="faint" style={{ fontSize: 11 }}>{model.displayName}</div>
                      )}
                    </td>
                    <td className="mono muted nowrap" data-label="Pricing">
                      {model.inputCostPerMTok || model.outputCostPerMTok
                        ? `$${model.inputCostPerMTok} / $${model.outputCostPerMTok}`
                        : "—"}
                    </td>
                    <td data-label="Free"><FreeBadge model={model} /></td>
                    <td className="right" data-label="Enabled">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => act(`model:${model.id}`, () => api.patch(`/admin/api/models/${model.id}`, { enabled: !model.enabled }), "Model updated")}
                      >
                        {model.enabled ? "Disable" : "Enable"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="row between" style={{ paddingTop: 10 }}>
            <span className="faint" style={{ fontSize: 12 }}>
              Showing {shown.length} of {filtered.length}
            </span>
            {filtered.length > shown.length && (
              <Button size="sm" onClick={() => setVisible((count) => count + 60)}>Show 60 more</Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function AccountRow({
  account,
  models,
  busy,
  act,
  onSetCredential,
  onDelete,
}: {
  account: Account;
  models: Model[];
  busy: string | null;
  act: (key: string, fn: () => Promise<unknown>, message: string) => Promise<void>;
  onSetCredential: () => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState(account.modelMode || "all");
  const [include, setInclude] = useState(account.modelInclude.join(", "));
  const [exclude, setExclude] = useState(account.modelExclude.join(", "));
  const [picked, setPicked] = useState<string[]>(account.modelsSelected);

  const save = async () => {
    await act(
      `policy:${account.id}`,
      () =>
        api.patch(`/admin/api/accounts/${account.id}`, {
          modelMode: mode,
          modelInclude: include.split(",").map((value) => value.trim()).filter(Boolean),
          modelExclude: exclude.split(",").map((value) => value.trim()).filter(Boolean),
          modelsSelected: picked,
        }),
      "Model access saved",
    );
    setEditing(false);
  };

  return (
    <div className="account-row">
      <div className="account-row-head">
        <div>
          <div className="row" style={{ gap: 8 }}>
            <strong>{account.label}</strong>
            {!account.enabled ? <Badge tone="warn">disabled</Badge>
              : account.cooldownUntil && account.cooldownUntil > Date.now() ? <Badge tone="warn">cooling down</Badge>
              : account.healthy ? <Badge tone="good">healthy</Badge> : <Badge tone="bad">unhealthy</Badge>}
            {account.hasCredential ? <Badge tone="info">credential set</Badge> : <Badge tone="warn">no credential</Badge>}
            <Badge>{MODE_LABEL[account.modelMode] ?? account.modelMode}</Badge>
          </div>
          <div className="faint" style={{ fontSize: 11 }}>
            priority {account.priority} · last used {timeAgo(account.lastUsedAt)}
            {account.latencyMs ? ` · ${account.latencyMs} ms` : ""}
          </div>
        </div>
        <div className="row">
          <Button size="sm" variant="ghost" onClick={() => setEditing((value) => !value)}>
            {editing ? "Close" : "Model access"}
          </Button>
          <Button size="sm" variant="ghost" onClick={onSetCredential}>Set key</Button>
          <Button size="sm" variant="ghost" onClick={() => act(`test:${account.id}`, () => api.post(`/admin/api/accounts/${account.id}/test`), "Connectivity test finished")}>
            Test
          </Button>
          <Button size="sm" variant="ghost" onClick={() => act(`toggle:${account.id}`, () => api.patch(`/admin/api/accounts/${account.id}`, { enabled: !account.enabled }), "Account updated")}>
            {account.enabled ? "Disable" : "Enable"}
          </Button>
          <button type="button" className="link-danger" onClick={onDelete}>Remove</button>
        </div>
      </div>

      {editing && (
        <div className="account-policy">
          <Field label="Model access">
            <select className="select" value={mode} onChange={(event) => setMode(event.target.value)}>
              <option value="all">All models this provider offers</option>
              <option value="free">Free models only</option>
              <option value="selected">Only the models I pick</option>
              <option value="filter">Custom include/exclude patterns</option>
            </select>
          </Field>
          {mode === "filter" && (
            <Field label="Include patterns" hint="Comma separated globs such as llama-* or *coder*. Empty means every model.">
              <input className="input" value={include} onChange={(event) => setInclude(event.target.value)} placeholder="llama-*, *coder*" />
            </Field>
          )}
          {mode === "selected" && (
            <Field label="Selected models" hint={`${picked.length} selected`}>
              <div className="model-picker">
                {models.length === 0 && <span className="faint">No models registered yet.</span>}
                {models.map((model) => (
                  <label key={model.id} className="model-pick">
                    <input
                      type="checkbox"
                      checked={picked.includes(model.modelId)}
                      onChange={(event) =>
                        setPicked((current) =>
                          event.target.checked
                            ? [...current, model.modelId]
                            : current.filter((value) => value !== model.modelId),
                        )
                      }
                    />
                    <span className="mono">{model.modelId}</span>
                    <FreeBadge model={model} />
                  </label>
                ))}
              </div>
            </Field>
          )}
          <Field label="Exclude patterns" hint="Always applied, whatever the mode. Comma separated globs.">
            <input className="input" value={exclude} onChange={(event) => setExclude(event.target.value)} placeholder="*-preview, *-experimental" />
          </Field>
          <div className="row">
            <Button variant="primary" disabled={busy === `policy:${account.id}`} onClick={save}>
              {busy === `policy:${account.id}` ? "Saving…" : "Save model access"}
            </Button>
            <span className="faint" style={{ fontSize: 12 }}>Applies to this account only.</span>
          </div>
        </div>
      )}
    </div>
  );
}
