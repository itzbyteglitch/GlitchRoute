/**
 * Durable Object providing atomic coordination:
 * per-key rate limits, concurrency, token budgets, rotation counters and provider cooldowns.
 * KV is never used for these decisions because it is eventually consistent.
 */
export interface AcquireInput {
  key: string;
  perMinute?: number | null;
  perDay?: number | null;
  maxConcurrent?: number | null;
  tokensPerDay?: number | null;
  estimatedTokens?: number;
}

export interface AcquireResult {
  ok: boolean;
  reason?: "rate_limit" | "quota_exceeded" | "concurrency";
  retryAfter?: number;
  minuteUsed?: number;
  dayUsed?: number;
}

interface StoredCounters {
  minuteWindow: string;
  minuteCount: number;
  dayWindow: string;
  dayCount: number;
  tokenWindow: string;
  tokenCount: number;
  concurrent: number;
}

export class Coordinator implements DurableObject {
  private readonly state: DurableObjectState;

  constructor(state: DurableObjectState, _env: unknown) {
    this.state = state;
  }

  private async counters(): Promise<StoredCounters> {
    const stored = await this.state.storage.get<StoredCounters>("counters");
    const now = new Date();
    const minuteWindow = now.toISOString().slice(0, 16);
    const dayWindow = now.toISOString().slice(0, 10);
    if (!stored) {
      return { minuteWindow, minuteCount: 0, dayWindow, dayCount: 0, tokenWindow: dayWindow, tokenCount: 0, concurrent: 0 };
    }
    return {
      ...stored,
      minuteCount: stored.minuteWindow === minuteWindow ? stored.minuteCount : 0,
      minuteWindow,
      dayCount: stored.dayWindow === dayWindow ? stored.dayCount : 0,
      dayWindow,
      tokenCount: stored.tokenWindow === dayWindow ? stored.tokenCount : 0,
      tokenWindow: dayWindow,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const op = url.pathname.replace(/^\//, "");
    const body = request.method === "GET" ? {} : ((await request.json()) as Record<string, unknown>);
    const reply = (data: unknown) => Response.json(data);

    switch (op) {
      case "acquire": {
        const input = body as unknown as AcquireInput;
        const counters = await this.counters();
        if (input.perMinute && counters.minuteCount >= input.perMinute) {
          await this.state.storage.put("counters", counters);
          return reply({ ok: false, reason: "rate_limit", retryAfter: 60 } satisfies AcquireResult);
        }
        if (input.perDay && counters.dayCount >= input.perDay) {
          await this.state.storage.put("counters", counters);
          return reply({ ok: false, reason: "rate_limit", retryAfter: 3600 } satisfies AcquireResult);
        }
        if (input.maxConcurrent && counters.concurrent >= input.maxConcurrent) {
          await this.state.storage.put("counters", counters);
          return reply({ ok: false, reason: "concurrency", retryAfter: 5 } satisfies AcquireResult);
        }
        // Reject what cannot fit, not only what is already exhausted: a request with a large
        // output allowance would otherwise pass a nearly empty quota and overspend it.
        if (input.tokensPerDay && counters.tokenCount + (input.estimatedTokens ?? 0) > input.tokensPerDay) {
          await this.state.storage.put("counters", counters);
          return reply({ ok: false, reason: "quota_exceeded", retryAfter: 3600 } satisfies AcquireResult);
        }
        counters.minuteCount += 1;
        counters.dayCount += 1;
        counters.concurrent += 1;
        counters.tokenCount += input.estimatedTokens ?? 0;
        await this.state.storage.put("counters", counters);
        return reply({
          ok: true,
          minuteUsed: counters.minuteCount,
          dayUsed: counters.dayCount,
        } satisfies AcquireResult);
      }
      case "release": {
        const counters = await this.counters();
        counters.concurrent = Math.max(0, counters.concurrent - 1);
        await this.state.storage.put("counters", counters);
        return reply({ ok: true, concurrent: counters.concurrent });
      }
      case "tokens": {
        const counters = await this.counters();
        counters.tokenCount = Math.max(0, counters.tokenCount + Number(body.tokens ?? 0));
        await this.state.storage.put("counters", counters);
        return reply({ ok: true, tokens: counters.tokenCount });
      }
      case "counter": {
        const name = String(body.name ?? "default");
        const delta = Number(body.delta ?? 1);
        const counters = (await this.state.storage.get<Record<string, number>>("counters:generic")) ?? {};
        const value = (counters[name] ?? 0) + delta;
        counters[name] = value;
        await this.state.storage.put("counters:generic", counters);
        return reply({ value });
      }
      case "cooldown:set": {
        const until = Date.now() + Number(body.ms ?? 0);
        await this.state.storage.put("cooldown", until);
        return reply({ ok: true, until });
      }
      case "cooldown:get": {
        const until = (await this.state.storage.get<number>("cooldown")) ?? 0;
        return reply({ until });
      }
      case "cooldown:clear": {
        await this.state.storage.delete("cooldown");
        return reply({ ok: true });
      }
      case "lock:acquire": {
        const key = String(body.key ?? "lock");
        const existing = await this.state.storage.get<number>(`lock:${key}`);
        if (existing && existing > Date.now()) return reply({ acquired: false, until: existing });
        const until = Date.now() + Number(body.ms ?? 5000);
        await this.state.storage.put(`lock:${key}`, until);
        return reply({ acquired: true, until });
      }
      default:
        return new Response("unknown operation", { status: 404 });
    }
  }
}
