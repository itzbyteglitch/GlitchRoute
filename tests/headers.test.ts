import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

/** Parses Cloudflare `_headers`: path -> header map. */
function parseHeaders(source: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> | null = null;
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (!raw.startsWith(" ") && !raw.startsWith("\t")) {
      current = {};
      rules.set(line, current);
      continue;
    }
    const separator = line.indexOf(":");
    if (current && separator > 0) {
      current[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
    }
  }
  return rules;
}

describe("static asset headers", () => {
  const rules = parseHeaders(read("apps/dashboard/public/_headers"));
  const global = rules.get("/*") ?? {};

  it("sends a strict CSP to every static response", () => {
    const csp = global["content-security-policy"] ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(global["x-frame-options"]).toBe("DENY");
    expect(global["x-content-type-options"]).toBe("nosniff");
    expect(global["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });

  it.each(["/", "/index.html", "/docs", "/signin", "/control", "/playground"])(
    "revalidates the HTML shell at %s",
    (path) => {
      expect(rules.get(path)?.["cache-control"]).toBe("public, max-age=0, must-revalidate");
    },
  );

  it("keeps hashed bundles immutable and brand assets cacheable", () => {
    expect(rules.get("/assets/*")?.["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(rules.get("/brand/*")?.["cache-control"]).toBe("public, max-age=604800");
    expect(rules.get("/fonts/*")?.["cache-control"]).toBe("public, max-age=604800");
  });
});

describe("worker routing", () => {
  // The tracked template carries the routing structure; the real config is gitignored.
  const config = read("wrangler.jsonc.example");
  const workerFirst = [...config.matchAll(/^\s*"(\/[^"]*)",?$/gm)].map((match) => match[1]);

  it("keeps static traffic off the Worker", () => {
    expect(workerFirst).not.toContain("/assets/*");
    expect(workerFirst).not.toContain("/*");
    expect(workerFirst).not.toContain("/.well-known/*");
  });

  it("still routes the API surface through the Worker", () => {
    for (const path of ["/v1/*", "/v1beta/*", "/admin/*", "/api/*", "/health", "/mcp", "/a2a"]) {
      expect(workerFirst).toContain(path);
    }
  });
});

describe("shell CSP compatibility", () => {
  const html = read("apps/dashboard/index.html");

  it("loads the theme bootstrap as a same-origin script", () => {
    expect(html).toContain('<script src="/theme-init.js"></script>');
  });

  it("has no inline script that script-src 'self' would block", () => {
    expect(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/.test(html)).toBe(false);
  });
});

describe("public examples", () => {
  const landing = read("apps/dashboard/src/pages/Landing.tsx");
  const docs = read("apps/dashboard/src/pages/Docs.tsx");
  const readme = read("README.md");

  it("uses placeholders instead of the live host in copyable examples", () => {
    for (const source of [landing, docs, readme]) {
      expect(source).not.toContain("https://glitchroute.itzbyteglitch.workers.dev/v1");
      expect(source).not.toContain("sk_gr_...");
    }
    expect(docs).toContain("YOUR_GLITCHROUTE_DOMAIN");
    expect(docs).toContain("YOUR_GLITCHROUTE_API_KEY");
  });
});
