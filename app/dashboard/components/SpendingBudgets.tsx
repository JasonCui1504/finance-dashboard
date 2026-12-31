"use client";

import { useState } from "react";
import { fmtUSD } from "./format";
import SpendModeToggle, { applySpendMode, useSpendMode } from "./SpendModeToggle";
import {
  NONE,
  CREDITS,
  MANUAL,
  catKey,
  foldUnknown,
  totalsFor,
  type Day,
  type Monthly,
  type Taxonomy,
} from "./SpendingRange";

type Budget = {
  group_id: number | null;
  category_id: number | null;
  monthly_limit: number;
  /** A group budget that is only the sum of its categories' budgets. */
  from_categories?: boolean;
};

// Severity colours; every state also has a word, never colour alone.
const OVER = "#e66767";
const CLOSE = "#c98500";
const GOOD = "#199e70";
const CLOSE_AT = 0.85;

const MUTED = "#8aa498";

type Line = {
  key: string;
  name: string;
  spent: number;
  limit: number;
  /** Everything spent was logged bills (rent, utilities): fixed, not a warning. */
  billsOnly?: boolean;
};
type Status = { kind: "over" | "close" | "ok" | "bills"; text: string; color: string };

function statusOf({ spent, limit, billsOnly }: Line): Status {
  if (spent > limit + 0.005) {
    return { kind: "over", text: `Over by ${fmtUSD(spent - limit)}`, color: OVER };
  }
  if (billsOnly) {
    return { kind: "bills", text: limit - spent < 0.005 ? "Bills paid" : `Bills paid · ${fmtUSD(limit - spent)} under`, color: MUTED };
  }
  if (limit > 0 && limit - spent < 0.005) {
    return { kind: "close", text: "At the limit", color: CLOSE };
  }
  if (limit > 0 && spent >= limit * CLOSE_AT) {
    return { kind: "close", text: `Close: ${fmtUSD(limit - spent)} left`, color: CLOSE };
  }
  return { kind: "ok", text: `${fmtUSD(limit - spent)} left`, color: GOOD };
}

const monthLabel = (m: string, long = false) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: long ? "long" : "short",
    year: "numeric",
    timeZone: "UTC",
  });
function monthsBack(month: string, n: number): string[] {
  const [y, m] = month.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
}
function lastDay(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
const shortDay = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function Bar({ spent, limit, color, todayShare }: { spent: number; limit: number; color: string; todayShare: number | null }) {
  // Over budget fills the bar; under, the fill is the share used.
  const pct = limit > 0 ? Math.min(1, Math.max(0, spent / limit)) : spent > 0.005 ? 1 : 0;
  return (
    <div className="relative h-2 w-full overflow-hidden rounded-full bg-canvas" aria-hidden>
      <div className="h-full rounded-full" style={{ width: `${pct * 100}%`, background: color }} />
      {todayShare != null && (
        <div className="absolute inset-y-0 w-px bg-subtle/70" style={{ left: `${todayShare * 100}%` }} />
      )}
    </div>
  );
}

function Row({ line, todayShare, indent }: { line: Line; todayShare: number | null; indent?: boolean }) {
  const s = statusOf(line);
  const pct = line.limit > 0 ? Math.round((line.spent / line.limit) * 100) : null;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-line py-2 sm:grid-cols-[11rem_minmax(0,1fr)_13rem_11rem]">
      <span className={`truncate text-sm text-prose ${indent ? "sm:pl-3" : ""}`}>{line.name}</span>
      <span className="order-last col-span-2 sm:order-none sm:col-span-1">
        <Bar spent={line.spent} limit={line.limit} color={s.color} todayShare={todayShare} />
      </span>
      <span className="text-right text-sm tabular-nums text-subtle">
        {fmtUSD(line.spent)} <span className="text-faint">of {fmtUSD(line.limit)}</span>
        {pct != null && <span className="ml-1.5 text-xs text-faint">{pct}%</span>}
      </span>
      <span className="hidden text-right text-xs sm:block" style={{ color: s.color }}>
        {s.kind === "over" ? "▲ " : s.kind === "close" ? "● " : ""}
        {s.text}
      </span>
      <span className="col-span-2 -mt-1 text-xs sm:hidden" style={{ color: s.color }}>
        {s.kind === "over" ? "▲ " : s.kind === "close" ? "● " : ""}
        {s.text}
      </span>
    </li>
  );
}

