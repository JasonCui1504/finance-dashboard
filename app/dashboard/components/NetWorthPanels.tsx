"use client";

// The panels under the net worth chart: where the change came from, the two
// what-ifs behind the dashed line (with their numbers editable), and the goal.

import { useState } from "react";
import { DELTA_DOWN, DELTA_UP, fmtUSD } from "./format";

const DAYS_PER_MONTH = 30.44;

/** The dashed on-budget line drawn ahead of the smoothed series. */
export type Projection = {
  /** Expected change per month: pay − bills − budgets. */
  perMonth: number;
  pay: number;
  bills: number;
  budgets: number;
  budgetNames: string[];
  /** Average complete-month spending, for comparison. */
  recentSpend: number;
  /** Complete months of spending, oldest first, to model from. */
  months: { month: string; total: number }[];
  /** Visible investments today, grown at the chosen rate. */
  invest: number;
};

/** What-if edits to the projection. Never saved. */
export type Overrides = { pay?: number; bills?: number; budgets?: number; growth?: number };

export type Effective = Projection & { growth: number };

export function effective(p: Projection, o: Overrides): Effective {
  const pay = o.pay ?? p.pay;
  const bills = o.bills ?? p.bills;
  const budgets = o.budgets ?? p.budgets;
  return { ...p, pay, bills, budgets, growth: o.growth ?? 0, perMonth: pay - bills - budgets };
}

/** Net worth `days` ahead: savings at `rate` a month plus investment growth. */
export function valueAfter(start: number, e: Effective, days: number, rate = e.perMonth): number {
  return start + (rate * days) / DAYS_PER_MONTH + e.invest * (Math.pow(1 + e.growth / 100, days / 365.25) - 1);
}

export type Goal = { type: "networth"; amount: number } | { type: "emergency"; months: number };

const signedUSD = (v: number) => `${v >= 0 ? "+" : "−"}${fmtUSD(Math.abs(v), 0)}`;
const toneOf = (v: number) => (v >= 0 ? DELTA_UP : DELTA_DOWN);
const monthYear = (d: Date) => d.toLocaleDateString("en-US", { month: "short", year: "numeric" });

function Tile({ label, value, sub, tone }: { label: string; value: React.ReactNode; sub: string; tone?: string }) {
  return (
    <div className="rounded-md border border-line bg-canvas/40 px-3 py-2">
      <p className="text-[11px] text-faint">{label}</p>
      <div className="text-sm text-prose tabular-nums" style={tone ? { color: tone } : undefined}>
        {value}
      </div>
      <p className="text-[11px] leading-snug text-faint">{sub}</p>
    </div>
  );
}

function PanelTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <p className="text-xs font-medium text-subtle">{children}</p>
      {action}
    </div>
  );
}

// ─── Where the change came from ─────────────────────────────────────────────

export type Breakdown = { earned: number; spent: number; invested: number; saved: number; other: number };

export function ChangeBreakdown({ breakdown: b, since }: { breakdown: Breakdown; since: string }) {
  const row = (label: string, v: number, title: string) => (
    <div className="flex items-baseline gap-3" title={title}>
      <dt className="text-faint">{label}</dt>
      <dd className="ml-auto tabular-nums text-subtle">{signedUSD(v)}</dd>
    </div>
  );
  return (
    <div>
      <PanelTitle>Where the change came from, since {since}</PanelTitle>
      <dl className="grid gap-1.5 rounded-md border border-line bg-canvas/40 px-3 py-3 text-sm">
        {row("Pay earned", b.earned, "Take-home pay, counted as you earn it")}
        {row("Bills and card spending", -b.spent, "Bills spread over their month; card charges on the day you made them")}
        {row("Investments", b.invested, "Change in what your brokerage and retirement accounts are worth")}
        <div className="flex items-baseline gap-3 border-t border-line pt-1.5">
          <dt className="text-prose">What you saved</dt>
          <dd className="ml-auto font-medium tabular-nums" style={{ color: toneOf(b.saved) }}>{signedUSD(b.saved)}</dd>
        </div>
        {Math.abs(b.other) >= 1 &&
          row(
            "Reimbursements and other",
            b.other,
            "The rest of the smoothed line's change: reimbursements, transfers, interest and balance updates that aren't pay or spending"
          )}
      </dl>
    </div>
  );
}

