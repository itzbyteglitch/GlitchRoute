import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, getCsrf, timeAgo } from "../api";
import { Badge, Button, Field, Icon, Modal, Spinner, useToast } from "../ui";
import { Popover } from "../overlay";
import { FreeBadge } from "../free-badge";
import { Markdown } from "../markdown";

type Role = "system" | "user" | "assistant";

interface ChatMessage {
  id: string;
  role: Role;
  content: string;
}

interface Endpoint {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  defaultModel: string | null;
  headers: Record<string, string>;
  hasCredential: boolean;
  createdAt: string;
  updatedAt: string;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
}

interface PlaygroundInfo {
  baseUrl: string;
  defaultEndpoint: { name: string; baseUrl: string; protocol: string };
  key: { id: string; name: string; keyPrefix: string; createdAt: string; rotatedAt: string | null };
  endpoints: Endpoint[];
  protocols: string[];
}

interface ModelEntry {
  id: string;
  provider?: string | null;
  providerId?: string | null;
  capabilities?: Record<string, boolean> | null;
  contextTokens?: number | null;
  freeTier?: boolean | null;
  freeConfidence?: string | null;
  inputCostPerMTok?: number | null;
  outputCostPerMTok?: number | null;
}

interface RequestDetails {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  streamed: boolean;
  viaProxy: boolean;
}

const newMessage = (role: Role, content = ""): ChatMessage => ({
  id: `${role}-${Math.random().toString(36).slice(2, 9)}`,
  role,
  content,
});

const DEFAULT_SYSTEM = "You are a helpful assistant. Answer concisely.";

function capabilityChips(model: ModelEntry): string[] {
  const caps = model.capabilities;
  if (!caps) return [];
  return [
    caps.vision ? "vision" : null,
    caps.tools ? "tools" : null,
    caps.structuredOutput ? "JSON" : null,
    caps.embeddings ? "embeddings" : null,
  ].filter((value): value is string => Boolean(value));
}

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key] = /authorization|api-key|cookie/i.test(key) ? `${value.slice(0, 12)}… (redacted)` : value;
  }
  return out;
}

