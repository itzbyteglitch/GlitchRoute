#!/usr/bin/env node
/**
 * Post-deploy verification.
 *
 * Compares the Worker as it is now against the snapshot the preflight took before the upload, so a
 * deploy that quietly dropped a binding, a secret or a var is caught immediately instead of on the
 * next request. Also fetches /health from the deployed Worker.
 *
 *   pnpm cf:verify
 *   pnpm cf:verify --url https://example.workers.dev
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { api, bindingSummary, liveDomains, liveSecretNames, liveWorker, requireAccount, installFailureHandler } from "./lib/cf.mjs";

installFailureHandler();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const urlFlag = args.indexOf("--url");
const explicitUrl = urlFlag === -1 ? null : args[urlFlag + 1];

const baseline = JSON.parse(await readFile(path.join(root, ".wrangler", "preflight.json"), "utf8"));
const { account } = requireAccount();
const workerName = baseline.worker;

const live = await liveWorker(account, workerName);
const secrets = await liveSecretNames(account, workerName);

const liveBindings = new Set((live.bindings ?? []).map((binding) => `${binding.type}:${binding.name ?? binding.class_name}`));
const missing = (baseline.bindings ?? [])
  .map((binding) => `${binding.type}:${binding.name}`)
  .filter((key) => !liveBindings.has(key));
const missingSecrets = (baseline.secrets ?? []).filter((name) => !secrets.includes(name));

console.log(`Worker ${workerName}, verified ${new Date().toISOString()}`);
for (const row of bindingSummary(live)) console.log(`  ${row.kind.padEnd(24)} ${row.name.padEnd(14)} ${row.detail}`);
console.log(`  secrets                  ${secrets.join(", ") || "(none)"}`);

let url = explicitUrl;
if (!url) {
  // The custom domain is where the deployment actually answers; workers.dev is only a fallback for
  // a Worker that has no domain yet.
  const domains = await liveDomains(account, workerName).catch(() => []);
  if (domains.length) url = `https://${domains[0]}`;
}
if (!url) {
  try {
    const subdomain = await api(`/accounts/${account}/workers/subdomain`);
    if (subdomain?.subdomain) url = `https://${workerName}.${subdomain.subdomain}.workers.dev`;
  } catch {
    // Subdomain lookup is best-effort; --url covers the rest.
  }
}

let health = "skipped (no URL)";
if (url) {
  const response = await fetch(`${url.replace(/\/$/, "")}/health`, { headers: { "cache-control": "no-store" } }).catch(() => null);
  health = response ? `${response.status} ${response.statusText}` : "unreachable";
}

const failures = [];
if (missing.length) failures.push(`bindings disappeared: ${missing.join(", ")}`);
if (missingSecrets.length) failures.push(`secrets disappeared: ${missingSecrets.join(", ")}`);
if (url && !/^2/.test(health)) failures.push(`/health returned ${health} at ${url}`);

if (failures.length) {
  console.error("\nverification failed:");
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  console.error("\nThe Worker is deployed but not healthy. Roll back with `wrangler rollback` and fix the configuration.");
  process.exit(1);
}

console.log(`\nverification passed: bindings and secrets intact, /health ${health}`);
