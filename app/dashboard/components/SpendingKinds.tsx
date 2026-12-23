"use client";

import { useState } from "react";
import { fmtUSD } from "./format";
import { SPENT_COLOR } from "./SpendingRangeChart";

export const LUMPY_COLOR = "#c98500";

type KindMonth = { month: string; everyday: number; lumpy: number; partial: boolean };
type GroupMonth = { month: string; kind: "everyday" | "lumpy"; label: string; total: number };
type LumpyItem = { date: string; description: string; amount: number; label: string };

type Span = "6" | "12" | "all";
const SPANS: { key: Span; label: string }[] = [
  { key: "6", label: "6 months" },
  { key: "12", label: "12 months" },
  { key: "all", label: "All" },
];

const monthShort = (m: string) =>
  new Date(m + "-01T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
const monthLong = (m: string) =>
  new Date(m + "-01T00:00:00Z").toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const dayShort = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * Everyday and lumpy spending side by side, on one scale. Averages use
 * complete months only, so lumpy costs average out over the whole span
 * instead of making one month look like the norm.
 */
export default function SpendingKinds({
  months,
  groups,
  lumpyItems,
}: {
  months: KindMonth[];
  groups: GroupMonth[];
  lumpyItems: LumpyItem[];
}) {
  const [span, setSpan] = useState<Span>("12");
  const shown = span === "all" ? months : months.slice(-Number(span));
  const complete = shown.filter((m) => !m.partial);
  const scale = Math.max(1, ...shown.map((m) => Math.max(m.everyday, m.lumpy)));
  const inSpan = new Set(complete.map((m) => m.month));
  const avg = (k: "everyday" | "lumpy") =>
    complete.length ? complete.reduce((s, m) => s + m[k], 0) / complete.length : null;
  const everydayAvg = avg("everyday");
  const lumpyAvg = avg("lumpy");
  const anyLumpy = lumpyItems.length > 0;

  const topGroups = (kind: "everyday" | "lumpy") => {
    const totals = new Map<string, number>();
    for (const g of groups) {
      if (g.kind === kind && inSpan.has(g.month)) totals.set(g.label, (totals.get(g.label) ?? 0) + g.total);
    }
    return [...totals]
      .map(([label, total]) => ({ label, perMonth: total / Math.max(1, complete.length) }))
      .filter((g) => Math.abs(g.perMonth) >= 0.5)
      .sort((a, b) => b.perMonth - a.perMonth);
  };

  const first = shown[0]?.month;
  const items = lumpyItems.filter((i) => first == null || i.date.slice(0, 7) >= first);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-faint">
          Charges over your lumpy threshold count as lumpy, plus anything you mark; review them in Manage → Spending → Lumpy spending.
        </p>
        <div className="flex gap-1">
          {SPANS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setSpan(s.key)}
              className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                span === s.key ? "bg-lift text-prose" : "text-faint hover:text-subtle"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel
          title="Everyday"
          hint="Bills, groceries, dining, getting around"
          color={SPENT_COLOR}
          kind="everyday"
          months={shown}
          scale={scale}
          average={everydayAvg}
          completeCount={complete.length}
          groups={topGroups("everyday")}
        />
        <Panel
          title="Lumpy"
          hint="Trips, annual fees, one-off purchases"
          color={LUMPY_COLOR}
          kind="lumpy"
          months={shown}
          scale={scale}
          average={anyLumpy ? lumpyAvg : null}
          completeCount={complete.length}
          groups={topGroups("lumpy")}
          empty={!anyLumpy}
        >
          {items.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[11px] uppercase tracking-wide text-faint">Largest</p>
              {items.slice(0, 5).map((i, k) => (
                <div key={k} className="flex items-baseline gap-2 text-xs">
                  <span className="w-12 shrink-0 tabular-nums text-faint">{dayShort(i.date)}</span>
                  <span className="min-w-0 flex-1 truncate text-subtle" title={i.description}>
                    {i.description}
                  </span>
                  <span className="tabular-nums text-prose">{fmtUSD(i.amount, 0)}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {everydayAvg != null && (
        <p className="text-xs text-faint">
          {complete.length} complete month{complete.length === 1 ? "" : "s"}:{" "}
          <span className="text-subtle">{fmtUSD(everydayAvg, 0)}</span> everyday +{" "}
          <span className="text-subtle">{fmtUSD(lumpyAvg ?? 0, 0)}</span> lumpy ={" "}
          <span className="text-prose">{fmtUSD(everydayAvg + (lumpyAvg ?? 0), 0)}</span> an average month.
          {shown.some((m) => m.partial) && " Faded bars are months whose statements aren't all in, left out of averages."}
        </p>
      )}
    </div>
  );
}

function Panel({
  title,
  hint,
  color,
  kind,
  months,
  scale,
  average,
  completeCount,
  groups,
  empty = false,
  children,
}: {
  title: string;
  hint: string;
  color: string;
  kind: "everyday" | "lumpy";
  months: KindMonth[];
  scale: number;
  average: number | null;
  completeCount: number;
  groups: { label: string; perMonth: number }[];
  empty?: boolean;
  children?: React.ReactNode;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const complete = months.filter((m) => !m.partial);
  const last = complete.at(-1);
  const prev = complete.at(-2);
  const h = hover != null ? months[hover] : null;
  const topMax = Math.max(1, ...groups.map((g) => g.perMonth));

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 text-sm text-prose">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
            {title}
          </p>
          <p className="mt-0.5 text-[11px] text-faint">{hint}</p>
        </div>
        <div className="text-right">
          <p className="text-xl tabular-nums text-prose">
            {average == null ? "—" : fmtUSD(average, 0)}
            <span className="text-xs text-faint"> /mo</span>
          </p>
          <p className="text-[11px] text-faint">
            {h
              ? `${monthLong(h.month)}: ${fmtUSD(h[kind], 0)}${h.partial ? " so far" : ""}`
              : last && prev
                ? `${monthShort(last.month)} ${fmtUSD(last[kind], 0)} · ${monthShort(prev.month)} ${fmtUSD(prev[kind], 0)}`
                : `average of ${completeCount} complete month${completeCount === 1 ? "" : "s"}`}
          </p>
        </div>
      </div>

      {empty ? (
        <p className="rounded-md bg-canvas/40 p-3 text-xs text-faint">
          Nothing counts as lumpy yet. Set a threshold in Manage → Spending → Lumpy spending, or set a
          row&apos;s Kind to Lumpy in Recent transactions.
        </p>
      ) : (
        <>
          {/* monthly bars, one scale for both panels */}
          <div>
            <div className="relative flex h-28 items-end gap-1" onMouseLeave={() => setHover(null)}>
              {months.map((m, i) => {
                const v = Math.max(0, m[kind]);
                return (
                  <div
                    key={m.month}
                    className="flex h-full flex-1 flex-col justify-end"
                    onMouseEnter={() => setHover(i)}
                  >
                    <div
                      className="w-full rounded-t-sm transition-opacity"
                      style={{
                        height: `${(v / scale) * 100}%`,
                        minHeight: v > 0 ? 2 : 0,
                        background: color,
                        opacity: m.partial ? 0.3 : hover == null || hover === i ? 0.85 : 0.5,
                      }}
                    />
                  </div>
                );
              })}
              {average != null && average > 0 && (
                <div
                  className="pointer-events-none absolute inset-x-0 border-t border-dashed border-prose/50"
                  style={{ bottom: `${(average / scale) * 100}%` }}
                />
              )}
            </div>
            <div className="mt-1 flex gap-1">
              {months.map((m) => (
                <span key={m.month} className="flex-1 text-center text-[10px] text-faint">
                  {months.length > 8 ? monthShort(m.month).slice(0, 1) : monthShort(m.month)}
                </span>
              ))}
            </div>
          </div>

          {groups.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[11px] uppercase tracking-wide text-faint">Per month, by group</p>
              {groups.slice(0, 6).map((g) => (
                <div key={g.label} className="grid grid-cols-[7rem_1fr_4.5rem] items-center gap-2 text-xs">
                  <span className="truncate text-subtle">{g.label}</span>
                  <div className="h-1.5 rounded-sm bg-canvas/40">
                    <div
                      className="h-1.5 rounded-sm"
                      style={{ width: `${Math.max(0, (g.perMonth / topMax) * 100)}%`, background: color, opacity: 0.7 }}
                    />
                  </div>
                  <span className="text-right tabular-nums text-prose">{fmtUSD(g.perMonth, 0)}</span>
                </div>
              ))}
            </div>
          )}
          {children}
        </>
      )}
    </div>
  );
}