export default function PlaygroundStudio() {
  const toast = useToast();
  const [info, setInfo] = useState<PlaygroundInfo | null>(null);
  const [endpointId, setEndpointId] = useState<string>("default");
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [sessionKeys, setSessionKeys] = useState<Record<string, string>>({});
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const modelInput = useRef<HTMLInputElement | null>(null);
  const [model, setModel] = useState("auto");
  const [modelQuery, setModelQuery] = useState("");
  const [modelOpen, setModelOpen] = useState(false);
  const [system, setSystem] = useState(DEFAULT_SYSTEM);
  const [messages, setMessages] = useState<ChatMessage[]>([newMessage("user", "")]);
  const [temperature, setTemperature] = useState(0.7);
  const [topP, setTopP] = useState(1);
  const [maxTokens, setMaxTokens] = useState(512);
  const [stream, setStream] = useState(true);
  const [stop, setStop] = useState("");
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState("");
  const [raw, setRaw] = useState<string>("");
  const [tab, setTab] = useState<"response" | "raw" | "request">("response");
  const [details, setDetails] = useState<RequestDetails | null>(null);
  const [meta, setMeta] = useState<{
    status: number | null;
    durationMs: number | null;
    firstTokenMs: number | null;
    model: string | null;
    usage: { prompt: number; completion: number; total: number } | null;
    finishReason: string | null;
    error: string | null;
  }>({ status: null, durationMs: null, firstTokenMs: null, model: null, usage: null, finishReason: null, error: null });
  const [managing, setManaging] = useState<{ mode: "create" | "edit"; endpoint?: Endpoint } | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const endpoint = endpoints.find((entry) => entry.id === endpointId) ?? null;
  const isDefault = endpointId === "default";
  const sessionKey = endpoint ? sessionKeys[endpoint.id] ?? "" : "";

  const load = useCallback(async () => {
    try {
      const result = await api.get<PlaygroundInfo>("/admin/api/playground");
      setInfo(result);
      setEndpoints(result.endpoints);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not load the playground", "bad");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadModels = useCallback(async () => {
    setModelsLoading(true);
    setModelsError(null);
    try {
      if (isDefault) {
        const result = await api.get<{ data: ModelEntry[] }>("/admin/api/playground/models");
        setModels(result.data);
      } else if (endpoint) {
        if (endpoint.hasCredential) {
          const result = await api.get<{ data?: ModelEntry[]; error?: string }>(
            `/admin/api/playground/endpoints/${endpoint.id}/models`,
          );
          if (result.error) setModelsError(result.error);
          setModels(result.data ?? []);
        } else if (sessionKey) {
          const base = endpoint.baseUrl.replace(/\/+$/, "");
          const response = await fetch(`${base}/models`, {
            headers: { authorization: `Bearer ${sessionKey}` },
          });
          if (!response.ok) throw new Error(`The endpoint answered ${response.status}`);
          const payload = (await response.json()) as { data?: Array<{ id?: string }> };
          setModels(
            (payload.data ?? [])
              .map((entry) => ({ id: String(entry.id ?? "") }))
              .filter((entry) => entry.id)
              .sort((a, b) => a.id.localeCompare(b.id)),
          );
        } else {
          setModels([]);
          setModelsError("Add an API key for this endpoint to list its models.");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Model discovery failed";
      setModelsError(
        /Failed to fetch|NetworkError|Load failed/i.test(message)
          ? `${message}. This is usually CORS: the endpoint must allow requests from this dashboard origin.`
          : message,
      );
      setModels([]);
    } finally {
      setModelsLoading(false);
    }
  }, [endpoint, isDefault, sessionKey]);

  useEffect(() => {
    setModels([]);
    setModelsError(null);
    if (isDefault || endpoint) void loadModels();
  }, [isDefault, endpoint?.id, endpoint?.hasCredential, sessionKey, loadModels, endpoint]);

  useEffect(() => {
    if (isDefault) {
      if (!model || model === "auto") return;
      return;
    }
    if (endpoint?.defaultModel && !model) setModel(endpoint.defaultModel);
  }, [endpoint, isDefault, model]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const filteredModels = useMemo(() => {
    const term = modelQuery.trim().toLowerCase();
    const list = term ? models.filter((entry) => entry.id.toLowerCase().includes(term) || (entry.provider ?? "").toLowerCase().includes(term)) : models;
    return list.slice(0, 80);
  }, [models, modelQuery]);

  const buildMessages = () => {
    const out: Array<{ role: Role; content: string }> = [];
    if (system.trim()) out.push({ role: "system", content: system.trim() });
    for (const message of messages) {
      if (!message.content.trim()) continue;
      out.push({ role: message.role, content: message.content });
    }
    return out;
  };

  const buildBody = (streaming: boolean) => {
    const body: Record<string, unknown> = {
      model: model.trim() || "auto",
      messages: buildMessages(),
      stream: streaming,
      temperature,
      top_p: topP,
      max_tokens: maxTokens,
    };
    const stops = stop.split("\n").map((value) => value.trim()).filter(Boolean);
    if (stops.length > 0) body.stop = stops;
    return body;
  };

  const parseSse = async (response: Response, onDelta: (text: string) => void) => {
    if (!response.body) throw new Error("The response had no body to stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let assembled = "";
    const started = performance.now();
    let firstToken: number | null = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";
      for (const event of events) {
        for (const line of event.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            const payload = JSON.parse(data) as {
              choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
              usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
              model?: string;
            };
            const delta = payload.choices?.[0]?.delta?.content ?? "";
            const finish = payload.choices?.[0]?.finish_reason ?? null;
            if (delta) {
              if (firstToken === null) firstToken = performance.now() - started;
              assembled += delta;
              onDelta(assembled);
            }
            setMeta((current) => ({
              ...current,
              model: payload.model ?? current.model,
              finishReason: finish ?? current.finishReason,
              usage: payload.usage
                ? {
                    prompt: payload.usage.prompt_tokens ?? 0,
                    completion: payload.usage.completion_tokens ?? 0,
                    total: payload.usage.total_tokens ?? 0,
                  }
                : current.usage,
            }));
          } catch {
            // Keep-alive comments and partial frames are not errors.
          }
        }
      }
    }
    return { text: assembled, firstToken };
  };

  const send = async () => {
    if (busy) return;
    if (!model.trim()) {
      toast.push("Choose or type a model first", "bad");
      return;
    }
    if (buildMessages().length === 0) {
      toast.push("Add a message before sending", "bad");
      return;
    }
    if (!isDefault && endpoint && !endpoint.hasCredential && !sessionKey) {
      toast.push("Add an API key for this endpoint first", "bad");
      return;
    }
    setBusy(true);
    setOutput("");
    setRaw("");
    setTab("response");
    setMeta({ status: null, durationMs: null, firstTokenMs: null, model: null, usage: null, finishReason: null, error: null });
    const controller = new AbortController();
    abortRef.current = controller;
    const body = buildBody(stream);
    const started = performance.now();
    const base = isDefault ? info?.baseUrl ?? window.location.origin : endpoint!.baseUrl.replace(/\/+$/, "");
    const url = isDefault ? "/admin/api/playground/chat" : `${base}/chat/completions`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    // The chat route is a state-changing admin call, so it carries the double-submit token too.
    const csrf = getCsrf();
    if (csrf) headers["x-glitchroute-csrf"] = csrf;
    const viaProxy = !isDefault && Boolean(endpoint?.hasCredential);
    if (viaProxy) {
      // Server-side proxy for saved credentials: the key never reaches this browser.
    } else if (!isDefault && sessionKey) {
      headers.authorization = `Bearer ${sessionKey}`;
    }
    setDetails({
      method: "POST",
      url: isDefault ? `${base}/v1/chat/completions` : url,
      headers: redactHeaders({
        ...headers,
        ...(isDefault ? { authorization: "Bearer sk_gr_… (default playground key)" } : {}),
        ...(endpoint?.headers ?? {}),
      }),
      body,
      streamed: stream,
      viaProxy,
    });

    try {
      const target = isDefault
        ? "/admin/api/playground/chat"
        : viaProxy
          ? `/admin/api/playground/endpoints/${endpoint!.id}/chat`
          : url;
      const response = await fetch(target, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      setMeta((current) => ({ ...current, status: response.status }));
      if (!response.ok) {
        const text = await response.text();
        let message = text.slice(0, 600);
        try {
          const parsed = JSON.parse(text) as { error?: { message?: string } };
          message = parsed.error?.message ?? message;
        } catch {
          /* keep raw text */
        }
        setRaw(text);
        setMeta((current) => ({ ...current, error: message, durationMs: performance.now() - started }));
        setTab("raw");
        return;
      }
      const contentType = response.headers.get("content-type") ?? "";
      if (stream && contentType.includes("text/event-stream")) {
        const result = await parseSse(response, setOutput);
        setOutput(result.text);
        setMeta((current) => ({
          ...current,
          firstTokenMs: result.firstToken,
          durationMs: performance.now() - started,
        }));
      } else {
        const text = await response.text();
        setRaw(text);
        try {
          const parsed = JSON.parse(text) as {
            choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
            model?: string;
          };
          const content = parsed.choices?.[0]?.message?.content ?? "";
          setOutput(content);
          setMeta((current) => ({
            ...current,
            model: parsed.model ?? current.model,
            finishReason: parsed.choices?.[0]?.finish_reason ?? current.finishReason,
            usage: parsed.usage
              ? {
                  prompt: parsed.usage.prompt_tokens ?? 0,
                  completion: parsed.usage.completion_tokens ?? 0,
                  total: parsed.usage.total_tokens ?? 0,
                }
              : null,
            durationMs: performance.now() - started,
          }));
        } catch {
          setOutput(text);
          setMeta((current) => ({ ...current, durationMs: performance.now() - started }));
        }
      }
    } catch (error) {
      if ((error as Error).name === "AbortError") {
        setMeta((current) => ({ ...current, error: "Cancelled", durationMs: performance.now() - started }));
        return;
      }
      const message = error instanceof Error ? error.message : "Request failed";
      setMeta((current) => ({
        ...current,
        error: /Failed to fetch|NetworkError|Load failed/i.test(message)
          ? `${message}. A browser-direct request needs the endpoint to allow this origin (CORS). Saving a key and using the proxy avoids it.`
          : message,
        durationMs: performance.now() - started,
      }));
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  const cancel = () => abortRef.current?.abort();

  const rotate = async () => {
    try {
      const result = await api.post<{ key: PlaygroundInfo["key"] }>("/admin/api/playground/key/rotate");
      setInfo((current) => (current ? { ...current, key: result.key } : current));
      toast.push("Playground key rotated. The previous secret is revoked.", "good");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Rotation failed", "bad");
    } finally {
      setConfirmRotate(false);
    }
  };

  if (!info) {
    return (
      <div className="row">
        <Spinner />
        <span className="muted">Preparing the playground…</span>
      </div>
    );
  }

  return (
    <div className="stack playground">
      <div className="page-head">
        <div>
          <h1>Playground</h1>
          <p>
            Send real requests through this installation with its dedicated playground key, or point at any
            OpenAI-compatible endpoint.
          </p>
        </div>
        <div className="row">
          <Button onClick={() => setManaging({ mode: "create" })}>
            <Icon name="plus" size={14} /> Endpoint
          </Button>
          <Button onClick={() => void loadModels()} disabled={modelsLoading}>
            <Icon name="refresh" size={14} /> Models
          </Button>
        </div>
      </div>

      <div className="playground-bar">
        <label className="playground-endpoint">
          <span className="filter-label">Endpoint</span>
          <select
            className="input"
            value={endpointId}
            onChange={(event) => {
              setEndpointId(event.target.value);
              setModel("");
            }}
          >
            <option value="default">
              {info.defaultEndpoint.name} · {info.baseUrl}
            </option>
            {endpoints.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} · {entry.baseUrl}
              </option>
            ))}
          </select>
        </label>
        {!isDefault && endpoint && (
          <div className="row">
            <Badge tone={endpoint.hasCredential ? "good" : sessionKey ? "info" : "warn"}>
              {endpoint.hasCredential ? "saved key (proxy)" : sessionKey ? "session key (browser)" : "no key"}
            </Badge>
            <Button size="sm" onClick={() => setManaging({ mode: "edit", endpoint })}>Edit</Button>
          </div>
        )}
        <div className="playground-key">
          <Badge tone="good">
            <Icon name="keys" size={12} /> {info.key.name}
          </Badge>
          <span className="faint mono">sk_gr_{info.key.keyPrefix}…</span>
          <span className="faint">created {timeAgo(info.key.createdAt)}</span>
          <Button size="sm" variant="ghost" onClick={() => setConfirmRotate(true)}>Rotate</Button>
        </div>
      </div>

      <div className="playground-grid">
        <section className="playground-panel" aria-label="Request">
          <div className="stack">
            <Field label="Model" hint="Pick from /v1/models or type any model id. Manual ids are sent verbatim.">
              <div className="model-select">
                <input
                  ref={modelInput}
                  className="input"
                  value={model}
                  placeholder="auto"
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={modelOpen}
                  aria-controls={modelOpen ? "playground-model-list" : undefined}
                  onChange={(event) => {
                    setModel(event.target.value);
                    setModelQuery(event.target.value);
                    setModelOpen(true);
                  }}
                  onFocus={() => setModelOpen(true)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setModelOpen(false);
                  }}
                  aria-label="Model id"
                />
                <Popover
                  open={modelOpen}
                  onClose={() => setModelOpen(false)}
                  anchorRef={modelInput}
                  label="Available models"
                  role="listbox"
                  matchWidth
                  maxWidth={560}
                  autoFocus={false}
                >
                  <div className="popover-head" id="playground-model-list">
                    <span>{modelsLoading ? "Loading models…" : `${filteredModels.length} of ${models.length} models`}</span>
                    {modelsError && <span className="bad">{modelsError}</span>}
                  </div>
                  {filteredModels.length === 0 && !modelsLoading && (
                    <p className="popover-empty">
                      {models.length === 0 ? "No models reported. Type an id to use it anyway." : "No model matches that search."}
                    </p>
                  )}
                  {filteredModels.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      role="option"
                      aria-selected={entry.id === model}
                      className="popover-item model-option"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setModel(entry.id);
                        setModelQuery(entry.id);
                        setModelOpen(false);
                      }}
                    >
                      <span className="model-option-id mono">{entry.id}</span>
                      <span className="model-option-meta">
                        {entry.provider && <span className="faint">{entry.provider}</span>}
                        {capabilityChips(entry).map((cap) => (
                          <span key={cap} className="badge">{cap}</span>
                        ))}
                        {(entry.freeTier === true || entry.freeConfidence === "inferred") && (
                          <FreeBadge model={{ freeTier: entry.freeTier ?? null, freeConfidence: entry.freeConfidence ?? "unknown" }} />
                        )}
                      </span>
                    </button>
                  ))}
                </Popover>
              </div>
            </Field>

            <Field label="System prompt">
              <textarea className="input" rows={2} value={system} onChange={(event) => setSystem(event.target.value)} />
            </Field>

            <div className="stack" style={{ gap: 8 }}>
              <div className="row between">
                <span className="filter-label">Messages</span>
                <div className="row">
                  <Button size="sm" variant="ghost" onClick={() => setMessages([newMessage("user", "")])}>Clear</Button>
                  <Button size="sm" onClick={() => setMessages((current) => [...current, newMessage("user", "")])}>
                    <Icon name="plus" size={12} /> Message
                  </Button>
                </div>
              </div>
              {messages.map((message, index) => (
                <div key={message.id} className="message-row">
                  <select
                    className="input message-role"
                    value={message.role}
                    aria-label={`Role for message ${index + 1}`}
                    onChange={(event) =>
                      setMessages((current) =>
                        current.map((entry) =>
                          entry.id === message.id ? { ...entry, role: event.target.value as Role } : entry,
                        ),
                      )
                    }
                  >
                    <option value="user">user</option>
                    <option value="assistant">assistant</option>
                  </select>
                  <textarea
                    className="input"
                    rows={2}
                    value={message.content}
                    placeholder={message.role === "user" ? "Ask something…" : "Previous assistant turn"}
                    onChange={(event) =>
                      setMessages((current) =>
                        current.map((entry) =>
                          entry.id === message.id ? { ...entry, content: event.target.value } : entry,
                        ),
                      )
                    }
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Remove message"
                    onClick={() => setMessages((current) => current.filter((entry) => entry.id !== message.id))}
                  >
                    <Icon name="trash" size={13} />
                  </Button>
                </div>
              ))}
            </div>

            <div className="param-grid">
              <Field label={`Temperature · ${temperature.toFixed(2)}`}>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={temperature}
                  onChange={(event) => setTemperature(Number(event.target.value))}
                />
              </Field>
              <Field label={`Top P · ${topP.toFixed(2)}`}>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={topP}
                  onChange={(event) => setTopP(Number(event.target.value))}
                />
              </Field>
              <Field label="Max tokens">
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={32000}
                  value={maxTokens}
                  onChange={(event) => setMaxTokens(Number(event.target.value))}
                />
              </Field>
              <Field label="Stop sequences" hint="One per line">
                <textarea className="input" rows={1} value={stop} onChange={(event) => setStop(event.target.value)} />
              </Field>
            </div>

            <label className="switch">
              <input type="checkbox" checked={stream} onChange={(event) => setStream(event.target.checked)} />
              <span>Stream the response</span>
            </label>

            <div className="row">
              <Button variant="primary" onClick={() => void send()} disabled={busy}>
                {busy ? <Spinner /> : "Send request"}
              </Button>
              {busy && <Button onClick={cancel}>Cancel</Button>}
              <Button
                variant="ghost"
                onClick={() => {
                  setOutput("");
                  setRaw("");
                  setMeta({ status: null, durationMs: null, firstTokenMs: null, model: null, usage: null, finishReason: null, error: null });
                }}
              >
                Reset
              </Button>
            </div>
          </div>
        </section>

        <section className="playground-panel" aria-label="Response">
          <div className="row between">
            <div className="tabs" role="tablist">
              {(["response", "raw", "request"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  className="tab"
                  onClick={() => setTab(value)}
                >
                  {value === "response" ? "Response" : value === "raw" ? "Raw JSON" : "Request"}
                </button>
              ))}
            </div>
            <div className="row">
              <Button size="sm" variant="ghost" disabled={!output} onClick={() => void navigator.clipboard.writeText(output)}>
                Copy
              </Button>
              <Button size="sm" variant="ghost" disabled={!raw && !output} onClick={() => void navigator.clipboard.writeText(raw || output)}>
                Copy raw
              </Button>
            </div>
          </div>

          <div className="playground-meta">
            {meta.status === null ? (
              <span className="badge">idle</span>
            ) : (
              <span className={`badge ${meta.status >= 400 ? "bad" : "good"}`}>{meta.status}</span>
            )}
            {meta.durationMs !== null && <span>{Math.round(meta.durationMs)} ms</span>}
            {meta.firstTokenMs !== null && <span>first token {Math.round(meta.firstTokenMs)} ms</span>}
            {meta.model && <span className="mono">{meta.model}</span>}
            {meta.usage && <span>{meta.usage.total} tokens ({meta.usage.prompt} in / {meta.usage.completion} out)</span>}
            {meta.finishReason && <span>finish: {meta.finishReason}</span>}
          </div>

          <div className="playground-output">
            {meta.error && <div className="badge bad" style={{ marginBottom: 10 }}>{meta.error}</div>}
            {tab === "response" && (output ? <Markdown text={output} /> : <p className="muted">The response appears here.</p>)}
            {tab === "raw" && (
              <pre className="md-pre"><code>{raw || "Send a request to see the raw payload."}</code></pre>
            )}
            {tab === "request" && details && (
              <div className="stack" style={{ gap: 10 }}>
                <div className="mono">{details.method} {details.url}</div>
                {details.viaProxy && <Badge tone="info">sent through the saved-credential proxy</Badge>}
                <pre className="md-pre"><code>{JSON.stringify(details.headers, null, 2)}</code></pre>
                <pre className="md-pre"><code>{JSON.stringify(details.body, null, 2)}</code></pre>
              </div>
            )}
            {tab === "request" && !details && <p className="muted">No request has been sent yet.</p>}
          </div>
        </section>
      </div>

      {managing && (
        <EndpointModal
          mode={managing.mode}
          endpoint={managing.endpoint}
          sessionKey={managing.endpoint ? sessionKeys[managing.endpoint.id] ?? "" : ""}
          onClose={() => setManaging(null)}
          onSaved={async (id, key, removeKey) => {
            setSessionKeys((current) => {
              const next = { ...current };
              if (removeKey) delete next[id];
              else if (key) next[id] = key;
              return next;
            });
            setManaging(null);
            await load();
            setEndpointId(id);
          }}
        />
      )}

      {confirmRotate && (
        <Modal title="Rotate the playground key?" onClose={() => setConfirmRotate(false)}>
          <p className="muted">
            A new secret is minted and bound to the playground. The previous key is revoked; no other API key is touched.
          </p>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button variant="ghost" onClick={() => setConfirmRotate(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void rotate()}>Rotate key</Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function EndpointModal({
  mode,
  endpoint,
  sessionKey,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  endpoint?: Endpoint;
  sessionKey: string;
  onClose: () => void;
  onSaved: (id: string, key: string | null, removeKey: boolean) => Promise<void>;
}) {
  const toast = useToast();
  const [name, setName] = useState(endpoint?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(endpoint?.baseUrl ?? "https://api.example.com/v1");
  const [defaultModel, setDefaultModel] = useState(endpoint?.defaultModel ?? "");
  const [headersText, setHeadersText] = useState(JSON.stringify(endpoint?.headers ?? {}, null, 2));
  const [apiKey, setApiKey] = useState("");
  const [remember, setRemember] = useState(Boolean(endpoint?.hasCredential));
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<string | null>(null);

  const parseHeaders = (): Record<string, string> => {
    if (!headersText.trim()) return {};
    const parsed = JSON.parse(headersText) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) out[key] = String(value);
    return out;
  };

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        name: name.trim() || "Custom endpoint",
        baseUrl: baseUrl.trim(),
        protocol: "openai",
        defaultModel: defaultModel.trim() || null,
        headers: parseHeaders(),
      };
      let id = endpoint?.id ?? "";
      if (mode === "create") {
        const created = await api.post<{ id: string }>("/admin/api/playground/endpoints", body);
        id = created.id;
      } else if (id) {
        await api.patch(`/admin/api/playground/endpoints/${id}`, body);
      }
      if (apiKey.trim()) {
        if (remember) {
          await api.post(`/admin/api/playground/endpoints/${id}/credential`, { apiKey: apiKey.trim() });
          await onSaved(id, null, true);
          toast.push("Endpoint saved with an encrypted credential", "good");
          return;
        }
        await onSaved(id, apiKey.trim(), false);
        toast.push("Endpoint saved. The key is kept for this tab only.", "good");
        return;
      }
      await onSaved(id, null, false);
      toast.push("Endpoint saved", "good");
    } catch (error) {
      toast.push(
        error instanceof ApiError ? error.message : error instanceof Error ? error.message : "Could not save the endpoint",
        "bad",
      );
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    if (!endpoint) return;
    setTest("Testing…");
    try {
      const result = await api.post<{ ok: boolean; status?: number; error?: string }>(
        `/admin/api/playground/endpoints/${endpoint.id}/test`,
      );
      setTest(result.ok ? `Reachable (HTTP ${result.status})` : result.error ?? `Failed (HTTP ${result.status})`);
    } catch (error) {
      setTest(error instanceof Error ? error.message : "Test failed");
    }
  };

  return (
    <Modal title={mode === "create" ? "Add endpoint" : `Edit ${endpoint?.name}`} onClose={onClose} wide>
      <div className="stack">
        <div className="grid cols-2">
          <Field label="Display name">
            <input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="My gateway" />
          </Field>
          <Field label="Base URL" hint="Must include /v1 for most providers">
            <input className="input" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} />
          </Field>
        </div>
        <Field label="Default model">
          <input className="input" value={defaultModel} onChange={(event) => setDefaultModel(event.target.value)} placeholder="gpt-4o-mini" />
        </Field>
        <Field label="API key" hint="Only sent to the endpoint. Never written to logs or exported configuration.">
          <input
            className="input"
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={endpoint?.hasCredential ? "A credential is already saved" : "sk-…"}
            autoComplete="off"
          />
        </Field>
        <label className="switch">
          <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
          <span>Save the key encrypted on the server and send requests through the proxy</span>
        </label>
        {!remember && (
          <p className="faint" style={{ fontSize: 12 }}>
            Without a saved key, requests go straight from this browser to the endpoint. The endpoint must allow this
            origin (CORS); nothing is proxied.
          </p>
        )}
        <Field label="Custom headers (JSON)" hint="Authorization and cookie headers are rejected here">
          <textarea className="input mono" rows={3} value={headersText} onChange={(event) => setHeadersText(event.target.value)} />
        </Field>
        <div className="row">
          {mode === "edit" && endpoint && (
            <>
              <Button onClick={() => void runTest()}>Test connection</Button>
              {endpoint.hasCredential && (
                <Button
                  variant="ghost"
                  onClick={async () => {
                    await api.del(`/admin/api/playground/endpoints/${endpoint.id}/credential`);
                    toast.push("Saved credential removed", "good");
                    await onSaved(endpoint.id, null, true);
                  }}
                >
                  Remove saved key
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={async () => {
                  await api.del(`/admin/api/playground/endpoints/${endpoint.id}`);
                  toast.push("Endpoint removed", "good");
                  await onSaved(endpoint.id, null, true);
                }}
              >
                Delete endpoint
              </Button>
            </>
          )}
          <span className="topbar-spacer" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy}>
            {busy ? <Spinner /> : "Save"}
          </Button>
        </div>
        {test && <Badge tone={test.startsWith("Reachable") ? "good" : "warn"}>{test}</Badge>}
        {sessionKey && <p className="faint" style={{ fontSize: 12 }}>A session key is held for this tab.</p>}
      </div>
    </Modal>
  );
}
