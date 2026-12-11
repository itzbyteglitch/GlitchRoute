import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CORS_HEADERS, stripCors } from "../apps/gateway/src/http";

describe("admin CORS policy", () => {
  it("drops every CORS header while keeping status and body", async () => {
    const original = new Response('{"ok":true}', {
      status: 201,
      headers: { ...CORS_HEADERS, "content-type": "application/json" },
    });
    const stripped = stripCors(original);

    for (const name of Object.keys(CORS_HEADERS)) {
      expect(stripped.headers.get(name)).toBeNull();
    }
    expect(stripped.status).toBe(201);
    expect(await stripped.text()).toBe('{"ok":true}');
  });

  it("leaves non-CORS headers alone", () => {
    const stripped = stripCors(
      new Response(null, {
        status: 204,
        headers: { ...CORS_HEADERS, "x-content-type-options": "nosniff", "cache-control": "no-store" },
      }),
    );
    expect(stripped.headers.get("x-content-type-options")).toBe("nosniff");
    expect(stripped.headers.get("cache-control")).toBe("no-store");
  });

  it("is a no-op on a response that never had a CORS grant", () => {
    const stripped = stripCors(new Response("plain", { status: 200 }));
    expect(stripped.status).toBe(200);
    expect([...stripped.headers.keys()]).toEqual(["content-type"]);
  });

  it("keeps the gateway API open to browser clients", () => {
    expect(CORS_HEADERS["access-control-allow-origin"]).toBe("*");
    expect(CORS_HEADERS["access-control-allow-headers"]).toContain("authorization");
  });
});

describe("gateway applies the policy to every admin response", () => {
  const source = readFileSync(resolve(__dirname, "../apps/gateway/src/index.ts"), "utf8");

  it("strips CORS from the admin collection handler", () => {
    expect(source).toContain("stripCors(securityHeaders(await handleAdminRoutes(");
  });

  it("strips CORS from the admin root document", () => {
    expect(source).toContain('if (url.pathname === "/admin/api" || url.pathname === "/admin/api/")');
    expect(source).toMatch(/stripCors\(\s*securityHeaders\(/);
  });

  it("strips CORS from admin error responses thrown past the router", () => {
    expect(source).toContain('url.pathname.startsWith("/admin/") ? stripCors(response) : response');
  });

  it("answers admin preflights without a grant", () => {
    expect(source).toContain('url.pathname.startsWith("/admin/") ? new Response(null, { status: 204 })');
  });
});
