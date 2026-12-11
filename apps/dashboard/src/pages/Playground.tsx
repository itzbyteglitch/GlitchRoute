import { useCallback, useMemo, useState } from "react";
import { BrandMark } from "../BrandMark";
import { INDEPENDENT_PROJECT_DISCLAIMER } from "../ui";
import "../docs.css";

type Protocol = "openai" | "anthropic" | "gemini";

interface ProtocolSpec {
  id: Protocol;
  label: string;
  path: (model: string) => string;
  headers: (key: string) => Record<string, string>;
  sample: (model: string) => string;
}

const PROTOCOLS: ProtocolSpec[] = [
  {
    id: "openai",
    label: "OpenAI · chat completions",
    path: () => "/v1/chat/completions",
    headers: (key) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" }),
    sample: (model) =>
      JSON.stringify(
        {
          model,
          messages: [{ role: "user", content: "Explain power-of-two-choices routing in one paragraph." }],
          stream: false,
        },
        null,
        2,
      ),
  },
  {
    id: "anthropic",
    label: "Anthropic · messages",
    path: () => "/v1/messages",
    headers: (key) => ({
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    }),
    sample: (model) =>
      JSON.stringify(
        { model, max_tokens: 512, messages: [{ role: "user", content: "Say hello in five words." }] },
        null,
        2,
      ),
  },
  {
    id: "gemini",
    label: "Gemini · generateContent",
    path: (model) => `/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    headers: (key) => ({ "x-goog-api-key": key, "content-type": "application/json" }),
    sample: () => JSON.stringify({ contents: [{ parts: [{ text: "Say hello in five words." }] }] }, null, 2),
  },
];

const INTERESTING_HEADERS = [
  "x-glitchroute-model",
  "x-glitchroute-provider",
  "x-glitchroute-strategy",
  "x-glitchroute-attempts",
  "retry-after",
  "x-request-id",
];

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The copyable command always carries placeholders, never the key the browser is holding. */
function curlFor(spec: ProtocolSpec, model: string, body: string): string {
  const path = spec.path(model);
  const headerArgs = Object.entries(spec.headers("YOUR_GLITCHROUTE_API_KEY"))
    .map(([name, value]) => `  -H ${shellQuote(`${name}: ${value}`)}`)
    .join(" \\\n");
  return `curl https://YOUR_GLITCHROUTE_DOMAIN${path} \\\n${headerArgs} \\\n  -d ${shellQuote(body)}`;
}

interface Result {
  status: number;
  statusText: string;
  ms: number;
  headers: Array<[string, string]>;
  body: string;
  streamed: boolean;
}

export default function Playground() {
  const [protocol, setProtocol] = useState<Protocol>("openai");
  const [model, setModel] = useState("auto");
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [body, setBody] = useState(() => PROTOCOLS[0]!.sample("auto"));
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<string[]>([]);

  const spec: ProtocolSpec = PROTOCOLS.find((item) => item.id === protocol) ?? PROTOCOLS[0]!;

  const pickProtocol = (next: Protocol) => {
    const target: ProtocolSpec = PROTOCOLS.find((item) => item.id === next) ?? PROTOCOLS[0]!;
    setProtocol(next);
    setBody(target.sample(model));
    setResult(null);
    setError(null);
  };

  const loadModels = useCallback(async () => {
    if (!key) return;
    setError(null);
    try {
      const response = await fetch("/v1/models", { headers: { authorization: `Bearer ${key}` } });
      const payload = (await response.json()) as { data?: Array<{ id?: string }>; error?: { message?: string } };
      if (!response.ok) {
        setError(payload.error?.message ?? `Model list failed with ${response.status}`);
        return;
      }
      setModels((payload.data ?? []).map((item) => item.id).filter((id): id is string => Boolean(id)).slice(0, 400));
    } catch {
      setError("Could not reach the gateway.");
    }
  }, [key]);

  const send = async () => {
    if (!key) {
      setError("Paste a client key first. Keys are issued in the control plane under API Keys.");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      setError("The request body is not valid JSON.");
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    const started = performance.now();
    try {
      const response = await fetch(spec.path(model), {
        method: "POST",
        headers: spec.headers(key),
        body: JSON.stringify(parsed),
      });
      const headers = INTERESTING_HEADERS.map((name): [string, string] => [name, response.headers.get(name) ?? ""])
        .filter(([, value]) => value !== "");
      const contentType = response.headers.get("content-type") ?? "";
      const streamed = contentType.includes("text/event-stream");
      let text: string;
      if (streamed && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let deltas = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (const line of buffer.split("\n")) {
            const payload = line.startsWith("data:") ? line.slice(5).trim() : "";
            if (!payload || payload === "[DONE]") continue;
            try {
              const chunk = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: string } }>;
                delta?: { text?: string };
              };
              deltas += chunk.choices?.[0]?.delta?.content ?? chunk.delta?.text ?? "";
            } catch {
              // keep-alive or a provider-specific frame; the raw tail still shows it
            }
          }
          buffer = buffer.slice(buffer.lastIndexOf("\n") + 1);
        }
        text = deltas || "(stream finished without text deltas)";
      } else {
        text = await response.text();
        try {
          text = JSON.stringify(JSON.parse(text), null, 2);
        } catch {
          // not JSON — show it as it arrived
        }
      }
      setResult({
        status: response.status,
        statusText: response.statusText,
        ms: Math.round(performance.now() - started),
        headers,
        body: text,
        streamed,
      });
    } catch {
      setError("Network request failed. The gateway may be unreachable.");
    } finally {
      setBusy(false);
    }
  };

  const curl = useMemo(() => curlFor(spec, model, body), [spec, model, body]);
  const [copied, setCopied] = useState(false);
  const copyCurl = () => {
    void navigator.clipboard?.writeText(curl).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="docs pg">
      <a className="docs-skip" href="#pg-main">Skip to content</a>
      <header className="docs-bar">
        <a className="docs-brand" href="/">
          <BrandMark className="docs-mark" size={26} />
          <span className="docs-wordmark">GlitchRoute</span>
        </a>
        <span className="docs-bar-tag">Playground</span>
        <span className="docs-bar-spacer" />
        <a className="docs-link" href="/docs">Docs</a>
        <a className="docs-link" href="/">Home</a>
      </header>

      <main className="docs-main pg-main" id="pg-main">
        <div className="docs-intro">
          <p className="docs-eyebrow">GlitchRoute · v1.0 · live request</p>
          <h1>Playground</h1>
          <p>
            Send a real request through this deployment. The key stays in this tab's memory — it is
            never written to storage, never logged, and the copyable cURL below always carries the
            placeholder instead.
          </p>
        </div>

        <div className="pg-grid">
          <section className="pg-panel" aria-label="Request">
            <label className="pg-field">
              <span>Protocol</span>
              <select className="pg-input" value={protocol} onChange={(event) => pickProtocol(event.target.value as Protocol)}>
                {PROTOCOLS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>

            <label className="pg-field">
              <span>Model or alias</span>
              <input
                className="pg-input"
                value={model}
                list="pg-models"
                onChange={(event) => setModel(event.target.value)}
                placeholder="auto"
                spellCheck={false}
              />
              <datalist id="pg-models">
                {models.map((id) => <option key={id} value={id} />)}
              </datalist>
            </label>

            <label className="pg-field">
              <span>Client key</span>
              <span className="pg-keyrow">
                <input
                  className="pg-input"
                  type={showKey ? "text" : "password"}
                  value={key}
                  onChange={(event) => setKey(event.target.value)}
                  placeholder="sk_gr_…"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button type="button" className="pg-mini" onClick={() => setShowKey((value) => !value)}>
                  {showKey ? "hide" : "show"}
                </button>
                <button type="button" className="pg-mini" onClick={() => void loadModels()} disabled={!key}>
                  models
                </button>
              </span>
            </label>

            <label className="pg-field">
              <span>Request body</span>
              <textarea
                className="pg-input pg-body"
                value={body}
                onChange={(event) => setBody(event.target.value)}
                rows={12}
                spellCheck={false}
              />
            </label>

            <div className="pg-actions">
              <button type="button" className="pg-send" onClick={() => void send()} disabled={busy}>
                {busy ? "Sending…" : "Send request"}
              </button>
              <button type="button" className="pg-mini" onClick={() => setBody(spec.sample(model))}>reset body</button>
              {result && <span className="pg-meta">{result.status} · {result.ms} ms{result.streamed ? " · stream" : ""}</span>}
            </div>
            {error && <p className="pg-error" role="alert">{error}</p>}
          </section>

          <section className="pg-panel" aria-label="Response">
            <h2 className="pg-h">Response</h2>
            {!result && <p className="pg-empty">Nothing sent yet. A 401 here means the key was rejected, not that the gateway is down.</p>}
            {result && (
              <>
                <p className={`pg-status${result.status >= 400 ? " bad" : " good"}`}>
                  {result.status} {result.statusText}
                </p>
                {result.headers.length > 0 && (
                  <dl className="pg-headers">
                    {result.headers.map(([name, value]) => (
                      <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
                    ))}
                  </dl>
                )}
                <pre className="pg-out">{result.body}</pre>
              </>
            )}
          </section>
        </div>

        <section className="pg-curl" aria-label="Generated cURL">
          <div className="pg-curl-head">
            <span>equivalent cURL · placeholders, not your key</span>
            <button type="button" className="pg-mini" onClick={copyCurl}>{copied ? "copied" : "copy"}</button>
          </div>
          <pre className="pg-out">{curl}</pre>
        </section>

        <p className="pg-note">
          Requests go to this origin only — the page's Content-Security-Policy pins{" "}
          <code>connect-src 'self'</code>. A success means a configured provider actually answered;
          the response headers name the model, provider and strategy that were chosen.
        </p>
      </main>

      <footer className="docs-foot">
        <span>
          GlitchRoute © 2026 ·{" "}
          <a href="https://github.com/itzbyteglitch/GlitchRoute/blob/main/LICENSE" target="_blank" rel="noreferrer noopener">MIT</a>
        </span>
        <span><a href="/">Home</a> · <a href="/docs">Docs</a> · <a href="/health">Health</a></span>
        <p className="docs-legal">{INDEPENDENT_PROJECT_DISCLAIMER}</p>
      </footer>
    </div>
  );
}
