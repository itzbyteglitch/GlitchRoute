#!/usr/bin/env node
/**
 * Adversarial probe suite for a running GlitchRoute deployment.
 *
 *   node scripts/security-probe.mjs [baseUrl]
 *
 * Defaults to http://127.0.0.1:8791. Set GR_ADMIN_EMAIL / GR_ADMIN_PASSWORD to
 * exercise the authenticated surface; without them those probes report skipped
 * rather than passed.
 *
 * Every probe asserts a property that must hold in production. The suite exits
 * non-zero when any probe fails, so it can gate a deploy.
 */

import http from "node:http";

const BASE = (process.argv[2] ?? "http://127.0.0.1:8791").replace(/\/$/, "");
const EMAIL = process.env.GR_ADMIN_EMAIL ?? "";
const PASSWORD = process.env.GR_ADMIN_PASSWORD ?? "";
// GR_READ_ONLY=1 skips the probes that write (login throttling, provider creation),
// so the suite can be pointed at production without leaving traces.
const READ_ONLY = process.env.GR_READ_ONLY === "1";

const results = [];
let session = null;

function record(name, ok, detail, skipped = false) {
  results.push({ name, ok, detail, skipped });
  const label = skipped ? "SKIP" : ok ? "PASS" : "FAIL";
  console.log(`${label}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function expect(name, condition, detail) {
  record(name, Boolean(condition), detail);
}

async function probe(name, fn) {
  try {
    await fn();
  } catch (error) {
    record(name, false, `threw: ${error.message}`);
  }
}

async function call(path, init = {}) {
  const headers = { ...(init.headers ?? {}) };
  if (session) headers.cookie = session;
  return fetch(`${BASE}${path}`, { ...init, headers, redirect: "manual" });
}

async function login() {
  const response = await fetch(`${BASE}/admin/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (response.status !== 200) throw new Error(`login failed with ${response.status}`);
  const cookies = response.headers.getSetCookie?.() ?? [];
  session = cookies.map((cookie) => cookie.split(";")[0]).join("; ");
  const body = await response.json();
  return { cookies, csrfToken: body.csrfToken ?? "" };
}

function maskCookieValues(header) {
  return header.replace(/=[^;\n]+/g, "=…");
}

const HTML_ROUTES = ["/", "/docs", "/signin", "/control", "/playground"];

await probe("static responses carry the CSP and anti-framing headers", async () => {
  for (const route of HTML_ROUTES) {
    const response = await call(route);
    const csp = response.headers.get("content-security-policy") ?? "";
    const ok =
      response.status === 200 &&
      csp.includes("default-src 'self'") &&
      csp.includes("script-src 'self'") &&
      !csp.includes("'unsafe-eval'") &&
      response.headers.get("x-frame-options") === "DENY" &&
      response.headers.get("x-content-type-options") === "nosniff";
    expect(`headers on ${route}`, ok, `status ${response.status}`);
  }
});

await probe("no inline script survives the CSP", async () => {
  const html = await (await call("/")).text();
  const inline = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/i.test(html);
  expect("shell has no inline script", !inline, inline ? "inline script found" : "");
});

await probe("responses are cached only where intended", async () => {
  const stats = await call("/api/stats");
  const cache = stats.headers.get("cache-control") ?? "";
  expect("aggregate stats are cacheable", stats.status === 200 && /max-age=\d+/.test(cache), cache);

  const unauth = await call("/v1/models");
  const unauthCache = unauth.headers.get("cache-control") ?? "";
  expect("API errors are no-store", unauth.status === 401 && unauthCache.includes("no-store"), unauthCache);
});

await probe("unauthenticated admin calls are rejected", async () => {
  for (const [method, path] of [
    ["GET", "/admin/api/api-keys"],
    ["GET", "/admin/api/providers"],
    ["GET", "/admin/api/logs"],
    ["POST", "/admin/api/providers"],
  ]) {
    const response = await call(path, {
      method,
      headers: method === "POST" ? { "content-type": "application/json" } : {},
      body: method === "POST" ? "{}" : undefined,
    });
    expect(`${method} ${path} without a session`, [401, 403].includes(response.status), `status ${response.status}`);
  }
});

await probe("a forged session cookie is rejected", async () => {
  const response = await fetch(`${BASE}/admin/api/api-keys`, {
    headers: { cookie: "gr_admin_session=forged-value-not-in-d1" },
  });
  expect("forged session", [401, 403].includes(response.status), `status ${response.status}`);
});

await probe("anonymous key creation is impossible", async () => {
  const response = await call("/admin/api/api-keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "anon" }),
  });
  expect("anonymous key creation", [401, 403].includes(response.status), `status ${response.status}`);
});

