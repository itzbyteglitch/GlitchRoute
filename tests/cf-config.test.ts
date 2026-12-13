import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { describeBindings, parseJsonc } from "../scripts/lib/jsonc.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const example = readFileSync(path.join(root, "wrangler.jsonc.example"), "utf8");
const envSource = readFileSync(path.join(root, "apps/gateway/src/env.ts"), "utf8");

function envKeys(): string[] {
  const body = /export interface Env \{([\s\S]*?)\n\}/.exec(envSource)?.[1] ?? "";
  return [...body.matchAll(/^\s{2}([A-Z_][A-Z0-9_]*)\??:/gm)].map((match) => match[1] as string);
}

describe("public entry point", () => {
  it("pins the workers.dev route and preview URLs off", () => {
    // Wrangler re-enables both on every upload, so a Worker with a custom domain would silently
    // regain a second address.
    const config = parseJsonc(example);
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
  });
});

describe("wrangler.jsonc.example", () => {
  it("parses as JSONC", () => {
    const config = parseJsonc(example);
    expect(config.name).toBe("glitchroute");
    expect(config.compatibility_date).toBe("2026-12-01");
  });

  it("carries no account-specific identifiers", () => {
    // A UUID or a 32-character hex string here means a real id was pasted into a tracked file.
    expect(example).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(example).not.toMatch(/\b[0-9a-f]{32}\b/i);
    expect(example).toContain("REPLACE_WITH_D1_DATABASE_ID");
    expect(example).toContain("REPLACE_WITH_KV_NAMESPACE_ID");
  });

  it("keeps every binding name in the Env contract", () => {
    const names = new Set(envKeys());
    const bindings = describeBindings(parseJsonc(example));
    const declared = [
      ...bindings.d1.map((entry) => entry.binding),
      ...bindings.kv.map((entry) => entry.binding),
      ...bindings.durableObjects.map((entry) => entry.binding),
      ...bindings.ai,
      ...bindings.assets,
      ...bindings.vars,
    ];
    expect(declared.length).toBeGreaterThan(0);
    for (const name of declared) expect(names.has(name), `${name} is not in apps/gateway/src/env.ts`).toBe(true);
  });

  it("keeps dashboard-managed vars alive across a deploy", () => {
    expect(parseJsonc(example).keep_vars).toBe(true);
  });

  it("declares the Durable Object migration, which the dashboard cannot apply", () => {
    const config = parseJsonc(example);
    expect(config.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["Coordinator"] }]);
  });
});

describe("parseJsonc", () => {
  it("strips line and block comments", () => {
    expect(parseJsonc('{ // note\n "a": 1, /* block */ "b": 2 }')).toEqual({ a: 1, b: 2 });
  });

  it("keeps comment markers inside strings", () => {
    expect(parseJsonc('{ "url": "https://example.com/a//b" }')).toEqual({ url: "https://example.com/a//b" });
  });

  it("drops trailing commas", () => {
    expect(parseJsonc('{ "a": [1, 2,], "b": {"c": 3,}, }')).toEqual({ a: [1, 2], b: { c: 3 } });
  });

  it("survives an escaped quote before a comment", () => {
    expect(parseJsonc('{ "a": "say \\"hi\\"", // done\n "b": 2 }')).toEqual({ a: 'say "hi"', b: 2 });
  });
});
