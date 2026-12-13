#!/usr/bin/env node
/**
 * Deployment preflight.
 *
 * Runs before `wrangler deploy` and refuses to continue when the deploy would damage production:
 * a binding that points at a different resource, a missing secret, a missing local build, or a
 * Worker name that does not match the one being inspected. It prints exactly what it is about to
 * touch, then asks for confirmation.
 *
 *   pnpm cf:preflight            check, then ask for confirmation
 *   pnpm cf:preflight --check    check only, never prompts (CI and dry runs)
 *   pnpm cf:preflight --yes      check, skip the prompt (used by pnpm deploy)
 */
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { api, bindingSummary, fail, liveDomains, liveSecretNames, liveWorker, mask, readConfig, requireAccount, installFailureHandler } from "./lib/cf.mjs";
import { describeBindings } from "./lib/jsonc.mjs";

installFailureHandler();

/** Runtime contract from apps/gateway/src/env.ts: the Worker cannot start without these. */
const REQUIRED_SECRETS = ["ENCRYPTION_KEY", "SESSION_SECRET"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const checkOnly = args.has("--check");
const assumeYes = args.has("--yes") || process.env.CF_DEPLOY_CONFIRM === "1";

const problems = [];
const notes = [];

function problem(message, hint) {
  problems.push({ message, hint });
}

const config = await readConfig(path.join(root, "wrangler.jsonc"));
const workerName = config.name;
if (!workerName) problem("wrangler.jsonc has no worker name", "Set \"name\" in wrangler.jsonc.");

const expected = describeBindings(config);
const placeholders = JSON.stringify(config).match(/REPLACE_WITH_[A-Z_]+/g);
if (placeholders) {
  problem(`wrangler.jsonc still contains placeholders: ${[...new Set(placeholders)].join(", ")}`, "Run `pnpm cf:config --from-remote` to fill them from the live Worker.");
}

const assetsIndex = path.join(root, "apps/dashboard/dist/index.html");
const built = await access(assetsIndex).then(() => true, () => false);
if (!built) problem("apps/dashboard/dist/index.html is missing", "Run `GLITCHROUTE_PUBLIC_MODE=1 pnpm build` before deploying, or use `pnpm deploy` which builds first.");

const { account } = requireAccount();

// The Worker may not exist yet on a first deploy; everything else must.
let live = null;
let liveSecrets = [];
try {
  live = await liveWorker(account, workerName);
  liveSecrets = await liveSecretNames(account, workerName);
} catch (error) {
  if (String(error.message).includes("404") || /not found/i.test(String(error.message))) {
    notes.push(`Worker "${workerName}" does not exist yet: this will be a first deployment.`);
  } else {
    throw error;
  }
}

for (const entry of expected.d1) {
  if (!entry.id || String(entry.id).startsWith("REPLACE_")) {
    problem(`D1 binding ${entry.binding} has no database id`, "Run `pnpm cf:config --from-remote`.");
    continue;
  }
  try {
    const database = await api(`/accounts/${account}/d1/database/${entry.id}`);
    if (database.name !== entry.name) {
      problem(
        `D1 binding ${entry.binding} points at "${database.name}" but the config calls it "${entry.name}"`,
        "Confirm the database id: binding to the wrong database writes production data to the wrong place.",
      );
    }
  } catch (error) {
    problem(`D1 database for binding ${entry.binding} (${mask(entry.id)}) is not reachable`, `${error.message}. Check the id, or that the token can read D1.`);
  }
}

for (const entry of expected.kv) {
  if (!entry.id || String(entry.id).startsWith("REPLACE_")) {
    problem(`KV binding ${entry.binding} has no namespace id`, "Run `pnpm cf:config --from-remote`.");
    continue;
  }
  try {
    await api(`/accounts/${account}/storage/kv/namespaces/${entry.id}`);
  } catch (error) {
    problem(`KV namespace for binding ${entry.binding} (${mask(entry.id)}) is not reachable`, `${error.message}. Check the id, or that the token can read KV.`);
  }
}

if (live) {
  const liveBindings = live.bindings ?? [];
  const findLive = (kind, name) =>
    liveBindings.find((binding) => binding.type === kind && (binding.name === name || binding.class_name === name));

  for (const entry of expected.d1) {
    const current = findLive("d1", entry.binding);
    if (!current) problem(`The live Worker has no ${entry.binding} binding`, "Deploying now would create it; confirm this is a new binding and not a rename.");
    else if (current.id !== entry.id) {
      problem(
        `Binding ${entry.binding} is ${mask(current.id)} in production but ${mask(entry.id)} in wrangler.jsonc`,
        "This deploy would rebind production to a different database. Fix the config before continuing.",
      );
    }
  }
  for (const entry of expected.kv) {
    const current = findLive("kv_namespace", entry.binding);
    if (!current) problem(`The live Worker has no ${entry.binding} binding`, "Confirm this is intentional before deploying.");
    else if (current.namespace_id !== entry.id) {
      problem(
        `Binding ${entry.binding} is ${mask(current.namespace_id)} in production but ${mask(entry.id)} in wrangler.jsonc`,
        "This deploy would rebind production to a different namespace.",
      );
    }
  }
  for (const entry of expected.durableObjects) {
    if (!findLive("durable_object_namespace", entry.className)) {
      notes.push(`Durable Object ${entry.className} is not bound yet; the migration in wrangler.jsonc will create it.`);
    }
  }
  for (const name of expected.ai) {
    if (!findLive("ai", name)) problem(`The live Worker has no ${name} binding`, "Add `\"ai\": { \"binding\": \"AI\" }` to wrangler.jsonc.");
  }
  for (const name of expected.vars) {
    if (!findLive("plain_text", name)) notes.push(`Var ${name} is not set in production yet; this deploy adds it.`);
  }

  const extra = liveBindings
    .filter((binding) => ["d1", "kv_namespace", "durable_object_namespace", "service", "ai", "r2_bucket"].includes(binding.type))
    .filter((binding) => {
      const name = binding.name ?? binding.class_name;
      return ![...expected.d1, ...expected.kv, ...expected.durableObjects].some((entry) => entry.binding === name)
        && !expected.ai.includes(name)
        && !expected.services.some((entry) => entry.binding === name);
    })
    .map((binding) => `${binding.name ?? binding.class_name} (${binding.type})`);
  if (extra.length) {
    problem(
      `Production has bindings wrangler.jsonc does not declare: ${extra.join(", ")}`,
      "Wrangler replaces the binding set on upload, so this deploy would delete them. Declare them in wrangler.jsonc first.",
    );
  }

  for (const name of REQUIRED_SECRETS) {
    if (!liveSecrets.includes(name)) problem(`Secret ${name} is missing from the Worker`, `wrangler secret put ${name}`);
  }

  // A Worker with a custom domain has one intended address. Wrangler enables the workers.dev route
  // and preview URLs on every upload unless the config pins them off, so an unpinned config quietly
  // resurrects a second hostname for the same deployment.
  const domains = await liveDomains(account, workerName).catch(() => []);
  if (domains.length) {
    if (config.workers_dev !== false) {
      problem(
        `Production answers on ${domains.join(", ")} but wrangler.jsonc does not set "workers_dev": false`,
        "Wrangler re-enables the workers.dev route on upload, which gives the same Worker a second address. Pin it off in wrangler.jsonc.",
      );
    }
    if (config.preview_urls !== false) {
      problem(
        `Production answers on ${domains.join(", ")} but wrangler.jsonc does not set "preview_urls": false`,
        "Wrangler enables preview URLs on upload, which publishes every deployment on a workers.dev host. Pin it off in wrangler.jsonc.",
      );
    }
  }
  for (const hostname of domains) notes.push(`Custom domain ${hostname} is served by this Worker (dashboard-managed).`);
}

const target = [
  `worker      ${workerName}`,
  `account     ${process.env.CLOUDFLARE_ACCOUNT_ID ? mask(process.env.CLOUDFLARE_ACCOUNT_ID) : "(unset)"}`,
  `config      wrangler.jsonc (local, gitignored)`,
  `compat      ${config.compatibility_date}`,
  `bindings    ${[...expected.d1, ...expected.kv, ...expected.durableObjects].map((entry) => entry.binding).join(", ")}${expected.ai.length ? ", " + expected.ai.join(", ") : ""}`,
  `secrets     ${liveSecrets.join(", ") || "(none yet)"}`,
  `vars        ${Object.entries(config.vars ?? {}).map(([key, value]) => `${key}=${value}`).join(", ")}`,
];

console.log("Deployment target\n" + target.map((line) => `  ${line}`).join("\n"));
if (live) {
  console.log("\nLive bindings");
  for (const row of bindingSummary(live)) console.log(`  ${row.kind.padEnd(24)} ${row.name.padEnd(14)} ${row.detail}`);
}
for (const note of notes) console.log(`\nnote: ${note}`);

if (problems.length) {
  console.error("\npreflight failed:");
  for (const entry of problems) {
    console.error(`  ✗ ${entry.message}`);
    if (entry.hint) console.error(`    → ${entry.hint}`);
  }
  process.exit(1);
}

console.log("\npreflight passed: every binding, secret and build artefact matches this target.");

await mkdir(path.join(root, ".wrangler"), { recursive: true });
await writeFile(
  path.join(root, ".wrangler", "preflight.json"),
  JSON.stringify(
    {
      worker: workerName,
      account: mask(process.env.CLOUDFLARE_ACCOUNT_ID ?? ""),
      checkedAt: new Date().toISOString(),
      bindings: (live?.bindings ?? []).map((binding) => ({ type: binding.type, name: binding.name ?? binding.class_name })),
      secrets: liveSecrets,
    },
    null,
    2,
  ),
  "utf8",
);

if (checkOnly || assumeYes) process.exit(0);
if (!process.stdin.isTTY) {
  fail("Refusing to continue without confirmation", "Re-run with --yes, or set CF_DEPLOY_CONFIRM=1 in the deploying shell.");
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question(`\nDeploy to ${workerName} in production? Type the worker name to continue: `);
rl.close();
if (answer.trim() !== workerName) {
  console.error("aborted: the worker name did not match");
  process.exit(1);
}