await probe("error bodies do not leak internals", async () => {
  const responses = await Promise.all([
    call("/v1/models", { headers: { authorization: "Bearer sk_gr_totally-invalid" } }),
    call("/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }),
    call("/admin/api/nope"),
  ]);
  const bodies = await Promise.all(responses.map((response) => response.text()));
  const leaked = bodies.filter((body) =>
    /at\s+\w+\s+\(|\.ts:\d+|\/workspace\/|workerd|D1_ERROR|SQLITE|stack/i.test(body),
  );
  expect("no stack traces or paths in error bodies", leaked.length === 0, leaked[0]?.slice(0, 120));
});

await probe("malformed and oversized input is refused cleanly", async () => {
  const badJson = await call("/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer sk_gr_invalid" },
    body: "{not json",
  });
  expect("malformed JSON is a 4xx, never a 500", badJson.status >= 400 && badJson.status < 500, `status ${badJson.status}`);

  const huge = await call("/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer sk_gr_invalid" },
    body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "x".repeat(3_000_000) }] }),
  });
  expect("3 MB body is refused", [400, 401, 413].includes(huge.status), `status ${huge.status}`);
});

await probe("path traversal cannot escape the asset root", async () => {
  for (const path of [
    "/assets/../../wrangler.jsonc",
    "/assets/..%2f..%2fwrangler.jsonc",
    "/..%2fpackage.json",
    "/brand/../../../.dev.vars",
  ]) {
    const response = await call(path);
    const body = await response.text();
    const leaked = body.includes("compatibility_date") || body.includes("SESSION_SECRET");
    expect(`traversal ${path}`, !leaked && response.status < 500, `status ${response.status}`);
  }
});

await probe("admin endpoints are same-origin only", async () => {
  for (const path of ["/admin/api", "/admin/api/auth/status", "/admin/api/api-keys"]) {
    const response = await call(path, { headers: { origin: "https://evil.example" } });
    const allow = response.headers.get("access-control-allow-origin") ?? "";
    expect(`no CORS grant on ${path}`, allow === "", allow || "no ACAO header");
  }
  const preflight = await call("/admin/api/api-keys", {
    method: "OPTIONS",
    headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
  });
  expect(
    "admin preflight grants nothing",
    (preflight.headers.get("access-control-allow-origin") ?? "") === "",
    `status ${preflight.status}`,
  );
});

await probe("the public API still allows browser clients", async () => {
  const response = await call("/v1/models");
  expect(
    "gateway CORS stays open for bearer clients",
    response.headers.get("access-control-allow-origin") === "*",
    response.headers.get("access-control-allow-origin") ?? "missing",
  );
});

await probe("unsupported methods are refused", async () => {
  const url = new URL(`${BASE}/v1/models`);
  const trace = await new Promise((resolve, reject) => {
    const request = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname, method: "TRACE" },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.on("error", reject);
    request.end();
  });
  const put = await call("/v1/models", { method: "PUT", body: "{}" });
  expect("TRACE is not echoed", trace !== 200, `status ${trace}`);
  expect("PUT /v1/models is refused", [401, 404, 405].includes(put.status), `status ${put.status}`);
});

