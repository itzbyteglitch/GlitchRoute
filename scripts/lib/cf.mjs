/**
 * Shared Cloudflare plumbing for the config and deployment scripts.
 *
 * Nothing here prints a full resource identifier: reports show a masked form so a pasted log never
 * carries an account id, database id or namespace id.
 */
import { readFile } from "node:fs/promises";
import { parseJsonc } from "./jsonc.mjs";

const API = "https://api.cloudflare.com/client/v4";

export function mask(value) {
  const text = String(value ?? "");
  if (text.length <= 12) return "…";
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

export function fail(message, hint) {
  const error = new Error(message);
  error.hint = hint;
  throw error;
}

/**
 * A configuration problem is a message and a fix, not a stack trace. Anything without a hint is a
 * genuine bug and keeps its stack.
 */
export function installFailureHandler() {
  const report = (error) => {
    if (error?.hint) {
      console.error(`✗ ${error.message}`);
      console.error(`  → ${error.hint}`);
    } else {
      console.error(error);
    }
    process.exit(1);
  };
  process.on("uncaughtException", report);
  process.on("unhandledRejection", report);
}

export function requireAccount() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token) {
    fail("CLOUDFLARE_API_TOKEN is not set", "Export a token with Workers Scripts:Read, D1:Read and Workers KV:Read (Workers Scripts:Edit to deploy).");
  }
  if (!account) {
    fail("CLOUDFLARE_ACCOUNT_ID is not set", "Copy the account id from the dashboard sidebar, or from `wrangler whoami`.");
  }
  return { token, account };
}

export async function api(path, { method = "GET", body } = {}) {
  const { token } = requireAccount();
  const response = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({ success: false, errors: [{ message: `HTTP ${response.status}` }] }));
  if (!response.ok || payload.success === false) {
    const detail = (payload.errors ?? []).map((entry) => entry.message ?? JSON.stringify(entry)).join("; ") || `HTTP ${response.status}`;
    fail(`Cloudflare API ${method} ${path} failed: ${detail}`);
  }
  return payload.result;
}

export async function readConfig(path) {
  const text = await readFile(path, "utf8").catch(() => {
    fail(`${path} not found`, "Run `pnpm cf:config` to write a local configuration from the template, or copy wrangler.jsonc.example and fill in your ids.");
  });
  return parseJsonc(text);
}

/** Live Worker settings: bindings, compatibility date, migrations and vars as deployed right now. */
export async function liveWorker(account, name) {
  const settings = await api(`/accounts/${account}/workers/scripts/${name}/settings`);
  return settings;
}

export async function liveDomains(account, workerName) {
  const domains = await api(`/accounts/${account}/workers/domains`);
  return (domains ?? []).filter((entry) => entry.service === workerName).map((entry) => entry.hostname);
}

export async function liveSecretNames(account, name) {
  const secrets = await api(`/accounts/${account}/workers/scripts/${name}/secrets`);
  return secrets.map((entry) => entry.name).sort();
}

export function bindingSummary(settings) {
  const rows = [];
  for (const binding of settings.bindings ?? []) {
    const kind = binding.type;
    const name = binding.name ?? binding.class_name ?? "?";
    if (kind === "d1") rows.push({ kind, name, detail: `database ${mask(binding.id)}` });
    else if (kind === "kv_namespace") rows.push({ kind, name, detail: `namespace ${mask(binding.namespace_id)}` });
    else if (kind === "durable_object_namespace") rows.push({ kind, name, detail: `class ${binding.class_name}` });
    else if (kind === "service") rows.push({ kind, name, detail: `service ${binding.service}` });
    else if (kind === "plain_text") rows.push({ kind, name, detail: `var ${binding.text === undefined ? "" : JSON.stringify(binding.text)}` });
    else if (kind === "secret_text") rows.push({ kind, name, detail: "secret" });
    else if (kind === "assets") rows.push({ kind, name, detail: "static assets" });
    else if (kind === "ai") rows.push({ kind, name, detail: "Workers AI" });
    else rows.push({ kind, name, detail: "" });
  }
  return rows;
}