// ─── What-ifs ───────────────────────────────────────────────────────────────

function Editable({
  value,
  onChange,
  prefix = "$",
  suffix,
  label,
}: {
  value: number;
  onChange: (v: number | undefined) => void;
  prefix?: string;
  suffix?: string;
  label: string;
}) {
  const [text, setText] = useState(String(Math.round(value * 100) / 100));
  const [focused, setFocused] = useState(false);
  const shown = focused ? text : String(Math.round(value * 100) / 100);
  return (
    <label className="flex items-baseline gap-0.5">
      {prefix && <span className="text-faint">{prefix}</span>}
      <input
        aria-label={label}
        inputMode="decimal"
        value={shown}
        onFocus={() => {
          setText(String(Math.round(value * 100) / 100));
          setFocused(true);
        }}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value.replace(/[$,\s]/g, ""));
          onChange(e.target.value.trim() === "" || !Number.isFinite(v) ? undefined : v);
        }}
        className="w-full min-w-0 border-b border-dashed border-line bg-transparent text-sm text-prose outline-none focus:border-accent"
      />
      {suffix && <span className="text-xs text-faint">{suffix}</span>}
    </label>
  );
}

const monthLabel = (m: string, year: boolean) =>
  new Date(m + "-01T00:00:00").toLocaleDateString("en-US", { month: "short", ...(year ? { year: "numeric" } : {}) });

/** The months to model from, and what an average one of them cost. */
export type SpendModel = { from: string; to: string; avg: number; label: string };

export function spendModel(p: Projection, pick: { from: string; to: string } | null): SpendModel | null {
  if (p.months.length === 0) return null;
  const a = pick?.from ?? p.months[0].month;
  const b = pick?.to ?? p.months[p.months.length - 1].month;
  const [from, to] = a <= b ? [a, b] : [b, a];
  const inRange = p.months.filter((m) => m.month >= from && m.month <= to);
  if (inRange.length === 0) return null;
  const years = from.slice(0, 4) !== to.slice(0, 4);
  return {
    from,
    to,
    avg: inRange.reduce((s, m) => s + m.total, 0) / inRange.length,
    label: from === to ? monthLabel(from, false) : `${monthLabel(from, years)}–${monthLabel(to, years)}`,
  };
}

export type Scenario = "budget" | "months";

function ScenarioCard({
  selected,
  onSelect,
  title,
  rate,
  sub,
  reach,
}: {
  selected: boolean;
  onSelect: () => void;
  title: React.ReactNode;
  rate: number;
  sub: string;
  reach: { label: string; when: string } | null;
}) {
  return (
    <div className={`rounded-md border px-3 py-3 transition-colors ${selected ? "border-accent" : "border-line"} bg-canvas/40`}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-subtle">
        {title}
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          className={`ml-auto text-xs ${selected ? "text-accent" : "text-faint hover:text-subtle"}`}
        >
          {selected ? "On the chart" : "Show on chart"}
        </button>
      </div>
      <p className="mt-1 text-lg tabular-nums" style={{ color: toneOf(rate) }}>
        {signedUSD(rate)} <span className="text-xs text-faint">a month</span>
      </p>
      <p className="text-xs text-faint">{sub}</p>
      {reach && (
        <p className="mt-1 text-xs text-faint">
          {reach.label}: <span className="text-prose">{reach.when}</span>
        </p>
      )}
    </div>
  );
}

