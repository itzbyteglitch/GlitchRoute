import { useCallback, useEffect, useState } from "react";
import { api, timeAgo } from "../api";
import { Badge, Button, Card, Confirm, Empty, Spinner, useToast } from "../ui";
import { AddAccountModal, AddProviderModal, SetCredentialModal, type CatalogEntry } from "./provider-modals";

interface Account {
  id: string;
  label: string;
  authKind: string;
  hasCredential: boolean;
  priority: number;
  weight: number;
  enabled: boolean;
  quotaTotal: number | null;
  quotaUsed: number | null;
  lastUsedAt: string | null;
  healthy: boolean;
  cooldownUntil: number | null;
  latencyMs: number | null;
}

interface Provider {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  enabled: boolean;
  supportsOAuth: boolean;
  supportsModelDiscovery: boolean;
  accounts: Account[];
}

export default function Providers() {
  const toast = useToast();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [accountFor, setAccountFor] = useState<Provider | null>(null);
  const [credentialFor, setCredentialFor] = useState<{ title: string; accountId: string } | null>(null);
  const [deleting, setDeleting] = useState<Provider | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<{ label: string; id: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const [providerResult, catalogResult] = await Promise.all([
        api.get<{ providers: Provider[] }>("/admin/api/providers"),
        api.get<{ providers: CatalogEntry[] }>("/admin/api/providers/catalog"),
      ]);
      setProviders(providerResult.providers);
      setCatalog(catalogResult.providers);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Failed to load providers", "bad");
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
          <h1>Providers</h1>
          <p>Provider accounts, encrypted credentials, model discovery and connectivity tests.</p>
        </div>
        <Button variant="primary" onClick={() => setAdding(true)}>Add provider</Button>
      </div>

      {loading ? (
        <div className="row"><Spinner /><span className="muted">Loading providers…</span></div>
      ) : providers.length === 0 ? (
        <Empty title="No providers configured" action={<Button variant="primary" onClick={() => setAdding(true)}>Add your first provider</Button>}>
          Add an upstream provider and at least one account credential to start routing.
        </Empty>
      ) : (
        <div className="stack">
          {providers.map((provider) => (
            <Card
              key={provider.id}
              title={
                <span className="row" style={{ gap: 8 }}>
                  {provider.name}
                  <Badge tone={provider.enabled ? "good" : "warn"}>{provider.enabled ? "enabled" : "disabled"}</Badge>
                  <Badge>{provider.protocol}</Badge>
                </span>
              }
              subtitle={<span className="mono">{provider.baseUrl}</span>}
              actions={
                <>
                  <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/admin/api/providers/${provider.id}`, { enabled: !provider.enabled }), "Provider updated")}>
                    {provider.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button size="sm" onClick={() => setAccountFor(provider)}>Add account</Button>
                  {provider.supportsModelDiscovery && (
                    <Button size="sm" onClick={() => act(() => api.post(`/admin/api/providers/${provider.id}/discover`), "Model discovery complete")}>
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
                    }}>Connect OAuth</Button>
                  )}
                  <Button size="sm" variant="danger" onClick={() => setDeleting(provider)}>Delete</Button>
                </>
              }
            >
              {provider.accounts.length === 0 ? (
                <Empty title="No accounts">Add an account with an API key to enable routing for this provider.</Empty>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th scope="col">Account</th><th scope="col">Status</th><th scope="col">Credential</th><th scope="col">Priority</th><th scope="col">Weight</th><th scope="col">Quota</th><th scope="col">Latency</th><th scope="col" className="right">Actions</th></tr>
                    </thead>
                    <tbody>
                      {provider.accounts.map((account) => (
                        <tr key={account.id}>
                          <td data-label="Account">
                            <div>{account.label}</div>
                            <div className="faint mono" style={{ fontSize: 11 }}>{account.authKind}</div>
                          </td>
                          <td data-label="Status">
                            {!account.enabled ? <Badge tone="warn">disabled</Badge>
                              : account.cooldownUntil && account.cooldownUntil > Date.now() ? <Badge tone="warn">cooling down</Badge>
                              : account.healthy ? <Badge tone="good">healthy</Badge> : <Badge tone="bad">unhealthy</Badge>}
                          </td>
                          <td data-label="Credential">{account.hasCredential ? <Badge tone="info">set</Badge> : <Badge tone="bad">missing</Badge>}</td>
                          <td className="mono" data-label="Priority">{account.priority}</td>
                          <td className="mono" data-label="Weight">{account.weight}</td>
                          <td className="mono muted" data-label="Quota">{account.quotaTotal ? `${account.quotaUsed ?? 0}/${account.quotaTotal}` : "—"}</td>
                          <td className="mono muted" data-label="Latency">{account.latencyMs ? `${account.latencyMs} ms` : "—"}</td>
                          <td className="right">
                            <div className="row" style={{ justifyContent: "flex-end" }}>
                              <Button size="sm" variant="ghost" onClick={() => setCredentialFor({ title: `${provider.name} / ${account.label}`, accountId: account.id })}>Set key</Button>
                              <Button size="sm" variant="ghost" onClick={() => act(() => api.post(`/admin/api/accounts/${account.id}/test`), "Connectivity test finished")}>Test</Button>
                              <Button size="sm" variant="ghost" onClick={() => act(() => api.patch(`/admin/api/accounts/${account.id}`, { enabled: !account.enabled }), "Account updated")}>
                                {account.enabled ? "Disable" : "Enable"}
                              </Button>
                              <button type="button" className="link-danger" onClick={() => setDeletingAccount({ label: account.label, id: account.id })}>Remove</button>
                            </div>
                            <div className="faint" style={{ fontSize: 11 }}>last used {timeAgo(account.lastUsedAt)}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {adding && (
        <AddProviderModal catalog={catalog} onClose={() => setAdding(false)} onCreated={async () => { setAdding(false); await load(); }} />
      )}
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
          title={`Delete ${deleting.name}?`}
          message="This removes the provider, its accounts, models and stored credentials."
          confirmLabel="Delete provider"
          onClose={() => setDeleting(null)}
          onConfirm={() => act(() => api.del(`/admin/api/providers/${deleting.id}`), "Provider deleted")}
        />
      )}
      {deletingAccount && (
        <Confirm
          danger
          title={`Remove ${deletingAccount.label}?`}
          message="Requests will stop routing to this account immediately."
          confirmLabel="Remove account"
          onClose={() => setDeletingAccount(null)}
          onConfirm={() => act(() => api.del(`/admin/api/accounts/${deletingAccount.id}`), "Account removed")}
        />
      )}
    </div>
  );
}
