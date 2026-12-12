export type DailyRow = Record<string, unknown>;

/** Fills missing days so a range reads as a continuous series, anchored in UTC. */
export function padDays(rows: DailyRow[], days: number): DailyRow[] {
  const byDay = new Map(rows.map((row) => [String(row.day ?? ""), row]));
  const today = new Date().toISOString().slice(0, 10);
  const anchor = new Date(`${today}T00:00:00.000Z`).getTime();
  const out: DailyRow[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const key = new Date(anchor - offset * 864e5).toISOString().slice(0, 10);
    out.push(byDay.get(key) ?? { day: key, requests: 0, successes: 0, failures: 0, tokens: 0, latency_total: 0 });
  }
  return out;
}

/** Relative change, or null when there is no baseline to compare against. */
export function ratio(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return (current - previous) / previous;
}