export function WhatIfs({
  projection: p,
  eff,
  overrides,
  setOverrides,
  model,
  setMonths,
  scenario,
  setScenario,
  goal,
  netWorthNow,
  cash,
}: {
  projection: Projection;
  eff: Effective;
  overrides: Overrides;
  setOverrides: (o: Overrides) => void;
  model: SpendModel | null;
  setMonths: (pick: { from: string; to: string }) => void;
  scenario: Scenario;
  setScenario: (s: Scenario) => void;
  goal: Goal | null;
  netWorthNow: number;
  cash: number | null;
}) {
  const edited = Object.values(overrides).some((v) => v != null);
  const set = (k: keyof Overrides) => (v: number | undefined) => setOverrides({ ...overrides, [k]: v });
  const target = goalTarget(goal, p.recentSpend);
  const reach = (rate: number) => {
    const now = goal?.type === "emergency" ? cash : netWorthNow;
    if (!goal || target == null || target <= 0 || now == null) return null;
    // Cash goals grow only by savings; net worth goals also by investment growth.
    const at = (m: number) =>
      goal.type === "networth" ? valueAfter(now, eff, m * DAYS_PER_MONTH, rate) : now + rate * m;
    return { label: `Reaches your ${fmtUSD(target, 0)} goal`, when: arrival(monthsUntil(target, at)) };
  };
  const selectCls =
    "rounded border border-line bg-canvas px-1.5 py-0.5 text-sm text-prose outline-none focus:border-accent";
  const options = p.months.map((m) => (
    <option key={m.month} value={m.month}>
      {monthLabel(m.month, true)}
    </option>
  ));
  return (
    <div>
      <PanelTitle>What if</PanelTitle>
      <div className="grid gap-2">
        <ScenarioCard
          selected={scenario === "budget"}
          onSelect={() => setScenario("budget")}
          title="You stick to your budget"
          rate={eff.perMonth}
          sub={`${fmtUSD(eff.pay, 0)} pay − ${fmtUSD(eff.bills, 0)} bills − ${fmtUSD(eff.budgets, 0)} budgets`}
          reach={reach(eff.perMonth)}
        />
        {model && (
          <ScenarioCard
            selected={scenario === "months"}
            onSelect={() => setScenario("months")}
            title={
              <span className="flex flex-wrap items-center gap-1.5">
                You spend like
                <select
                  aria-label="First month to model"
                  value={model.from}
                  onChange={(e) => {
                    setMonths({ from: e.target.value, to: model.to });
                    setScenario("months");
                  }}
                  className={selectCls}
                >
                  {options}
                </select>
                to
                <select
                  aria-label="Last month to model"
                  value={model.to}
                  onChange={(e) => {
                    setMonths({ from: model.from, to: e.target.value });
                    setScenario("months");
                  }}
                  className={selectCls}
                >
                  {options}
                </select>
              </span>
            }
            rate={eff.pay - model.avg}
            sub={`${fmtUSD(eff.pay, 0)} pay − ${fmtUSD(model.avg, 0)} average spending, bills included`}
            reach={reach(eff.pay - model.avg)}
          />
        )}
      </div>
      <details className="mt-2 text-xs text-faint">
        <summary className="cursor-pointer hover:text-subtle">Change the numbers{edited ? " (edited)" : ""}</summary>
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Tile label="Take-home per month" value={<Editable label="Take-home per month" value={eff.pay} onChange={set("pay")} />} sub={overrides.pay != null ? `Yours: ${fmtUSD(p.pay, 0)}` : "Regular pay, bonuses aside"} />
          <Tile label="Bills per month" value={<Editable label="Bills per month" value={eff.bills} onChange={set("bills")} />} sub={overrides.bills != null ? `Yours: ${fmtUSD(p.bills, 0)}` : "Rent and internet"} />
          <Tile label="Budgets per month" value={<Editable label="Budgets per month" value={eff.budgets} onChange={set("budgets")} />} sub={overrides.budgets != null ? `Yours: ${fmtUSD(p.budgets, 0)}` : "All your budgets added up"} />
          <Tile label="Investment growth" value={<Editable label="Investment growth per year" value={eff.growth} onChange={set("growth")} prefix="" suffix="%/yr" />} sub={`On ${fmtUSD(p.invest, 0)} invested`} />
        </div>
        <p className="mt-2 flex gap-3">
          <span>For trying things out. Nothing here is saved.</span>
          {edited && (
            <button type="button" onClick={() => setOverrides({})} className="text-accent">
              Reset to my numbers
            </button>
          )}
        </p>
      </details>
    </div>
  );
}

// ─── Goal ───────────────────────────────────────────────────────────────────

/** Months until `value(m)` reaches the target: 0 if already there, null if not within 50 years. */
function monthsUntil(target: number, value: (m: number) => number): number | null {
  for (let m = 0; m <= 600; m++) if (value(m) >= target) return m;
  return null;
}

function arrival(m: number | null): string {
  if (m == null) return "Not at this rate";
  if (m === 0) return "Reached";
  // From the 1st: six months after Dec 31 would otherwise overflow into July.
  const today = new Date();
  const d = new Date(today.getFullYear(), today.getMonth() + m, 1);
  return `${monthYear(d)} · ${m < 24 ? `${m} mo` : `${(m / 12).toFixed(1)} yrs`}`;
}

