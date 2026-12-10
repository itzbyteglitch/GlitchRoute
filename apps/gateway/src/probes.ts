import { allSettings, listAccounts, listProviders, recordAudit, upsertHealth } from "@glitchroute/storage";
import { getCooldown, setCooldown } from "./coordination";
import { credentialForAccount, definitionForProvider } from "./services/providers";
import { usesBinding } from "./execution/binding";
import type { Env } from "./env";

/**
 * Active health probes. Passive detection only notices a dead credential when a paying request
 * fails; a cheap `GET /models` on every enabled account keeps the pool honest without spending
 * tokens.
 */

export interface ProbeResult {
  providerId: string;
  accountId: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  message?: string;
}

const PROBE_TIMEOUT_MS = 10_000;

export async function probesEnabled(env: Env): Promise<boolean> {
  const settings = await allSettings(env.DB);
  return settings["health.probes_enabled"] !== "false";
}

export async function probeAccounts(env: Env): Promise<ProbeResult[]> {
  const [providers, accounts] = await Promise.all([listProviders(env.DB), listAccounts(env.DB)]);
  const byId = new Map(providers.map((provider) => [provider.id, provider]));
  const targets = accounts.filter((account) => account.enabled);
  const results = await Promise.all(
    targets.map(async (account): Promise<ProbeResult | null> => {
      const provider = byId.get(account.provider_id);
      if (!provider || !provider.enabled) return null;
      const definition = definitionForProvider(provider);
      // Binding providers cannot be probed from a scheduled handler without spending neurons.
      if (usesBinding(definition)) return null;
      const url = `${provider.base_url.replace(/\/+$/, "")}${definition.modelsPath || "/models"}`;
      const started = Date.now();
      try {
        const credential = await credentialForAccount(env, provider, account);
        const headers: Record<string, string> = { accept: "application/json" };
        if (credential.apiKey) headers.authorization = `Bearer ${credential.apiKey}`;
        if (credential.accessToken) headers.authorization = `Bearer ${credential.accessToken}`;
        const response = await fetch(url, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        const latencyMs = Date.now() - started;
        const ok = response.ok || response.status === 405 || response.status === 404;
        await upsertHealth(env.DB, {
          providerId: provider.id,
          accountId: account.id,
          ok,
          latencyMs,
        });
        if (response.status === 401 || response.status === 403) {
          const cooldownMs = 600_000;
          await setCooldown(env, provider.id, account.id, cooldownMs);
        } else if (ok) {
          const cooldownUntil = await getCooldown(env, provider.id, account.id);
          if (cooldownUntil > Date.now()) await setCooldown(env, provider.id, account.id, 0);
        }
        return {
          providerId: provider.id,
          accountId: account.id,
          ok,
          status: response.status,
          latencyMs,
          message: ok ? undefined : `probe returned ${response.status}`,
        };
      } catch (error) {
        const latencyMs = Date.now() - started;
        await upsertHealth(env.DB, { providerId: provider.id, accountId: account.id, ok: false, latencyMs });
        return {
          providerId: provider.id,
          accountId: account.id,
          ok: false,
          status: 0,
          latencyMs,
          message: error instanceof Error ? error.message : "probe failed",
        };
      }
    }),
  );
  const completed = results.filter((result): result is ProbeResult => result !== null);
  if (completed.some((result) => !result.ok)) {
    await recordAudit(env.DB, {
      actor: "system",
      action: "health.probe",
      target: "accounts",
      detail: { failed: completed.filter((result) => !result.ok).map((result) => result.accountId) },
    });
  }
  return completed;
}
