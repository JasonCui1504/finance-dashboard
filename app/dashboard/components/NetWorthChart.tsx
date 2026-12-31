"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DELTA_DOWN, DELTA_UP, fmtPct, fmtUSD } from "./format";
import {
  ChangeBreakdown,
  GoalPanel,
  WhatIfs,
  effective,
  spendModel,
  valueAfter,
  type Breakdown,
  type Goal,
  type Overrides,
  type Projection,
  type Scenario,
} from "./NetWorthPanels";

type Point = { date: string; value: number };
/** Running totals of what moved net worth (lib/finance/smoothed.ts). */
type Flow = { date: string; earned: number; spent: number; invested: number };

type Mode = "actual" | "smoothed";

const RANGES = [
  { key: "30", label: "30D", days: 30 },
  { key: "90", label: "90D", days: 90 },
  { key: "365", label: "1Y", days: 365 },
  { key: "all", label: "All", days: Infinity },
] as const;

const W = 800;
const H = 260;
const PAD = { top: 16, right: 16, bottom: 28, left: 64 };
const LINE = "#3987e5";
const EX_LINE = "#8ecbff"; // light blue: net worth without retirement
const PROJ = "#8aa498";
const GOAL = "#c98500";
const N = 121; // fixed sample count so ranges of different lengths can morph
const MORPH_MS = 350;

function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) return [min];
  const span = max - min;
  const step = Math.pow(10, Math.floor(Math.log10(span / count)));
  const err = (span / count) / step;
  const mult = err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
  const s = step * mult;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / s) * s; v <= max; v += s) ticks.push(v);
  return ticks;
}

function shortUSD(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `$${Math.round(v / 1_000)}k`;
  return `$${Math.round(v)}`;
}

/** Linear resample of a series to exactly N values. */
function resample(points: Point[], n: number): number[] {
  const L = points.length;
  if (L === 0) return [];
  if (L === 1) return Array(n).fill(points[0].value);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i * (L - 1)) / (n - 1);
    const lo = Math.floor(t);
    const hi = Math.min(L - 1, lo + 1);
    const frac = t - lo;
    out.push(points[lo].value * (1 - frac) + points[hi].value * frac);
  }
  return out;
}

const addDays = (iso: string, n: number) =>
  new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
const fmtDay = (iso: string, year = true) =>
  new Date(iso + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(year ? { year: "numeric" } : {}),
  });

const signedUSD = (v: number) => `${v > 0 ? "+" : ""}${fmtUSD(v, 0)}`;

const DAYS_PER_MONTH = 365.25 / 12;
/** Below this, a monthly pace would mostly be one paycheck or market swing. */
const MIN_PACE_DAYS = 14;

/** How the drawn line moved over the chosen range, and at what monthly pace. */
function rangeStats(points: Point[]) {
  const first = points[0];
  const last = points[points.length - 1];
  const change = last.value - first.value;
  const days = (Date.parse(last.date) - Date.parse(first.date)) / 86_400_000;
  const months = days / DAYS_PER_MONTH;
  const paced = days >= MIN_PACE_DAYS;
  // Percentages mean nothing from a zero or negative start.
  const ratio = first.value > 0 && last.value > 0 ? last.value / first.value : null;
  return {
    from: first.date,
    change,
    changePct: ratio != null ? (ratio - 1) * 100 : null,
    months: paced ? months : null,
  };
}

/** Draws `target`, easing the samples toward it whenever it changes. */
function useMorph(target: number[]): number[] {
  const [samples, setSamples] = useState(target);
  const samplesRef = useRef(target);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      samplesRef.current = target;
      setSamples(target);
      return;
    }
    if (
      target.length !== samplesRef.current.length ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      samplesRef.current = target;
      setSamples(target);
      return;
    }
    const from = [...samplesRef.current];
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / MORPH_MS);
      const eased = 1 - Math.pow(1 - p, 3);
      const next = from.map((v, i) => v + (target[i] - v) * eased);
      samplesRef.current = next;
      setSamples(next);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return samples;
}

