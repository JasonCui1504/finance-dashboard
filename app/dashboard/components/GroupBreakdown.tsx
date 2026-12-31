"use client";

import { useState } from "react";
import { fmtUSD } from "./format";

export type BreakdownCategory = {
  key: string;
  name: string;
  total: number;
  /**
   * This window measured the way `prev` is (monthly bills spread by day), so
   * the % change compares like with like; can differ from `total`.
   */
  cmpTotal: number;
  /** Same category in the comparison window; null when not comparable. */
  prev: number | null;
  /** Budget scaled to the window, if one is set. */
  budget: number | null;
  /** Biggest first; a last `other` row sums the merchants not listed. */
  merchants: { name: string; total: number; other?: boolean }[];
};

export type BreakdownGroup = BreakdownCategory & {
  color: string;
  categories: BreakdownCategory[];
  /** A short line under the group, e.g. how much came from bills vs cards. */
  note?: string;
};

const OVER = "#e66767";
const GOOD = "#199e70";

function Trend({ total, prev, label }: { total: number; prev: number | null; label: string }) {
  if (prev == null || prev <= 0 || total <= 0) return null;
  const pct = ((total - prev) / prev) * 100;
  // A flat change would render "0%", which is clutter rather than news.
  if (Math.abs(pct) < 1) return null;
  // Spending more than before is the notable direction, so it gets the warm colour.
  return (
    <span className="text-xs tabular-nums" style={{ color: pct > 0 ? OVER : GOOD }} title={label}>
      {pct > 0 ? "+" : ""}
      {pct.toFixed(0)}%
    </span>
  );
}

/** Any spending against a $0 budget is over it. */
const isOver = (total: number, budget: number | null) => budget != null && total > budget + 0.005;

function Bar({ total, budget, max, color }: { total: number; budget: number | null; max: number; color: string }) {
  const over = isOver(total, budget);
  const denom = budget != null && budget > 0 ? budget : max;
  // A category whose returns outweigh its purchases nets negative: no bar.
  const width = over ? 100 : Math.max(0, Math.min(100, (total / Math.max(denom, 1)) * 100));
  // w-full because Safari doesn't stretch the children of a flex button.
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-canvas">
      <div
        className="h-full rounded-full"
        style={{ width: `${width}%`, background: over ? OVER : budget != null ? GOOD : color }}
      />
    </div>
  );
}

function Amount({ total, budget }: { total: number; budget: number | null }) {
  const over = isOver(total, budget);
  return (
    // Too narrow for one line, the budget drops below the amount in one piece.
    <span className="text-right tabular-nums text-prose">
      <span className="inline-block whitespace-nowrap">
        {fmtUSD(total)}
        {budget != null && <span className="ml-1 text-xs text-faint">spent</span>}
      </span>
      {budget != null && (
        <span
          className="ml-1.5 inline-block whitespace-nowrap text-xs"
          style={{ color: over ? OVER : "#8aa498" }}
        >
          / {fmtUSD(budget)} budget
        </span>
      )}
    </span>
  );
}

/**
 * Spending by group (Fixed, Essentials, …): click a group for its
 * categories, a category for where the money went. Ends with the total, which
 * the groups add up to, against all the budgets together.
 */