/** The goal in dollars; an emergency fund is months of average spending. */
function goalTarget(goal: Goal | null, recentSpend: number): number | null {
  return goal == null ? null : goal.type === "networth" ? goal.amount : goal.months * recentSpend;
}

export function GoalPanel({
  goal,
  onSaved,
  netWorthNow,
  cash,
  recentSpend,
}: {
  goal: Goal | null;
  onSaved: (g: Goal | null) => void;
  /** Where the projection starts: today's smoothed (or actual) net worth. */
  netWorthNow: number;
  cash: number | null;
  recentSpend: number;
}) {
  const [editing, setEditing] = useState(goal == null);
  const [type, setType] = useState<Goal["type"]>(goal?.type ?? "networth");
  const [amount, setAmount] = useState(goal?.type === "networth" ? String(goal.amount) : "");
  const [months, setMonths] = useState(goal?.type === "emergency" ? String(goal.months) : "6");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(next: Goal | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/finance/goal", {
        method: next ? "PUT" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: next ? JSON.stringify(next) : undefined,
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Couldn't save the goal.");
      onSaved(next);
      setEditing(next == null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = Number((type === "networth" ? amount : months).replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return setError(type === "networth" ? "Enter an amount." : "Enter a number of months.");
    save(type === "networth" ? { type, amount: n } : { type, months: n });
  }

  const inputCls =
    "rounded-md border border-line bg-canvas px-2 py-1 text-sm text-prose outline-none transition-colors focus:border-accent";

  let tiles: React.ReactNode = null;
  if (goal && !editing) {
    const isNw = goal.type === "networth";
    const target = goalTarget(goal, recentSpend) ?? 0;
    const now = isNw ? netWorthNow : cash;
    if (now != null && target > 0) {
      tiles = (
        <div className="grid grid-cols-2 gap-2">
          <Tile
            label="Goal"
            value={fmtUSD(target, 0)}
            sub={isNw ? "Net worth" : `${goal.months} months of spending in the bank (${fmtUSD(recentSpend, 0)}/mo)`}
          />
          <Tile
            label="Now"
            value={fmtUSD(now, 0)}
            sub={`${Math.max(0, Math.min(100, (now / target) * 100)).toFixed(0)}% there${isNw ? " · smoothed" : " · bank cash"}`}
          />
        </div>
      );
    }
  }

  return (
    <div className="mt-4 border-t border-line pt-4">
      <PanelTitle
        action={
          goal && !editing ? (
            <div className="flex gap-3">
              <button onClick={() => setEditing(true)} className="text-xs text-faint hover:text-subtle">
                Change
              </button>
              <button onClick={() => save(null)} disabled={busy} className="text-xs text-faint hover:text-subtle">
                Remove
              </button>
            </div>
          ) : null
        }
      >
        Goal
      </PanelTitle>
      {editing ? (
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2 text-sm text-subtle">
          <select value={type} onChange={(e) => setType(e.target.value as Goal["type"])} className={inputCls} aria-label="Goal type">
            <option value="networth">Reach a net worth of</option>
            <option value="emergency">Keep in the bank, months of spending:</option>
          </select>
          {type === "networth" ? (
            <input inputMode="decimal" placeholder="$60,000" value={amount} onChange={(e) => setAmount(e.target.value)} className={`${inputCls} w-32`} aria-label="Net worth goal" />
          ) : (
            <input inputMode="decimal" value={months} onChange={(e) => setMonths(e.target.value)} className={`${inputCls} w-20`} aria-label="Months of spending" />
          )}
          <button type="submit" disabled={busy} className="rounded-md bg-accent px-3 py-1 text-sm font-medium text-canvas disabled:opacity-50">
            Save goal
          </button>
          {goal && (
            <button type="button" onClick={() => setEditing(false)} className="text-xs text-faint hover:text-subtle">
              Cancel
            </button>
          )}
          {error && <span className="text-xs" style={{ color: DELTA_DOWN }}>{error}</span>}
        </form>
      ) : (
        tiles ?? <p className="text-xs text-faint">Not enough data to place this goal yet.</p>
      )}
    </div>
  );
}
