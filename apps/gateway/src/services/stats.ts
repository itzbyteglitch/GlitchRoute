import { ROUTING_STRATEGIES } from "@glitchroute/shared";
import type { Env } from "../env";

/** Public counters for the landing page. No tenant data, only catalogue size. */
export async function publicStats(env: Env): Promise<{ providers: number; models: number; strategies: number }> {
  const [providers, models] = await Promise.all([
    env.DB.prepare("select count(*) as c from providers where enabled = 1").first<{ c: number }>(),
    env.DB.prepare(
      "select count(*) as c from models m join providers p on p.id = m.provider_id where m.enabled = 1 and p.enabled = 1",
    ).first<{ c: number }>(),
  ]);
  return {
    providers: providers?.c ?? 0,
    models: models?.c ?? 0,
    strategies: ROUTING_STRATEGIES.length,
  };
}
