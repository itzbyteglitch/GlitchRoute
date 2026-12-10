export type DailyRow = Record<string, unknown>;

/** Fills missing days so a 14-day chart reads as a continuous time series. */
export function padDays(rows: DailyRow[], days: number): DailyRow[] {
  const byDay = new Map(rows.map((row) => [String(row.day ?? ""), row]));
  const out: DailyRow[] = [];
  const today = new Date();
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - offset);
    const key = date.toISOString().slice(0, 10);
    out.push(byDay.get(key) ?? { day: key, requests: 0, failures: 0, tokens: 0 });
  }
  return out;
}