function Stat({ label, value, sub, sign, title, italic = false }: { label: string; value: string; sub?: string; sign: number; title: string; italic?: boolean }) {
  return (
    <div className={`rounded-md border border-line bg-canvas/40 px-3 py-2 ${italic ? "italic" : ""}`} title={title}>
      <dt className="text-[11px] text-faint">{label}</dt>
      <dd className="text-sm tabular-nums" style={{ color: sign > 0 ? DELTA_UP : sign < 0 ? DELTA_DOWN : undefined }}>
        {value}
        {sub && <span className="ml-1 text-xs">{sub}</span>}
      </dd>
    </div>
  );
}

export default function NetWorthChart({
  data,
  smoothed,
  exRetirement = null,
  flows = [],
  projection,
  goal: savedGoal = null,
  cash = null,
  label = "Net worth",
}: {
  data: Point[];
  /** Same dates as `data`, smoothed (lib/finance/smoothed.ts). */
  smoothed?: Point[];
  /** Both lines again without retirement, same dates as `data`. */
  exRetirement?: { actual: Point[]; smoothed: Point[] } | null;
  /** Same dates as `data`; empty when pay or bank balances aren't known. */
  flows?: Flow[];
  projection?: Projection | null;
  goal?: Goal | null;
  /** Bank cash today, for an emergency-fund goal. */
  cash?: number | null;
  label?: string;
}) {
  const [overrides, setOverrides] = useState<Overrides>({});
  const [goal, setGoal] = useState<Goal | null>(savedGoal);
  const [months, setMonths] = useState<{ from: string; to: string } | null>(null);
  const [scenario, setScenario] = useState<Scenario>("budget");
  const eff = projection ? effective(projection, overrides) : null;
  const model = projection ? spendModel(projection, months) : null;
  // The what-if the dashed line follows.
  const byMonths = scenario === "months" && model != null;
  const rate = eff ? (byMonths ? eff.pay - model.avg : eff.perMonth) : 0;
  const [range, setRange] = useState<(typeof RANGES)[number]["key"]>("90");
  const [mode, setMode] = useState<Mode>("smoothed");
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const canSmooth = Boolean(smoothed && smoothed.length === data.length && data.length > 1);
  const smooth = mode === "smoothed" && canSmooth;

  const points = useMemo(() => {
    const series = smooth ? smoothed! : data;
    const days = RANGES.find((r) => r.key === range)!.days;
    return days === Infinity ? series : series.slice(-days);
  }, [data, smoothed, smooth, range]);
  // Same dates as `points`, so one index reads both.
  const exPoints = useMemo(() => {
    const series = smooth ? exRetirement?.smoothed : exRetirement?.actual;
    return series && series.length === data.length ? series.slice(-points.length) : [];
  }, [exRetirement, smooth, data, points]);
  const actualByDate = useMemo(() => new Map(data.map((p) => [p.date, p.value])), [data]);

  // Days of on-budget projection: a third of the visible span, 2 weeks to 6 months.
  const ahead =
    smooth && projection && points.length > 1
      ? Math.max(14, Math.min(183, Math.round((points.length - 1) / 3)))
      : 0;
  const projAt = (days: number) => (eff ? valueAfter(points[points.length - 1].value, eff, days, rate) : 0);
  const projEnd = ahead && eff ? projAt(ahead) : null;
  // The goal line shows when it's near enough not to flatten the chart.
  const goalValue = goal?.type === "networth" ? goal.amount : null;

  const target = useMemo(() => resample(points, N), [points]);

  const exTarget = useMemo(() => resample(exPoints, N), [exPoints]);
  const samples = useMorph(target);
  const exSamples = useMorph(exTarget);

  const geom = useMemo(() => {
    if (samples.length < 2) return null;
    const all = [...samples, ...exSamples, ...(projEnd != null ? [projEnd] : [])];
    const dataMin = Math.min(...all);
    const dataMax = Math.max(...all);
    const near = goalValue != null && goalValue <= dataMax + (dataMax - dataMin) * 1.5 && goalValue >= dataMin - (dataMax - dataMin) * 1.5;
    const min = near ? Math.min(dataMin, goalValue!) : dataMin;
    const max = near ? Math.max(dataMax, goalValue!) : dataMax;
    const spread = max - min || max * 0.02 || 1;
    const lo = min - spread * 0.08;
    const hi = max + spread * 0.08;
    const plotW = W - PAD.left - PAD.right;
    // The history takes the left part of the plot when a projection follows it.
    const histFrac = ahead ? (points.length - 1) / (points.length - 1 + ahead) : 1;
    const x = (frac: number) => PAD.left + frac * plotW;
    const xh = (frac: number) => x(frac * histFrac);
    const y = (v: number) =>
      PAD.top + (1 - (v - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);
    const toPath = (vs: number[]) =>
      vs
        .map(
          (v, i) =>
            `${i === 0 ? "M" : "L"}${xh(i / (N - 1)).toFixed(1)},${y(v).toFixed(1)}`
        )
        .join("");
    const path = toPath(samples);
    const exPath = exSamples.length ? toPath(exSamples) : null;
    const area = `${path}L${xh(1).toFixed(1)},${H - PAD.bottom}L${PAD.left},${
      H - PAD.bottom
    }Z`;
    // The projection is a gentle curve when investments grow: sample it.
    const projPath =
      projEnd != null
        ? Array.from({ length: 25 }, (_, k) => {
            const days = (ahead * k) / 24;
            const v = k === 0 ? samples[N - 1] : samples[N - 1] + (projAt(days) - points[points.length - 1].value);
            return `${k === 0 ? "M" : "L"}${x(histFrac + (1 - histFrac) * (k / 24)).toFixed(1)},${y(v).toFixed(1)}`;
          }).join("")
        : null;
    return { x, xh, y, histFrac, path, exPath, area, projPath, goalY: near ? y(goalValue!) : null, ticks: niceTicks(lo, hi) };
    // projAt reads eff and rate, which the deps below cover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [samples, exSamples, projEnd, ahead, points, goalValue, rate, eff?.growth, eff?.invest]);

  if (!geom || points.length < 2) {
    return (
      <p className="py-10 text-center text-sm text-faint">
        Not enough history yet — snapshots build this chart one day at a time.
      </p>
    );
  }

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const frac = (px - PAD.left) / (W - PAD.left - PAD.right);
    // Index into history, then on into the projection's days.
    const i = Math.round(frac * (points.length - 1 + ahead));
    setHover(Math.max(0, Math.min(points.length - 1 + ahead, i)));
  }

  const last = points[points.length - 1];
  const stats = rangeStats(points);
  // Pay − spending + investments over the range. Always measured against the
  // smoothed line: on the actual one, paydays and card payments move it too.
  const breakdown: Breakdown | null = (() => {
    if (!canSmooth || flows.length !== data.length) return null;
    const i = data.length - points.length;
    const [a, b] = [flows[i], flows[flows.length - 1]];
    const earned = b.earned - a.earned;
    const spent = b.spent - a.spent;
    const invested = b.invested - a.invested;
    const saved = earned - spent + invested;
    return { earned, spent, invested, saved, other: smoothed![data.length - 1].value - smoothed![i].value - saved };
  })();
  const projected = hover != null && hover > points.length - 1;
  const h: Point | null =
    hover == null
      ? null
      : projected
        ? {
            date: addDays(last.date, hover - (points.length - 1)),
            value: projAt(hover - (points.length - 1)),
          }
        : points[hover];
  const hEx = hover != null && !projected ? exPoints[hover] : undefined;
  const hActual = h && smooth && !projected ? actualByDate.get(h.date) : undefined;
  const xLabels = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  // Position of history point i (or projection day past the end) across the plot.
  const hoverFrac = (i: number) => i / (points.length - 1 + ahead);
  const projEndDate = ahead ? addDays(last.date, ahead) : null;

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex flex-wrap items-center gap-1">
          {canSmooth && (
            <div className="mr-2 flex gap-0.5 rounded-md border border-line p-0.5" role="group" aria-label="Line">
              {(["smoothed", "actual"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setMode(m)}
                  aria-pressed={mode === m}
                  className={`rounded px-2.5 py-0.5 text-xs transition-colors ${
                    mode === m ? "bg-lift text-prose" : "text-faint hover:text-subtle"
                  }`}
                >
                  {m === "actual" ? "Actual" : "Smoothed"}
                </button>
              ))}
            </div>
          )}
          {RANGES.map((r) => (
            <button
              key={r.key}
              onClick={() => setRange(r.key)}
              className={`rounded px-2.5 py-1 text-xs transition-colors ${
                range === r.key
                  ? "bg-lift text-prose"
                  : "text-faint hover:text-subtle"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <dl className="grid w-full grid-cols-2 gap-2 sm:ml-auto sm:flex sm:w-auto">
          {breakdown ? (
            <Stat
              label={`You saved since ${fmtDay(stats.from, false)}`}
              value={signedUSD(breakdown.saved)}
              sign={breakdown.saved}
              title="Pay earned − bills and card spending + change in investments. Reimbursements and transfers aren't counted."
            />
          ) : (
            <Stat
              label={`Since ${fmtDay(stats.from, false)}`}
              value={signedUSD(stats.change)}
              sub={stats.changePct != null ? `(${fmtPct(stats.changePct, 1)})` : undefined}
              sign={stats.change}
              title={`${smooth ? "Smoothed" : "Actual"} ${label.toLowerCase()} since ${fmtDay(stats.from)}`}
            />
          )}
          {stats.months != null && (
            <Stat
              label="Per month"
              value={signedUSD((breakdown?.saved ?? stats.change) / stats.months)}
              sign={breakdown?.saved ?? stats.change}
              title="The amount beside this, divided by the months in this range"
            />
          )}
          {eff && (
            <Stat
              italic
              label={byMonths ? `If you spend like ${model.label}` : "If you stick to your budget"}
              value={`${signedUSD(rate)} a month`}
              sign={rate}
              title="The what-if the dashed line follows. Change it under the chart."
            />
          )}
        </dl>
      </div>
      {/* Always takes its line, so hovering doesn't shift the chart. */}
      <div className="mb-1 min-h-4 text-xs text-subtle tabular-nums">
        {h && (
          <>
            {fmtDay(h.date)}
            {" · "}
            {projected && <span className="text-faint">{byMonths ? `spending like ${model.label} ` : "on budget "}</span>}
            <span className="text-prose">{fmtUSD(h.value)}</span>
            {hActual != null && <span className="text-faint"> · actual {fmtUSD(hActual)}</span>}
            {hEx && (
              <span style={{ color: EX_LINE }}> · without retirement {fmtUSD(hEx.value)}</span>
            )}
          </>
        )}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`${label} over time, currently ${fmtUSD(last.value)}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="nw-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={LINE} stopOpacity="0.22" />
            <stop offset="100%" stopColor={LINE} stopOpacity="0" />
          </linearGradient>
        </defs>
        {/* gridlines + y ticks */}
        {geom.ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={geom.y(t)}
              y2={geom.y(t)}
              stroke="#243028"
              strokeWidth="1"
            />
            <text
              x={PAD.left - 8}
              y={geom.y(t) + 3.5}
              textAnchor="end"
              fontSize="11"
              fill="#8aa498"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {shortUSD(t)}
            </text>
          </g>
        ))}
        {/* x labels */}
        {xLabels.map((i) => (
          <text
            key={i}
            x={geom.x(hoverFrac(i))}
            y={H - 8}
            textAnchor={i === 0 ? "start" : i === points.length - 1 && !ahead ? "end" : "middle"}
            fontSize="11"
            fill="#8aa498"
          >
            {fmtDay(points[i].date, false)}
          </text>
        ))}
        {projEndDate && (
          <text x={geom.x(1)} y={H - 8} textAnchor="end" fontSize="11" fill="#8aa498">
            {fmtDay(projEndDate, false)}
          </text>
        )}
        {/* on-budget projection */}
        {projEnd != null && (
          <g className="fin-fade">
            <path d={geom.projPath ?? ""} fill="none" stroke={PROJ} strokeWidth="1.5" strokeDasharray="5 4" />
            <text
              x={geom.x(1)}
              y={geom.y(projEnd) + (projEnd >= samples[N - 1] ? -8 : 14)}
              textAnchor="end"
              fontSize="11"
              fill={PROJ}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {byMonths ? `Like ${model.label}` : "On budget"}: {shortUSD(projEnd)}
            </text>
          </g>
        )}
        {/* goal */}
        {geom.goalY != null && goalValue != null && (
          <g>
            <line x1={PAD.left} x2={W - PAD.right} y1={geom.goalY} y2={geom.goalY} stroke={GOAL} strokeWidth="1" strokeDasharray="2 4" />
            <text x={PAD.left + 6} y={geom.goalY - 5} fontSize="11" fill={GOAL} style={{ fontVariantNumeric: "tabular-nums" }}>
              Goal {shortUSD(goalValue)}
            </text>
          </g>
        )}
        {/* gradient area + animated line */}
        <path d={geom.area} fill="url(#nw-area)" className="fin-fade" />
        <path
          d={geom.path}
          fill="none"
          stroke={LINE}
          strokeWidth="2"
          pathLength={1}
          className="fin-draw"
        />
        {/* net worth without retirement: no fin-draw, which would replace the dots */}
        {geom.exPath && (
          <g className="fin-fade">
            <path
              d={geom.exPath}
              fill="none"
              stroke={EX_LINE}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray="0.1 5"
            />
            <text
              x={geom.xh(1) + (ahead ? 8 : 0)}
              y={geom.y(exSamples[N - 1]) + (ahead ? 3.5 : -8)}
              textAnchor={ahead ? "start" : "end"}
              fontSize="11"
              fill={EX_LINE}
            >
              Without retirement
            </text>
          </g>
        )}
        {/* pulsing endpoint */}
        <circle
          cx={geom.xh(1)}
          cy={geom.y(samples[N - 1])}
          r="4"
          fill={LINE}
          opacity="0.5"
          className="fin-pulse"
        />
        <circle
          cx={geom.xh(1)}
          cy={geom.y(samples[N - 1])}
          r="4"
          fill={LINE}
          stroke="#141c17"
          strokeWidth="2"
        />
        {/* hover crosshair */}
        {h && hover != null && (
          <g>
            <line
              x1={geom.x(hoverFrac(hover))}
              x2={geom.x(hoverFrac(hover))}
              y1={PAD.top}
              y2={H - PAD.bottom}
              stroke="#8aa498"
              strokeWidth="1"
              opacity="0.5"
            />
            <circle
              cx={geom.x(hoverFrac(hover))}
              cy={geom.y(h.value)}
              r="5"
              fill={projected ? PROJ : LINE}
              stroke="#141c17"
              strokeWidth="2"
            />
            {hEx && (
              <circle
                cx={geom.x(hoverFrac(hover))}
                cy={geom.y(hEx.value)}
                r="4"
                fill={EX_LINE}
                stroke="#141c17"
                strokeWidth="2"
              />
            )}
          </g>
        )}
      </svg>
      {(breakdown || (projection && eff)) && (
        <div className="mt-4 grid gap-4 border-t border-line pt-4 md:grid-cols-2">
          {breakdown && <ChangeBreakdown breakdown={breakdown} since={fmtDay(stats.from, false)} />}
          {projection && eff && (
            <WhatIfs
              projection={projection}
              eff={eff}
              overrides={overrides}
              setOverrides={setOverrides}
              model={model}
              setMonths={setMonths}
              scenario={scenario}
              setScenario={setScenario}
              goal={goal}
              netWorthNow={(canSmooth ? smoothed! : data)[data.length - 1].value}
              cash={cash}
            />
          )}
        </div>
      )}
      <GoalPanel
        goal={goal}
        onSaved={setGoal}
        netWorthNow={(canSmooth ? smoothed! : data)[data.length - 1].value}
        cash={cash}
        recentSpend={projection?.recentSpend ?? 0}
      />
    </div>
  );
}

