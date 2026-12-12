import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

/** Shared series colours. They are tokens so both themes stay legible. */
export const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)"];

export interface Series {
  key: string;
  label: string;
  color: string;
}

export interface Point {
  label: string;
  values: Record<string, number>;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      setWidth((current) => (Math.abs(current - next) > 0.5 ? next : current));
    });
    observer.observe(node);
    setWidth(node.getBoundingClientRect().width);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

const TICK_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 10];

/** Axis top and step that land on round numbers, so labels read as 0/20/40 instead of 0/33/67. */
function axisScale(maxValue: number, intervals = 4): { max: number; step: number } {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return { max: intervals, step: 1 };
  const rawStep = maxValue / intervals;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const normalized = rawStep / magnitude;
  const step = (TICK_STEPS.find((candidate) => normalized <= candidate) ?? 10) * magnitude;
  return { max: step * intervals, step };
}

export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  if (abs >= 10) return String(Math.round(value));
  return String(Math.round(value * 10) / 10);
}

export function shortDay(label: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label);
  if (!match) return label;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

interface TimeSeriesProps {
  data: Point[];
  series: Series[];
  kind?: "bar" | "line";
  stacked?: boolean;
  height?: number;
  unit?: string;
  formatValue?: (value: number) => string;
  emptyLabel?: string;
  ariaLabel: string;
  /** Values at or below this are drawn as a baseline tick rather than a bar. */
  zeroLabel?: string;
}

/**
 * A single time-series renderer for bars and lines. It draws its own axes, ticks and
 * gridlines, tracks the nearest point on hover and with the arrow keys, and keeps the
 * tooltip inside the plot instead of letting it fall off the edge.
 */
