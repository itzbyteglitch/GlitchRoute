#!/usr/bin/env node
/**
 * Writes wrangler.jsonc from the tracked template.
 *
 * The template holds the structure; this script supplies the two account-specific values. Ids come
 * from environment variables, or from the live Worker with --from-remote, which is the point: the
 * person deploying never copies an id out of the dashboard by hand, and no id is ever committed.
 *
 *   pnpm cf:config --from-remote
 *   CF_D1_DATABASE_ID=… CF_KV_NAMESPACE_ID=… pnpm cf:config
 */
import { readFile, writeFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { liveWorker, mask, requireAccount, fail, installFailureHandler } from "./lib/cf.mjs";

installFailureHandler();

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const templatePath = path.join(root, "wrangler.jsonc.example");
const targetPath = path.join(root, "wrangler.jsonc");

const args = new Set(process.argv.slice(2));
const fromRemote = args.has("--from-remote");
const force = args.has("--force");

const exists = await access(targetPath).then(() => true, () => false);
if (exists && !force) {
  fail("wrangler.jsonc already exists", "Pass --force to overwrite it, or edit it directly.");
}

let d1 = process.env.CF_D1_DATABASE_ID;
let kv = process.env.CF_KV_NAMESPACE_ID;

if (fromRemote) {
  const { account } = requireAccount();
  const name = process.env.CF_WORKER_NAME ?? "glitchroute";
  const settings = await liveWorker(account, name);
  const bindings = settings.bindings ?? [];
  d1 = bindings.find((entry) => entry.type === "d1" && entry.name === "DB")?.id ?? d1;
  kv = bindings.find((entry) => entry.type === "kv_namespace" && entry.name === "CACHE")?.namespace_id ?? kv;
  if (!d1 || !kv) {
    fail(`The live Worker "${name}" does not expose both DB and CACHE bindings`, "Check the Worker name, or set CF_D1_DATABASE_ID and CF_KV_NAMESPACE_ID explicitly.");
  }
}

if (!d1 || !kv) {
  fail("Missing database or namespace id", "Set CF_D1_DATABASE_ID and CF_KV_NAMESPACE_ID, or pass --from-remote to read them from the live Worker.");
}
if (d1.startsWith("REPLACE_") || kv.startsWith("REPLACE_")) {
  fail("Placeholder id supplied", "Use a real id, or --from-remote.");
}

const template = await readFile(templatePath, "utf8");
const rendered = template
  .replace("REPLACE_WITH_D1_DATABASE_ID", d1)
  .replace("REPLACE_WITH_KV_NAMESPACE_ID", kv);

await writeFile(targetPath, rendered, "utf8");
console.log(`wrote wrangler.jsonc (DB ${mask(d1)}, CACHE ${mask(kv)})`);