type Section = { group: Line; lines: Line[]; whole: boolean };

function Sections({ sections, todayShare }: { sections: Section[]; todayShare: number | null }) {
  return (
    <div className="flex flex-col gap-4">
      {sections.map((s) => (
        <div key={s.group.key}>
          {s.whole ? (
            <ul>
              <Row line={s.group} todayShare={todayShare} />
            </ul>
          ) : (
            <>
              <div className="flex items-baseline gap-2 pb-1">
                <p className="text-xs uppercase tracking-wide text-faint">{s.group.name}</p>
                <p className="text-xs tabular-nums text-faint">
                  {fmtUSD(s.group.spent)} of {fmtUSD(s.group.limit)}
                </p>
              </div>
              <ul>
                {s.lines.map((l) => (
                  <Row key={l.key} line={l} todayShare={todayShare} />
                ))}
              </ul>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Every budget against what was spent in one calendar month, counted the
 * same way as the All spending breakdown: card purchases net of refunds,
 * logged bills on the 1st, card credits taken off or not as chosen there.
 */
export default function SpendingBudgets({
  days: allDays,
  monthly,
  taxonomy,
  budgets,
  today,
}: {
  days: Day[];
  monthly: Monthly[];
  taxonomy: Taxonomy;
  budgets: Budget[];
  /** YYYY-MM-DD, local. */
  today: string;
}) {
  const mode = useSpendMode();
  const days = applySpendMode(allDays, mode);
  const thisMonth = today.slice(0, 7);
  const [month, setMonth] = useState(thisMonth);

  if (budgets.length === 0) {
    return (
      <p className="text-sm text-faint">
        No budgets yet. Set monthly budgets for categories or groups under Manage → Categories.
      </p>
    );
  }

  const current = month === thisMonth;
  const to = current ? today : lastDay(month);
  const known = new Set([NONE, MANUAL, CREDITS, ...taxonomy.categories.map((c) => catKey(c.id))]);
  const totals = foldUnknown(totalsFor(days, monthly, `${month}-01`, to), known);
  const line = (key: string, name: string, ids: number[], limit: number): Line => {
    const spent = ids.reduce((s, id) => s + (totals.byCategory.get(catKey(id)) ?? 0), 0);
    const bills = ids.reduce((s, id) => s + (totals.billsByCategory.get(catKey(id)) ?? 0), 0);
    return { key, name, spent, limit, billsOnly: spent > 0.005 && Math.abs(spent - bills) < 0.005 };
  };
  // A $0 budget with nothing spent is just unset; listed in the footnote.
  const unset: string[] = [];

  // Sections in the taxonomy's own order: a group budgeted by its categories
  // lists them with a subtotal; a group budgeted as a whole is one line.
  const catBudget = new Map(budgets.filter((b) => b.category_id != null).map((b) => [b.category_id!, b.monthly_limit]));
  const sections = taxonomy.groups.flatMap((g): Section[] => {
    const cats = taxonomy.categories.filter((c) => c.group_id === g.id);
    const lines: Line[] = cats
      .filter((c) => catBudget.has(c.id))
      .map((c) => line(`c${c.id}`, c.name, [c.id], catBudget.get(c.id)!))
      .filter((l) => {
        const keep = l.limit > 0 || Math.abs(l.spent) >= 0.005;
        if (!keep) unset.push(l.name);
        return keep;
      });
    const own = budgets.find((b) => b.group_id === g.id && !b.from_categories);
    if (lines.length > 0) {
      const subtotal: Line = {
        key: `g${g.id}`,
        name: g.name,
        spent: lines.reduce((s, l) => s + l.spent, 0),
        limit: lines.reduce((s, l) => s + l.limit, 0),
        billsOnly: lines.every((l) => l.billsOnly || Math.abs(l.spent) < 0.005) && lines.some((l) => l.billsOnly),
      };
      return [{ group: subtotal, lines, whole: false }];
    }
    if (own) {
      const whole = line(`g${g.id}`, `${g.name} (whole group)`, cats.map((c) => c.id), own.monthly_limit);
      return [{ group: whole, lines: [] as Line[], whole: true }];
    }
    return [];
  });

  const all = sections.flatMap((s) => (s.whole ? [s.group] : s.lines));
  const over = all.filter((l) => statusOf(l).kind === "over").sort((a, b) => b.spent - b.limit - (a.spent - a.limit));
  const close = all.filter((l) => statusOf(l).kind === "close");
  const totalLimit = all.reduce((s, l) => s + l.limit, 0);
  const totalSpent = all.reduce((s, l) => s + l.spent, 0);

  const [y, m] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayOfMonth = Number(today.slice(8, 10));
  const todayShare = current ? dayOfMonth / daysInMonth : null;
  const lastImported = allDays.length > 0 ? allDays[allDays.length - 1].date : null;
  const statementsBehind = current && lastImported != null && lastImported < today;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Budget month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
          className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-prose outline-none focus:border-accent"
        >
          {monthsBack(thisMonth, 12).map((mm) => (
            <option key={mm} value={mm}>
              {mm === thisMonth ? `This month (${monthLabel(mm)})` : monthLabel(mm)}
            </option>
          ))}
        </select>
        <SpendModeToggle />
        <p className="text-xs text-faint">
          {current ? `Day ${dayOfMonth} of ${daysInMonth}` : "Whole month"} · {fmtUSD(totalSpent)} of{" "}
          {fmtUSD(totalLimit)} budgeted spent
        </p>
      </div>

      {/* The answer first: which budgets are over, and which are close. */}
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas/40 p-3">
        {over.length > 0 ? (
          <>
            <p className="text-sm" style={{ color: OVER }}>
              ▲ {over.length} of {all.length} budgets over in {monthLabel(month, true)}
            </p>
            <ul className="flex flex-col gap-0.5">
              {over.map((l) => (
                <li key={l.key} className="text-sm text-prose">
                  {l.name}: {fmtUSD(l.spent)} spent of {fmtUSD(l.limit)},{" "}
                  <span style={{ color: OVER }}>{fmtUSD(l.spent - l.limit)} over</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="text-sm" style={{ color: GOOD }}>
            ✓ No budget is over in {monthLabel(month, true)}
          </p>
        )}
        {close.length > 0 && (
          <p className="text-sm text-subtle">
            <span style={{ color: CLOSE }}>● Close to the limit:</span>{" "}
            {close.map((l) => `${l.name} (${l.limit - l.spent < 0.005 ? "at the limit" : `${fmtUSD(l.limit - l.spent)} left`})`).join(", ")}
          </p>
        )}
      </div>

      <Sections sections={sections} todayShare={todayShare} />

      <p className="text-[11px] leading-relaxed text-faint">
        ▲ over · ● within {Math.round((1 - CLOSE_AT) * 100)}% of the limit
        {current ? " · the thin line on each bar is how far through the month today is" : ""}. Card
        purchases net of refunds plus logged bills (on the 1st); card credits
        {mode === "real" ? " come off the category they paid back" : " aren\u2019t subtracted"}.
        {unset.length > 0 ? ` No budget set: ${unset.join(", ")}.` : ""}
        {statementsBehind ? ` Card statements are imported through ${shortDay(lastImported!)}, so later purchases aren't counted yet.` : ""}
      </p>
    </div>
  );
}
