import { GatewayError } from "@glitchroute/shared";
import { allSettings, recordAudit } from "@glitchroute/storage";
import type { Env } from "./env";

/**
 * Daily spend ceiling. Quotas already stop a single key from running away; this stops the whole
 * installation, and it can warn a human over a webhook before the ceiling is reached.
 */

export interface BudgetPolicy {
  dailyUsd: number;
  hardStop: boolean;
  webhook: string | null;
}

export async function budgetPolicy(env: Env): Promise<BudgetPolicy> {
  const settings = await allSettings(env.DB);
  const dailyUsd = Number(settings["budget.daily_usd"] ?? 0);
  return {
    dailyUsd: Number.isFinite(dailyUsd) && dailyUsd > 0 ? dailyUsd : 0,
    hardStop: settings["budget.hard_stop"] === "true",
    webhook: settings["budget.alert_webhook"]?.trim() || null,
  };
}

export async function todaySpend(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(cost_usd), 0) AS spend FROM usage_records WHERE substr(created_at, 1, 10) = date('now')",
  ).first<{ spend: number }>();
  return Number(row?.spend ?? 0);
}

/** Throws before the request is routed when the ceiling is already spent. */
export async function enforceBudget(env: Env, policy: BudgetPolicy): Promise<void> {
  if (!policy.hardStop || policy.dailyUsd <= 0) return;
  const spent = await todaySpend(env);
  if (spent < policy.dailyUsd) return;
  throw new GatewayError(
    "quota_exceeded",
    `Daily budget of $${policy.dailyUsd.toFixed(2)} is spent ($${spent.toFixed(2)}). Raise budget.daily_usd in Settings or turn off the hard stop.`,
    { retryable: false },
  );
}

/**
 * Fires the webhook at most once per day and per threshold, so a busy gateway cannot spam the
 * channel it is trying to warn.
 */
export async function notifyBudget(
  env: Env,
  policy: BudgetPolicy,
  spent: number,
  threshold: number,
): Promise<void> {
  if (!policy.webhook) return;
  const day = new Date().toISOString().slice(0, 10);
  const key = `budget:${day}:${threshold}`;
  if (await env.CACHE.get(key)) return;
  await env.CACHE.put(key, "1", { expirationTtl: 86_400 });
  const payload = {
    text: `GlitchRoute budget alert: $${spent.toFixed(2)} spent today against a $${policy.dailyUsd.toFixed(2)} daily budget (${Math.round(
      (spent / policy.dailyUsd) * 100,
    )}%).${policy.hardStop ? " The hard stop will reject further requests." : ""}`,
    spent_usd: Number(spent.toFixed(4)),
    budget_usd: policy.dailyUsd,
    threshold,
  };
  try {
    const response = await fetch(policy.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    await recordAudit(env.DB, {
      actor: "system",
      action: "budget.alert",
      target: String(threshold),
      detail: { status: response.status, spent },
    });
  } catch (error) {
    await recordAudit(env.DB, {
      actor: "system",
      action: "budget.alert_failed",
      target: String(threshold),
      detail: { message: error instanceof Error ? error.message : "webhook failed" },
    });
  }
}

/** Warn at 80% and again at 100% of the ceiling. */
export async function checkBudgetAlerts(env: Env, policy: BudgetPolicy, spent: number): Promise<void> {
  if (policy.dailyUsd <= 0) return;
  const ratio = spent / policy.dailyUsd;
  if (ratio >= 1) await notifyBudget(env, policy, spent, 100);
  else if (ratio >= 0.8) await notifyBudget(env, policy, spent, 80);
}
