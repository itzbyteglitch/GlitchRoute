/**
 * Minimal JSONC reader: Cloudflare's config format allows `//` comments and trailing commas, and the
 * project has no JSON-with-comments dependency. Handles strings, escapes and block comments so a
 * comment marker inside a value is left alone.
 */
export function parseJsonc(text) {
  let out = "";
  let pending = "";
  let inString = false;
  let escaped = false;
  let inLine = false;
  let inBlock = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        out += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      out += pending;
      pending = "";
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      out += pending;
      pending = ",";
      continue;
    }
    if (/\s/.test(ch)) {
      out += ch;
      continue;
    }
    // A comma followed only by a closing bracket or brace is a trailing comma.
    if ((ch === "]" || ch === "}") && pending === ",") pending = "";
    out += pending;
    pending = "";
    out += ch;
  }

  return JSON.parse(out);
}

/** Every binding name the Worker will be given, grouped by kind. */
export function describeBindings(config) {
  return {
    d1: (config.d1_databases ?? []).map((entry) => ({ binding: entry.binding, id: entry.database_id, name: entry.database_name })),
    kv: (config.kv_namespaces ?? []).map((entry) => ({ binding: entry.binding, id: entry.id })),
    durableObjects: (config.durable_objects?.bindings ?? []).map((entry) => ({ binding: entry.name, className: entry.class_name })),
    ai: config.ai ? [config.ai.binding] : [],
    assets: config.assets?.binding ? [config.assets.binding] : [],
    services: (config.services ?? []).map((entry) => ({ binding: entry.binding, service: entry.service })),
    vars: Object.keys(config.vars ?? {}),
  };
}
