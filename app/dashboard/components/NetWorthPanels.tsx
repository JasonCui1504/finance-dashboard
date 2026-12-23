"use client";

// The panels under the net worth chart: what the smoothed and dashed lines
// assume (with the projection's numbers editable), and the goal.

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
  statementPayDays: number;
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

// ─── Assumptions ────────────────────────────────────────────────────────────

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

export function Assumptions({
  projection: p,
  eff,
  overrides,
  setOverrides,
}: {
  projection: Projection | null;
  eff: Effective | null;
  overrides: Overrides;
  setOverrides: (o: Overrides) => void;
}) {
  const edited = Object.values(overrides).some((v) => v != null);
  const set = (k: keyof Overrides) => (v: number | undefined) => setOverrides({ ...overrides, [k]: v });
  const pace = eff && p && p.recentSpend > 0 ? eff.pay - p.recentSpend : null;
  return (
    <div className="mt-4 grid gap-4 border-t border-line pt-4">
      <div>
        <PanelTitle>Smoothed line assumes</PanelTitle>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <Tile label="Pay" value={p ? `${fmtUSD(p.pay / DAYS_PER_MONTH, 0)}/day` : "Daily"} sub="Earned every day, not on payday" />
          <Tile label="Bills" value={p ? `${fmtUSD(p.bills / DAYS_PER_MONTH, 0)}/day` : "Daily"} sub="Rent and internet spread over the month" />
          <Tile label="Card spending" value="When charged" sub={`Bills paid ${p?.statementPayDays ?? 25} days after the statement closes`} />
          <Tile label="Bank balances" value="Straight lines" sub="Between the days you update them" />
          <Tile label="Investments" value="As recorded" sub="Real market moves, not smoothed" />
        </div>
      </div>
      {p && eff && (
        <div>
          <PanelTitle
            action={
              edited ? (
                <button onClick={() => setOverrides({})} className="text-xs text-faint hover:text-subtle">
                  Reset to my numbers
                </button>
              ) : (
                <span className="text-[11px] text-faint">Edit any number to try a what-if (not saved)</span>
              )
            }
          >
            Dashed line assumes, per month
          </PanelTitle>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="Take-home" value={<Editable label="Take-home per month" value={eff.pay} onChange={set("pay")} />} sub={overrides.pay != null ? `Yours: ${fmtUSD(p.pay, 0)}` : "Your last three paychecks, bonuses aside"} />
            <Tile label="Bills" value={<Editable label="Bills per month" value={eff.bills} onChange={set("bills")} />} sub={overrides.bills != null ? `Yours: ${fmtUSD(p.bills, 0)}` : "Rent and internet"} />
            <Tile
              label="Budgets"
              value={<Editable label="Budgets per month" value={eff.budgets} onChange={set("budgets")} />}
              sub={overrides.budgets != null ? `Yours: ${fmtUSD(p.budgets, 0)}` : p.budgetNames.length ? p.budgetNames.join(", ") : "Your monthly budgets"}
            />
            <Tile
              label="Investment growth"
              value={<Editable label="Investment growth per year" value={eff.growth} onChange={set("growth")} prefix="" suffix="%/yr" />}
              sub={`On ${fmtUSD(p.invest, 0)} invested`}
            />
            <Tile label="On budget" value={`${signedUSD(eff.perMonth)}/mo`} sub="Take-home − bills − budgets" tone={toneOf(eff.perMonth)} />
            {pace != null && (
              <Tile label="At your average month" value={`${signedUSD(pace)}/mo`} sub={`Actual spending ${fmtUSD(p.recentSpend, 0)}/mo`} tone={toneOf(pace)} />
            )}
          </div>
        </div>
      )}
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
  const d = new Date();
  d.setMonth(d.getMonth() + m);
  return `${monthYear(d)} · ${m < 24 ? `${m} mo` : `${(m / 12).toFixed(1)} yrs`}`;
}

export function GoalPanel({
  goal,
  onSaved,
  netWorthNow,
  cash,
  eff,
  recentSpend,
}: {
  goal: Goal | null;
  onSaved: (g: Goal | null) => void;
  /** Where the projection starts: today's smoothed (or actual) net worth. */
  netWorthNow: number;
  cash: number | null;
  eff: Effective | null;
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
    const target = isNw ? goal.amount : goal.months * recentSpend;
    const now = isNw ? netWorthNow : cash;
    if (now != null && target > 0) {
      const pace = eff && recentSpend > 0 ? eff.pay - recentSpend : null;
      // Cash goals grow only by savings; net worth goals also by investment growth.
      const at = (rate: number) => (m: number) =>
        isNw && eff ? valueAfter(now, eff, m * DAYS_PER_MONTH, rate) : now + rate * m;
      tiles = (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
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
          {eff && <Tile label="On budget" value={arrival(monthsUntil(target, at(eff.perMonth)))} sub={`${signedUSD(eff.perMonth)}/mo`} tone={DELTA_UP} />}
          {pace != null && (
            <Tile label="At your average month" value={arrival(monthsUntil(target, at(pace)))} sub={`${signedUSD(pace)}/mo`} tone={pace > 0 ? undefined : DELTA_DOWN} />
          )}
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