export default function GroupBreakdown({
  groups,
  net,
  budget,
  budgetNote,
  trendLabel,
}: {
  groups: BreakdownGroup[];
  net: number;
  /** All group budgets added up, or null when none are set. */
  budget: number | null;
  /** What the budget covers, shown on hovering the total. */
  budgetNote: string;
  trendLabel: string;
}) {
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [openCat, setOpenCat] = useState<string | null>(null);
  const shown = groups.filter((g) => Math.abs(g.total) >= 0.005);
  if (shown.length === 0) {
    return <p className="text-sm text-faint">No spending in this period.</p>;
  }
  const max = Math.max(...shown.map((g) => g.total), 1);

  return (
    <ul className="flex flex-col gap-1">
      {shown.map((g) => {
        const open = openGroup === g.key;
        const cats = g.categories.filter((c) => Math.abs(c.total) >= 0.005);
        const catMax = Math.max(...cats.map((c) => c.total), 1);
        // A line with nothing inside it (card credits) isn't a button.
        const expandable = cats.length > 0;
        const head = (
          <>
            <span className="flex w-full items-baseline gap-2 text-sm">
              <span className="h-2.5 w-2.5 shrink-0 self-center rounded-full" style={{ background: g.color }} aria-hidden />
              <span className="text-prose">{g.name}</span>
              <Trend total={g.cmpTotal} prev={g.prev} label={trendLabel} />
              <span className="ml-auto" />
              <Amount total={g.total} budget={g.budget} />
              <span className="w-3 text-xs text-faint" aria-hidden>
                {expandable ? (open ? "▾" : "▸") : ""}
              </span>
            </span>
            {g.note && <span className="-mt-1 pl-[18px] text-xs tabular-nums text-faint">{g.note}</span>}
            <Bar total={g.total} budget={g.budget} max={max} color={g.color} />
          </>
        );
        return (
          <li key={g.key} className="rounded-md">
            {expandable ? (
              <button
                type="button"
                aria-expanded={open}
                onClick={() => {
                  setOpenGroup(open ? null : g.key);
                  setOpenCat(null);
                }}
                className="flex w-full flex-col gap-1.5 rounded-md px-2 py-2 text-left transition-colors hover:bg-lift/40"
              >
                {head}
              </button>
            ) : (
              <div className="flex w-full flex-col gap-1.5 px-2 py-2">{head}</div>
            )}
            {open && (
              <ul className="mb-2 ml-[18px] flex flex-col gap-0.5 border-l border-line pl-3">
                {cats.map((c) => {
                  const catOpen = openCat === c.key;
                  return (
                    <li key={c.key}>
                      <button
                        type="button"
                        aria-expanded={catOpen}
                        onClick={() => setOpenCat(catOpen ? null : c.key)}
                        className="flex w-full flex-col gap-1 rounded px-2 py-1.5 text-left transition-colors hover:bg-lift/40"
                      >
                        <span className="flex w-full items-baseline gap-2 text-sm">
                          <span className="text-subtle">{c.name}</span>
                          <Trend total={c.cmpTotal} prev={c.prev} label={trendLabel} />
                          <span className="ml-auto" />
                          <Amount total={c.total} budget={c.budget} />
                          <span className="w-3 text-xs text-faint" aria-hidden>
                            {c.merchants.length > 0 ? (catOpen ? "▾" : "▸") : ""}
                          </span>
                        </span>
                        <Bar total={c.total} budget={c.budget} max={catMax} color={g.color} />
                      </button>
                      {catOpen && c.merchants.length > 0 && (
                        <ul className="mb-1 ml-2 flex flex-col gap-0.5 py-1 pl-2 text-xs">
                          {c.merchants.map((m) => (
                            <li key={m.other ? "__other__" : m.name} className="flex items-baseline gap-2">
                              <span className={`truncate text-faint ${m.other ? "italic" : ""}`}>{m.name}</span>
                              <span className="ml-auto tabular-nums text-subtle">{fmtUSD(m.total)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
      <li
        className="mt-1 flex flex-col gap-1.5 border-t border-line px-2 pt-3"
        title={budget != null ? budgetNote : undefined}
      >
        <span className="flex w-full items-baseline gap-2 text-sm font-medium">
          <span className="text-prose">Total</span>
          <span className="ml-auto" />
          <Amount total={net} budget={budget} />
          <span className="w-3" aria-hidden />
        </span>
        {budget != null && <Bar total={net} budget={budget} max={budget} color={GOOD} />}
      </li>
    </ul>
  );
}