await probe("host header is not reflected into a redirect", async () => {
  const response = await fetch(`${BASE}/docs`, { headers: { host: "evil.example" } });
  const location = response.headers.get("location") ?? "";
  expect("no open redirect from Host", !location.includes("evil.example"), location || "no location header");
});

await probe("authenticated surface", async () => {
  if (!EMAIL || !PASSWORD) {
    for (const name of ["session cookie flags", "CSRF enforcement", "SSRF guard on provider URLs"]) {
      record(name, false, "GR_ADMIN_EMAIL/GR_ADMIN_PASSWORD not set", true);
    }
    return;
  }

  const { cookies, csrfToken } = await login();
  const setCookie = cookies.join("\n");
  expect(
    "session cookie is HttpOnly, Secure, SameSite=Strict",
    /HttpOnly/i.test(setCookie) && /Secure/i.test(setCookie) && /SameSite=Strict/i.test(setCookie),
    maskCookieValues(setCookie).slice(0, 160),
  );

  const noCsrf = await call("/admin/api/api-keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "csrf-probe" }),
  });
  expect("mutation without a CSRF token is refused", noCsrf.status === 403, `status ${noCsrf.status}`);

  const crossSite = await call("/admin/api/api-keys", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    body: JSON.stringify({ name: "csrf-probe" }),
  });
  expect("cross-site mutation is refused", crossSite.status === 403, `status ${crossSite.status}`);

  // The session cookie alone must not authorise a mutation: the CSRF cookie is present in
  // `session` and the server must ignore it.
  const cookieOnly = await call("/admin/api/api-keys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "csrf-cookie-probe" }),
  });
  expect(
    "a CSRF cookie without the header is not enough",
    cookieOnly.status === 403,
    `status ${cookieOnly.status}`,
  );

  if (READ_ONLY) {
    record("the CSRF header authorises a mutation", false, "GR_READ_ONLY=1", true);
  } else {
    const created = await call("/admin/api/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json", "x-glitchroute-csrf": csrfToken },
      body: JSON.stringify({ name: "csrf-probe-ok" }),
    });
    expect("the CSRF header authorises a mutation", created.status === 201, `status ${created.status}`);
    if (created.status === 201) {
      const key = await created.json();
      await call(`/admin/api/api-keys/${key.id}/revoke`, {
        method: "POST",
        headers: { "x-glitchroute-csrf": csrfToken },
      });
    }
  }

  const ssrfTargets = [
    ["metadata endpoint", "http://169.254.169.254/latest/meta-data"],
    ["loopback", "http://127.0.0.1:8791/v1"],
  ];
  if (READ_ONLY) {
    record("SSRF guard on provider URLs", false, "GR_READ_ONLY=1", true);
    return;
  }
  for (const [label, baseUrl] of ssrfTargets) {
    const response = await call("/admin/api/providers", {
      method: "POST",
      headers: { "content-type": "application/json", "x-glitchroute-csrf": csrfToken },
      body: JSON.stringify({ name: "ssrf-probe", kind: "openai", baseUrl }),
    });
    expect(`${label} is rejected as a provider URL`, response.status === 400, `status ${response.status}`);
  }
});

await probe("failed logins are rate limited", async () => {
  if (READ_ONLY) {
    record("login throttling", false, "GR_READ_ONLY=1", true);
    return;
  }
  const statuses = [];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await fetch(`${BASE}/admin/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-value" }),
    });
    statuses.push(response.status);
  }
  expect("repeated failures eventually return 429", statuses.includes(429), statuses.join(","));
});

const failed = results.filter((result) => !result.ok && !result.skipped);
const skipped = results.filter((result) => result.skipped);
console.log(
  `\n${results.length - failed.length - skipped.length} passed, ${failed.length} failed, ${skipped.length} skipped`,
);
if (failed.length) process.exit(1);
