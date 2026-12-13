import { describe, expect, it } from "vitest";
import { assertSafeProviderUrl, isBlockedHost, safeFetch } from "@glitchroute/providers";

/**
 * SSRF regression suite. Every case here is a destination an administrator-supplied endpoint could
 * name, and the assertion is the same: it is refused before a connection is attempted.
 */

const blocked = [
  "http://localhost:8080/v1",
  "http://localhost.localdomain/v1",
  "http://127.0.0.1/v1",
  "http://127.1.2.3/v1",
  "http://0.0.0.0/v1",
  "http://10.0.0.5/v1",
  "http://172.16.4.4/v1",
  "http://172.31.255.255/v1",
  "http://192.168.1.10/v1",
  "http://169.254.169.254/latest/meta-data",
  "http://100.64.0.1/v1",
  "http://192.0.2.10/v1",
  "http://198.18.0.1/v1",
  "http://224.0.0.1/v1",
  "http://255.255.255.255/v1",
  "https://metadata.google.internal/",
  "https://metadata/",
  "https://instance-data/",
  "https://service.internal/v1",
  "https://printer.local/v1",
  "https://router.home.arpa/v1",
  "http://[::1]/v1",
  "http://[::]/v1",
  "http://[fe80::1]/v1",
  "http://[fd00::1]/v1",
  "http://[fc00::1]/v1",
  "http://[ff02::1]/v1",
  "http://[::ffff:127.0.0.1]/v1",
  "http://[::ffff:7f00:1]/v1",
  "http://[2001:db8::1]/v1",
  "http://[64:ff9b::10.0.0.1]/v1",
  // The WHATWG parser normalises decimal, octal and hex IPv4 into dotted quads before we see them.
  "http://2130706433/v1",
  "http://0x7f000001/v1",
  "http://0177.0.0.1/v1",
];

const allowed = [
  "https://api.openai.com/v1",
  "https://generativelanguage.googleapis.com/v1beta",
  "https://api.anthropic.com",
  "https://8.8.8.8/v1",
  "https://[2606:4700:4700::1111]/v1",
];

describe("SSRF destination policy", () => {
  it.each(allowed)("accepts public destination %s", async (url) => {
    await expect(assertSafeProviderUrl(url)).resolves.toBeInstanceOf(URL);
  });

  it.each(blocked)("refuses %s", async (url) => {
    await expect(assertSafeProviderUrl(url)).rejects.toThrow();
  });

  it("rejects non-HTTP schemes", async () => {
    for (const url of ["file:///etc/passwd", "ftp://example.com/v1", "gopher://example.com/", "javascript:alert(1)"]) {
      await expect(assertSafeProviderUrl(url)).rejects.toThrow();
    }
  });

  it("rejects credentials embedded in the URL", async () => {
    await expect(assertSafeProviderUrl("https://user:pass@api.example.com/v1")).rejects.toThrow();
  });

  it("rejects malformed URLs", async () => {
    await expect(assertSafeProviderUrl("not a url")).rejects.toThrow();
    await expect(assertSafeProviderUrl("")).rejects.toThrow();
  });

  it("blocks the metadata service by name and by address", () => {
    expect(isBlockedHost("169.254.169.254")).toBe(true);
    expect(isBlockedHost("metadata.google.internal")).toBe(true);
    expect(isBlockedHost("api.openai.com")).toBe(false);
  });
});

describe("SSRF DNS resolution", () => {
  it("rejects a public hostname that resolves to a private address", async () => {
    const resolveHost = async () => ["10.1.2.3"];
    await expect(assertSafeProviderUrl("https://evil.example.com/v1", { resolveHost })).rejects.toThrow(
      /resolves to a private/,
    );
  });

  it("rejects a mixed public/private answer set", async () => {
    const resolveHost = async () => ["93.184.216.34", "127.0.0.1"];
    await expect(assertSafeProviderUrl("https://mixed.example.com/v1", { resolveHost })).rejects.toThrow();
  });

  it("accepts a hostname that resolves only to public addresses", async () => {
    const resolveHost = async () => ["93.184.216.34", "2606:4700::1"];
    await expect(assertSafeProviderUrl("https://ok.example.com/v1", { resolveHost })).resolves.toBeInstanceOf(URL);
  });

  it("rejects when the resolver returns a rebinding-style private answer", async () => {
    let call = 0;
    const resolveHost = async () => {
      call += 1;
      return call === 1 ? ["93.184.216.34"] : ["169.254.169.254"];
    };
    await expect(assertSafeProviderUrl("https://rebind.example.com/v1", { resolveHost })).resolves.toBeInstanceOf(URL);
    await expect(assertSafeProviderUrl("https://rebind.example.com/v1", { resolveHost })).rejects.toThrow();
  });
});