export function TimeSeriesChart({
  data,
  series,
  kind = "bar",
  stacked = false,
  height = 220,
  unit = "",
  formatValue = formatCompact,
  emptyLabel = "No traffic in this range",
  ariaLabel,
  zeroLabel = "no data",
}: TimeSeriesProps) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const gradientId = useId();

  const totals = useMemo(
    () =>
      data.map((point) =>
        series.reduce((sum, entry) => sum + (Number.isFinite(point.values[entry.key]) ? (point.values[entry.key] as number) : 0), 0),
      ),
    [data, series],
  );
  const peakValue = Math.max(0, ...totals);
  const hasData = peakValue > 0;
  const axis = axisScale(
    stacked || kind === "bar" ? peakValue : Math.max(0, ...data.flatMap((p) => series.map((s) => Number(p.values[s.key] ?? 0)))),
  );
  const yMax = axis.max;
  const ticks = Array.from({ length: 5 }, (_, index) => axis.step * index);

  const pad = { top: 10, right: 10, bottom: 24, left: 42 };
  const plotW = Math.max(0, width - pad.left - pad.right);
  const plotH = Math.max(0, height - pad.top - pad.bottom);
  const slot = data.length > 0 ? plotW / data.length : plotW;
  const barW = Math.max(3, Math.min(28, slot * 0.56));

  const y = (value: number) => pad.top + plotH - (value / yMax) * plotH;

  const linePaths = series.map((entry) => {
    const points = data.map((point, index) => {
      const value = Number(point.values[entry.key] ?? 0);
      return `${pad.left + slot * index + slot / 2},${y(value)}`;
    });
    return points.join(" ");
  });

  const xTickIndexes = useMemo(() => {
    if (data.length === 0) return [] as number[];
    if (width < 420) return [0, data.length - 1];
    if (width < 720) return [0, Math.floor((data.length - 1) / 2), data.length - 1];
    const step = Math.max(1, Math.round(data.length / 6));
    const out: number[] = [];
    for (let i = 0; i < data.length; i += step) out.push(i);
    if (out[out.length - 1] !== data.length - 1) out.push(data.length - 1);
    return out;
  }, [data.length, width]);

  const activePoint = active !== null ? data[active] : null;
  const tooltipLeft = active !== null ? Math.min(Math.max(pad.left + slot * active + slot / 2, 70), Math.max(70, width - 70)) : 0;

  const summary = hasData
    ? `${ariaLabel}. Peak ${formatValue(peakValue)}${unit}. Total ${formatValue(totals.reduce((a, b) => a + b, 0))}${unit} over ${data.length} intervals.`
    : `${ariaLabel}. ${emptyLabel}.`;

  return (
    <div className="chart" ref={ref}>
      <p className="sr-only">{summary}</p>
      {!hasData && <p className="chart-empty">{emptyLabel}</p>}
      <div
        className="chart-plot"
        style={{ height }}
        tabIndex={hasData ? 0 : -1}
        role="group"
        aria-label={`${ariaLabel}. Use arrow keys to read each interval.`}
        onKeyDown={(event) => {
          if (!hasData) return;
          if (event.key === "ArrowRight") {
            event.preventDefault();
            setActive((current) => (current === null ? 0 : Math.min(data.length - 1, current + 1)));
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            setActive((current) => (current === null ? data.length - 1 : Math.max(0, current - 1)));
          } else if (event.key === "Home") {
            event.preventDefault();
            setActive(0);
          } else if (event.key === "End") {
            event.preventDefault();
            setActive(data.length - 1);
          } else if (event.key === "Escape") {
            setActive(null);
          }
        }}
        onBlur={() => setActive(null)}
      >
        {width > 0 && (
          <svg width={width} height={height} aria-hidden="true" focusable="false">
            <defs>
              {series.map((entry, index) => (
                <linearGradient key={entry.key} id={`${gradientId}-${index}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={entry.color} stopOpacity="0.32" />
                  <stop offset="100%" stopColor={entry.color} stopOpacity="0.02" />
                </linearGradient>
              ))}
            </defs>

            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={pad.left}
                  x2={pad.left + plotW}
                  y1={y(tick)}
                  y2={y(tick)}
                  className={tick === 0 ? "chart-axis" : "chart-grid"}
                />
                <text x={pad.left - 8} y={y(tick) + 3.5} textAnchor="end" className="chart-tick">
                  {formatValue(tick)}
                </text>
              </g>
            ))}

            {kind === "bar" &&
              data.map((point, index) => {
                let stackTop = 0;
                const x = pad.left + slot * index + (slot - barW) / 2;
                return (
                  <g key={`${point.label}-${index}`} className="chart-bar-group" opacity={active === null || active === index ? 1 : 0.55}>
                    {series.map((entry) => {
                      const value = Number(point.values[entry.key] ?? 0);
                      if (value <= 0) return null;
                      const segment = stacked ? value : value;
                      const base = stacked ? stackTop : 0;
                      stackTop += segment;
                      const top = y(base + segment);
                      const bottom = y(base);
                      return (
                        <rect
                          key={entry.key}
                          x={x}
                          y={top}
                          width={barW}
                          height={Math.max(1, bottom - top)}
                          rx={Math.min(3, barW / 3)}
                          fill={entry.color}
                        />
                      );
                    })}
                    {stacked && totals[index] === 0 && (
                      <rect x={x} y={pad.top + plotH - 1.5} width={barW} height={1.5} rx={0.75} fill="var(--border)" />
                    )}
                  </g>
                );
              })}

            {kind === "line" &&
              series.map((entry, index) => (
                <g key={entry.key}>
                  <polygon
                    points={`${pad.left + slot / 2},${pad.top + plotH} ${linePaths[index]} ${pad.left + slot * (data.length - 1) + slot / 2},${pad.top + plotH}`}
                    fill={`url(#${gradientId}-${index})`}
                  />
                  <polyline points={linePaths[index]} fill="none" stroke={entry.color} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
                  {data.map((point, i) => (
                    <circle
                      key={`${entry.key}-${i}`}
                      cx={pad.left + slot * i + slot / 2}
                      cy={y(Number(point.values[entry.key] ?? 0))}
                      r={active === i ? 3.2 : 1.6}
                      fill="var(--surface)"
                      stroke={entry.color}
                      strokeWidth={1.6}
                    />
                  ))}
                </g>
              ))}

            {xTickIndexes.map((index) => (
              <text
                key={index}
                x={Math.min(Math.max(pad.left + slot * index + slot / 2, pad.left + 10), pad.left + plotW - 10)}
                y={height - 6}
                textAnchor={index === 0 ? "start" : index === data.length - 1 ? "end" : "middle"}
                className="chart-tick"
              >
                {shortDay(data[index]?.label ?? "")}
              </text>
            ))}

            {active !== null && (
              <line
                x1={pad.left + slot * active + slot / 2}
                x2={pad.left + slot * active + slot / 2}
                y1={pad.top}
                y2={pad.top + plotH}
                className="chart-guide"
              />
            )}
          </svg>
        )}

        <div
          className="chart-hit"
          onMouseLeave={() => setActive(null)}
          onMouseMove={(event) => {
            if (data.length === 0 || slot <= 0) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            const index = Math.floor((event.clientX - bounds.left - pad.left) / slot);
            setActive(Math.max(0, Math.min(data.length - 1, index)));
          }}
        />

        {activePoint && (
          <div className="chart-tooltip" style={{ left: tooltipLeft, top: 0 }} role="presentation">
            <strong>{shortDay(activePoint.label)}</strong>
            {series.map((entry) => (
              <span key={entry.key} className="chart-tooltip-row">
                <i style={{ background: entry.color }} />
                {entry.label}
                <b>
                  {formatValue(Number(activePoint.values[entry.key] ?? 0))}
                  {unit}
                </b>
              </span>
            ))}
          </div>
        )}
      </div>

      {series.length > 1 && (
        <ul className="chart-legend" aria-hidden="true">
          {series.map((entry) => (
            <li key={entry.key}>
              <i style={{ background: entry.color }} />
              {entry.label}
            </li>
          ))}
        </ul>
      )}
      {!hasData && <p className="chart-note">{zeroLabel}</p>}
    </div>
  );
}

/** Ranked breakdown rows: a label, a value and a proportional bar. */
export function RankList({
  rows,
  unit = "",
  emptyLabel,
  max: maxOverride,
}: {
  rows: Array<{ label: ReactNode; value: number; hint?: ReactNode; tone?: string }>;
  unit?: string;
  emptyLabel: string;
  max?: number;
}) {
  if (rows.length === 0) return <p className="chart-empty">{emptyLabel}</p>;
  const max = maxOverride ?? Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="rank-list">
      {rows.map((row, index) => (
        <li key={index}>
          <div className="rank-head">
            <span className="rank-label">{row.label}</span>
            <span className="rank-value">
              {formatCompact(row.value)}
              {unit}
            </span>
          </div>
          <div className="rank-track" aria-hidden="true">
            <span style={{ width: `${Math.max(row.value > 0 ? 2 : 0, (row.value / max) * 100)}%`, background: row.tone ?? "var(--chart-1)" }} />
          </div>
          {row.hint && <span className="rank-hint">{row.hint}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Inline trend for a headline number. Flat series stay flat instead of drawing a spike. */
export function Sparkline({ values, height = 48, label }: { values: number[]; height?: number; label?: string }) {
  const gradientId = useId();
  if (values.length === 0) return null;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const series = values.length === 1 ? [values[0]!, values[0]!] : values;
  const step = 100 / (series.length - 1);
  const points = series.map((value, index) => [index * step, max === min ? 50 : 92 - ((value - min) / span) * 80] as const);
  const line = points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  return (
    <svg
      className="sparkline"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      style={{ height }}
      role="img"
      aria-label={label ?? `Trend across ${values.length} intervals, from ${min} to ${max}`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--chart-1)" stopOpacity="0.35" />
          <stop offset="100%" stopColor="var(--chart-1)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L100,100 L0,100 Z`} fill={`url(#${gradientId})`} />
      <path d={line} fill="none" stroke="var(--chart-1)" strokeWidth="1.4" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