describe("SSRF redirect handling", () => {
  function stubFetch(responses: Array<Response | ((url: string) => Response)>) {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, headers: new Headers(init?.headers) });
      const next = responses.shift();
      if (!next) throw new Error(`unexpected fetch to ${url}`);
      return typeof next === "function" ? next(url) : next;
    }) as typeof fetch;
    return { impl, calls };
  }

  const redirect = (location: string) =>
    new Response(null, { status: 302, headers: { location } });

  it("does not follow redirects by default", async () => {
    const { impl, calls } = stubFetch([redirect("http://169.254.169.254/latest/meta-data")]);
    const response = await safeFetch("https://api.example.com/v1/chat", {}, { fetchImpl: impl });
    expect(response.status).toBe(302);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.example.com/v1/chat");
  });

  it("refuses a redirect to localhost even when following is enabled", async () => {
    const { impl } = stubFetch([redirect("http://localhost:8080/admin")]);
    await expect(
      safeFetch("https://api.example.com/v1/chat", {}, { fetchImpl: impl, followRedirects: true, maxRedirects: 3 }),
    ).rejects.toThrow();
  });

  it("refuses a redirect to a private address", async () => {
    const { impl } = stubFetch([redirect("http://10.0.0.1/internal")]);
    await expect(
      safeFetch("https://api.example.com/v1/chat", {}, { fetchImpl: impl, followRedirects: true, maxRedirects: 3 }),
    ).rejects.toThrow();
  });

  it("validates every hop of a multi-hop chain", async () => {
    const { impl, calls } = stubFetch([
      redirect("https://cdn.example.com/v1"),
      redirect("http://169.254.169.254/"),
    ]);
    await expect(
      safeFetch("https://api.example.com/v1/chat", {}, { fetchImpl: impl, followRedirects: true, maxRedirects: 5 }),
    ).rejects.toThrow();
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.example.com/v1/chat",
      "https://cdn.example.com/v1",
    ]);
  });

  it("strips credentials when a redirect changes origin", async () => {
    const { impl, calls } = stubFetch([redirect("https://other.example.net/v1"), new Response("ok")]);
    const response = await safeFetch(
      "https://api.example.com/v1/chat",
      { headers: { authorization: "Bearer secret", "x-api-key": "secret", "content-type": "application/json" } },
      { fetchImpl: impl, followRedirects: true, maxRedirects: 3 },
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer secret");
    expect(calls[1]?.headers.get("authorization")).toBeNull();
    expect(calls[1]?.headers.get("x-api-key")).toBeNull();
    expect(calls[1]?.headers.get("content-type")).toBe("application/json");
  });

  it("keeps credentials on a same-origin redirect", async () => {
    const { impl, calls } = stubFetch([redirect("/v2/chat"), new Response("ok")]);
    await safeFetch(
      "https://api.example.com/v1/chat",
      { headers: { authorization: "Bearer secret" } },
      { fetchImpl: impl, followRedirects: true, maxRedirects: 3 },
    );
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer secret");
  });

  it("reaches a legitimate custom endpoint", async () => {
    const { impl, calls } = stubFetch([new Response('{"ok":true}', { status: 200 })]);
    const response = await safeFetch(
      "https://llm.internal-proxy.example.com/v1/chat/completions",
      { method: "POST", body: "{}", headers: { authorization: "Bearer k" } },
      { fetchImpl: impl },
    );
    expect(response.status).toBe(200);
    expect(calls[0]?.url).toBe("https://llm.internal-proxy.example.com/v1/chat/completions");
  });

  it("refuses to fetch a blocked destination before calling fetch", async () => {
    const { impl, calls } = stubFetch([]);
    await expect(safeFetch("http://169.254.169.254/latest/meta-data", {}, { fetchImpl: impl })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});
