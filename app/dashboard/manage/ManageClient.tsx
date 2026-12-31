"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DELTA_DOWN, DELTA_UP, fmtPct, fmtUSD } from "../components/format";
import CategorySelect, { useTaxonomy, type Taxonomy } from "./CategorySelect";
import type { BudgetMode } from "../../../lib/finance/budgetMode";
import { normalizeDescription } from "../../../lib/finance/categories";
import { summarizeTax } from "../../../lib/finance/tax";
import { CASH_TICKER } from "../../../lib/finance/prices";
import PageNav from "../components/PageNav";
import HandLoggedBenefits from "./HandLoggedBenefits";
import StatementImport from "./StatementImport";
import TravelMatches from "./TravelMatches";
import HoldingsImport from "./HoldingsImport";

type Account = {
  id: number;
  name: string;
  type: string;
  institution: string;
  last_balance: number | null;
  apy: number | null;
};
type Holding = {
  id: number;
  account_id: number | null;
  ticker: string;
  shares: number;
  cost_basis: number | null;
  purchase_date: string | null;
  manual_price: number | null;
  broker: string | null;
};
type Cd = {
  id: number;
  bank_name: string;
  principal: number;
  apy: number;
  open_date: string;
  maturity_date: string;
  term_months: number | null;
};
type Income = {
  id: number;
  source_name: string;
  amount: number;
  frequency: string;
  date_received: string | null;
  tax_withheld: number | null;
};
type CreditCard = {
  id: number;
  name: string;
  issuer: string;
  statement_day: number | null;
  /** Day of the month the payment is due. */
  due_day: number | null;
  /** MM-DD: when anniversary-year credits reset. */
  anniversary: string | null;
};
type Bill = {
  id: number;
  name: string;
  amount: number;
  start_month: string;
  category_id: number | null;
  due_day: number | null;
};
type BillPayment = { id: number; bill_id: number; month: string; amount: number };
type CardPayment = {
  id: number;
  card_id: number;
  month: string;
  amount: number;
  note: string | null;
};
type Transaction = {
  id: number;
  card_id: number;
  date: string;
  description: string;
  amount: number;
  category: string;
  category_id: number | null;
  category_source: string;
  is_card_credit: boolean;
  benefit_id: number | null;
  hidden: boolean;
  /** Lumpy spending (trips, annual fees, one-offs); everyday otherwise. */
  lumpy: boolean;
  /** Also logged in the shared travel budget. */
  in_travel_budget: boolean;
};
type Budget = {
  id: number;
  group_id: number | null;
  category_id: number | null;
  monthly_limit: number;
  mode: BudgetMode;
  /** A group budget that is the sum of its categories' budgets. */
  from_categories?: boolean;
};
type MerchantRule = {
  id: number;
  match_key: string;
  category: string;
  category_id: number | null;
};
type CardBenefit = {
  id: number;
  card_id: number;
  name: string;
  amount: number;
  period: "annual" | "monthly";
  resets: "calendar" | "anniversary" | "half";
  /** The spending category it pays back; null until picked. */
  category_id: number | null;
  /** Never posts to a statement (Uber Cash); its uses are logged by hand. */
  off_statement: boolean;
};
type BenefitUse = { id: number; benefit_id: number; date: string; amount: number };

const TABS = [
  "Accounts",
  "Holdings",
  "Retirement",
  "CDs",
  "Income",
  "Spending",
  "Categories",
  "Settings",
] as const;

const NET_WORTH_CATEGORIES: { key: string; label: string }[] = [
  { key: "brokerage", label: "Brokerage" },
  { key: "bank", label: "Bank" },
  { key: "cds", label: "CDs" },
  { key: "retirement", label: "Retirement" },
];
const ACCOUNT_TYPES = ["bank", "brokerage", "retirement"] as const;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

const inputCls =
  "rounded-md border border-line bg-canvas px-2.5 py-1.5 text-sm text-prose outline-none transition-colors focus:border-accent";
const btnCls =
  "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50";
const ghostBtnCls =
  "rounded-md border border-line px-3 py-1.5 text-sm text-subtle transition-colors hover:border-accent hover:text-prose";
const linkBtnCls = "text-xs text-faint transition-colors hover:text-subtle";
const benefitSelectCls =
  "w-full rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent";
const delBtnCls = "text-xs text-faint transition-colors hover:text-red-400";

/** 1 → "1st", 22 → "22nd", 13 → "13th". */
function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}

/**
 * One part of a Manage tab in its own green box, with a title bar, so it's
 * clear where each part starts and ends.
 */
function SectionBox({
  title,
  extra,
  children,
  open = true,
  onToggle,
}: {
  title: string;
  /** Shown after the title: a count, a short note. Stays visible when minimized. */
  extra?: React.ReactNode;
  children: React.ReactNode;
  /** With onToggle, the title minimizes the box to its title bar. */
  open?: boolean;
  onToggle?: () => void;
}) {
  return (
    <section className="overflow-hidden rounded-xl border border-accent-dim bg-surface">
      <header
        className={`flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-l-4 border-accent-dim border-l-accent bg-accent-dim/40 px-4 py-2.5 ${
          open ? "border-b" : ""
        }`}
      >
        {onToggle ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            title={open ? "Minimize" : "Expand"}
            className="flex items-baseline gap-1.5 text-left"
          >
            <span className="w-3 text-xs text-faint" aria-hidden>
              {open ? "▾" : "▸"}
            </span>
            <h3 className="text-sm font-semibold text-prose">{title}</h3>
          </button>
        ) : (
          <h3 className="text-sm font-semibold text-prose">{title}</h3>
        )}
        {extra}
      </header>
      {open && <div className="flex flex-col gap-3 p-4">{children}</div>}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-faint">
      {label}
      {children}
    </label>
  );
}

export default function ManageClient({ seedEnabled, lastRefresh }: { seedEnabled: boolean; lastRefresh: string }) {
  const router = useRouter();
  const [tab, setTab] = useState<(typeof TABS)[number]>("Accounts");
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const note = useCallback((kind: "ok" | "err", text: string) => {
    setBanner({ kind, text });
  }, []);

  // Mutations recompute the daily snapshot server-side; refresh the router so
  // the dashboard page shows new totals immediately on navigation.
  const touch = useCallback(() => router.refresh(), [router]);

  async function runRefresh() {
    setBusy(true);
    setBanner(null);
    try {
      const r = await api<{ totalNetWorth: number; warnings: string[] }>(
        "/api/finance/refresh",
        { method: "POST" }
      );
      note(
        "ok",
        `Snapshot written — net worth ${fmtUSD(r.totalNetWorth)}.` +
          (r.warnings.length ? ` Warnings: ${r.warnings.join(" | ")}` : "")
      );
      touch();
    } catch (e) {
      note("err", e instanceof Error ? e.message : "Refresh failed");
    } finally {
      setBusy(false);
    }
  }

  async function runResetHistory() {
    if (
      !confirm(
        "Reset net-worth history?\n\nThis clears the entire net-worth chart (daily snapshots) and starts fresh with a single point for today. Your accounts, holdings, CDs, cards, and income are NOT affected."
      )
    )
      return;
    setBusy(true);
    setBanner(null);
    try {
      const r = await api<{ totalNetWorth: number }>(
        "/api/finance/reset-history",
        { method: "POST" }
      );
      note(
        "ok",
        `History reset — chart now starts today at ${fmtUSD(r.totalNetWorth)}.`
      );
      touch();
    } catch (e) {
      note("err", e instanceof Error ? e.message : "Reset failed");
    } finally {
      setBusy(false);
    }
  }

  async function runSeed() {
    if (!confirm("Replace ALL finance data with demo data?")) return;
    setBusy(true);
    try {
      await api("/api/finance/seed", { method: "POST" });
      note("ok", "Demo data seeded.");
      touch();
    } catch (e) {
      note("err", e instanceof Error ? e.message : "Seed failed");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await fetch("/api/finance/auth", { method: "DELETE" });
    router.replace("/dashboard/login");
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="fin-rise flex flex-wrap items-center gap-3">
        <h1 className="sr-only">Manage</h1>
        <PageNav current="manage" />
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <span className="text-xs text-faint">{lastRefresh}</span>
          <button onClick={runRefresh} disabled={busy} className={btnCls}>
            {busy ? "Working…" : "Run refresh now"}
          </button>
          <button onClick={runResetHistory} disabled={busy} className={ghostBtnCls}>
            Reset history
          </button>
          {seedEnabled && (
            <button onClick={runSeed} disabled={busy} className={ghostBtnCls}>
              Seed demo data
            </button>
          )}
          <button onClick={logout} className={ghostBtnCls}>
            Sign out
          </button>
        </div>
      </header>

      {banner && (
        <p
          className={`fin-rise rounded-md border px-3 py-2 text-sm ${
            banner.kind === "ok"
              ? "border-accent-dim text-subtle"
              : "border-red-900 text-red-400"
          }`}
        >
          {banner.text}
        </p>
      )}

      <nav className="flex gap-1 border-b border-line">
        {TABS.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-2 text-sm transition-colors ${
              tab === t
                ? "border-b-2 border-accent text-prose"
                : "text-faint hover:text-subtle"
            }`}
          >
            {t}
          </button>
        ))}
      </nav>

      {tab === "Accounts" && <AccountsTab note={note} touch={touch} />}
      {tab === "Holdings" && <HoldingsTab note={note} touch={touch} />}
      {tab === "Retirement" && <RetirementTab note={note} touch={touch} />}
      {tab === "CDs" && <CdsTab note={note} touch={touch} />}
      {tab === "Income" && <IncomeTab note={note} touch={touch} />}
      {tab === "Spending" && <SpendingTab note={note} touch={touch} />}
      {tab === "Categories" && <CategoriesTab note={note} touch={touch} />}
      {tab === "Settings" && <SettingsTab note={note} touch={touch} />}

      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-4 text-xs text-faint">
        <span>Export CSV:</span>
        {[
          { type: "snapshots", label: "Net worth history" },
          { type: "accounts", label: "Accounts" },
          { type: "holdings", label: "Holdings" },
          { type: "cds", label: "CDs" },
          { type: "income", label: "Income" },
          { type: "transactions", label: "Transactions" },
        ].map((x) => (
          <a
            key={x.type}
            href={`/api/finance/export?type=${x.type}`}
            className="text-subtle underline decoration-line underline-offset-2 transition-colors hover:text-prose hover:decoration-accent"
          >
            {x.label}
          </a>
        ))}
      </div>
    </div>
  );
}

type Note = (kind: "ok" | "err", text: string) => void;
type TabProps = { note: Note; touch: () => void };

function useList<T>(path: string) {
  const [items, setItems] = useState<T[]>([]);
  const [loaded, setLoaded] = useState(false);
  const reload = useCallback((): Promise<void> => {
    return api<T[]>(path)
      .then((d) => {
        setItems(d);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [path]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { items, loaded, reload };
}

/**
 * A day-of-month box saved when you leave it: blank clears it, anything but
 * 1-31 is refused and put back.
 */
function DayInput({
  value,
  ariaLabel,
  onSave,
  onInvalid,
}: {
  value: number | null;
  ariaLabel: string;
  onSave: (day: number | null) => void;
  onInvalid: () => void;
}) {
  return (
    <input
      key={value ?? "none"}
      type="number"
      min="1"
      max="31"
      step="1"
      placeholder="—"
      aria-label={ariaLabel}
      defaultValue={value ?? ""}
      onBlur={(e) => {
        const raw = e.target.value.trim();
        const next = raw === "" ? null : Number(raw);
        if (next !== null && !(Number.isInteger(next) && next >= 1 && next <= 31)) {
          onInvalid();
          e.target.value = value == null ? "" : String(value);
          return;
        }
        if (next !== value) onSave(next);
      }}
      className="w-14 rounded border border-line bg-canvas px-1.5 py-1 text-xs tabular-nums text-prose outline-none focus:border-accent"
    />
  );
}

/** "Mar 14" for an MM-DD anniversary. */
function anniversaryLabel(mmdd: string): string {
  return new Date(`2000-${mmdd}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function Row({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-baseline gap-2 border-t border-line py-2.5 text-sm transition-colors hover:bg-lift/30">
      {children}
    </li>
  );
}

/** Uses logged by hand before a benefit was switched to its card's statements. */
function BenefitUses({
  benefit: b,
  uses,
  onChange,
  note,
}: {
  benefit: CardBenefit;
  uses: BenefitUse[];
  onChange: () => void;
  note: (kind: "ok" | "err", text: string) => void;
}) {
  async function remove(u: BenefitUse) {
    if (!window.confirm(`Delete the ${fmtUSD(u.amount)} use of ${b.name} on ${u.date}?`)) return;
    try {
      await api(`/api/finance/benefit-uses/${u.id}`, { method: "DELETE" });
      onChange();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  return (
    <ul className="pl-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-faint">
      {uses.map((u) => (
        <li key={u.id} className="tabular-nums">
          {u.date} · {fmtUSD(u.amount)}{" "}
          <button
            type="button"
            onClick={() => remove(u)}
            aria-label={`Delete ${b.name} use on ${u.date}`}
            className={delBtnCls}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------- Accounts ----------

const emptyAccountForm = {
  name: "",
  type: "bank" as string,
  institution: "",
  last_balance: "",
  apy: "",
};

function AccountsTab({ note, touch }: TabProps) {
  const { items, loaded, reload } = useList<Account>("/api/finance/accounts");
  const [form, setForm] = useState(emptyAccountForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [edit, setEdit] = useState(emptyAccountForm);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/finance/accounts", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          last_balance: form.last_balance === "" ? null : Number(form.last_balance),
          apy: form.apy === "" ? null : Number(form.apy),
        }),
      });
      setForm(emptyAccountForm);
      reload();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  function startEdit(a: Account) {
    setEditingId(a.id);
    setEdit({
      name: a.name,
      type: a.type,
      institution: a.institution,
      last_balance: a.last_balance == null ? "" : String(a.last_balance),
      apy: a.apy == null ? "" : String(a.apy),
    });
  }

  async function saveEdit(id: number) {
    try {
      await api(`/api/finance/accounts/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: edit.name,
          type: edit.type,
          institution: edit.institution,
          last_balance: edit.last_balance === "" ? null : Number(edit.last_balance),
          apy: edit.apy === "" ? null : Number(edit.apy),
        }),
      });
      setEditingId(null);
      reload();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function remove(a: Account) {
    if (!confirm(`Delete "${a.name}"${a.type === "brokerage" ? " (and its holdings)" : ""}?`)) return;
    await api(`/api/finance/accounts/${a.id}`, { method: "DELETE" });
    reload();
    touch();
  }

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <Field label="Name">
          <input
            required
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="Type">
          <select
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value })}
            className={inputCls}
          >
            {ACCOUNT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Institution">
          <input
            value={form.institution}
            onChange={(e) => setForm({ ...form, institution: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="Balance">
          <input
            type="number"
            step="0.01"
            value={form.last_balance}
            onChange={(e) => setForm({ ...form, last_balance: e.target.value })}
            className={`${inputCls} w-28`}
          />
        </Field>
        <Field label="APY % (savings, optional)">
          <input
            type="number"
            step="0.01"
            min="0"
            value={form.apy}
            onChange={(e) => setForm({ ...form, apy: e.target.value })}
            className={`${inputCls} w-24`}
          />
        </Field>
        <button className={btnCls}>Add account</button>
      </form>

      <ul>
        {items.map((a) =>
          editingId === a.id ? (
            <li key={a.id} className="border-t border-line bg-lift/30 p-3">
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Name">
                  <input
                    value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Type">
                  <select
                    value={edit.type}
                    onChange={(e) => setEdit({ ...edit, type: e.target.value })}
                    className={inputCls}
                  >
                    {ACCOUNT_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Institution">
                  <input
                    value={edit.institution}
                    onChange={(e) => setEdit({ ...edit, institution: e.target.value })}
                    className={inputCls}
                  />
                </Field>
                <Field label="Balance">
                  <input
                    type="number"
                    step="0.01"
                    value={edit.last_balance}
                    onChange={(e) => setEdit({ ...edit, last_balance: e.target.value })}
                    className={`${inputCls} w-28`}
                  />
                </Field>
                <Field label="APY %">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={edit.apy}
                    onChange={(e) => setEdit({ ...edit, apy: e.target.value })}
                    className={`${inputCls} w-24`}
                  />
                </Field>
                <button onClick={() => saveEdit(a.id)} className={btnCls} type="button">
                  Save
                </button>
                <button onClick={() => setEditingId(null)} className={ghostBtnCls} type="button">
                  Cancel
                </button>
              </div>
            </li>
          ) : (
            <Row key={a.id}>
              <span className="text-prose">{a.name}</span>
              <span className="text-xs text-faint">
                {a.type} · {a.institution || "—"}
                {a.apy != null ? ` · ${a.apy}% APY` : ""}
              </span>
              <span className="ml-auto tabular-nums text-subtle">
                {a.last_balance != null ? fmtUSD(a.last_balance) : "—"}
              </span>
              <button onClick={() => startEdit(a)} className={linkBtnCls}>
                edit
              </button>
              <button onClick={() => remove(a)} className={delBtnCls}>
                delete
              </button>
            </Row>
          )
        )}
        {loaded && items.length === 0 && (
          <p className="py-4 text-sm text-faint">No accounts yet.</p>
        )}
      </ul>
      <p className="text-xs text-faint">
        Set an APY on savings accounts to include interest growth in projections.
        Adding, editing, or deleting an account updates dashboard totals
        immediately.
      </p>
    </div>
  );
}

// ---------- Holdings ----------

/** A holding as the API returns it: with the price it is currently valued at. */
type PricedHolding = Holding & {
  price: number | null;
  price_source: "quote" | "manual" | null;
  price_fetched_at: string | null;
};

const isCash = (h: { ticker: string }) => h.ticker === CASH_TICKER;
const holdingValue = (h: PricedHolding) => (h.price == null ? null : h.shares * h.price);
const avgCost = (h: Holding) =>
  h.cost_basis == null || h.shares <= 0 ? null : h.cost_basis / h.shares;
function holdingGain(h: PricedHolding): number | null {
  const v = holdingValue(h);
  return v == null || h.cost_basis == null || isCash(h) ? null : v - h.cost_basis;
}
const fmtShares = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });
/** Per-share prices: cents, or more places for sub-dollar stocks. */
const fmtPrice = (n: number) => fmtUSD(n, n !== 0 && Math.abs(n) < 1 ? 4 : 2);
/** Average cost shown in an input: exact enough to round-trip, no float noise. */
const avgInput = (h: Holding) => {
  const a = avgCost(h);
  return a == null ? "" : String(Math.round(a * 10000) / 10000);
};
/** SQLite's datetime('now') is UTC "YYYY-MM-DD HH:MM:SS". */
function fmtFetched(s: string): string {
  const d = new Date(s.replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime())
    ? s
    : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function Gain({ gain, cost }: { gain: number | null; cost: number | null }) {
  if (gain == null) return <span className="text-faint">—</span>;
  const pct = cost ? (gain / cost) * 100 : null;
  return (
    <span style={{ color: gain >= 0 ? DELTA_UP : DELTA_DOWN }}>
      {gain >= 0 ? "+" : "−"}
      {fmtUSD(Math.abs(gain))}
      {pct != null && <span className="ml-1 text-xs opacity-80">{fmtPct(pct)}</span>}
    </span>
  );
}

const thCls = "px-3 py-2 text-xs font-normal text-faint";
const tdCls = "px-3 py-2.5 text-right tabular-nums";

/**
 * Inline editor for one holding, as a full-width table row. Cost is entered
 * per share (the average cost a brokerage app shows) and stored as the
 * position's total. A partial sale is an edit (fewer shares, same average
 * cost); selling everything is "remove".
 */
function HoldingEditRow({
  holding,
  accounts,
  onDone,
  onCancel,
  onError,
}: {
  holding: Holding;
  accounts: Account[];
  onDone: () => void;
  onCancel: () => void;
  onError: (msg: string) => void;
}) {
  const initialAvg = avgInput(holding);
  const [edit, setEdit] = useState({
    ticker: holding.ticker,
    shares: String(holding.shares),
    avg: initialAvg,
    manual_price: holding.manual_price == null ? "" : String(holding.manual_price),
    account_id: holding.account_id == null ? "" : String(holding.account_id),
  });
  const cash = edit.ticker === CASH_TICKER;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const shares = Number(edit.shares);
    // An untouched average keeps the exact stored cost, scaled to the new
    // share count (a partial sale keeps its average cost).
    const cost_basis = cash
      ? null
      : edit.avg === ""
        ? null
        : edit.avg === initialAvg && holding.cost_basis != null
          ? (holding.cost_basis / holding.shares) * shares
          : Number(edit.avg) * shares;
    try {
      await api(`/api/finance/holdings/${holding.id}`, {
        method: "PUT",
        body: JSON.stringify({
          ticker: edit.ticker,
          shares,
          cost_basis,
          manual_price: cash || edit.manual_price === "" ? null : Number(edit.manual_price),
          account_id: edit.account_id === "" ? null : Number(edit.account_id),
        }),
      });
      onDone();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed");
    }
  }

  return (
    <tr className="border-t border-line bg-lift/30">
      <td colSpan={7} className="p-3">
        <form onSubmit={save} className="flex flex-wrap items-end gap-2">
          <Field label="Ticker">
            <input
              required
              value={edit.ticker}
              onChange={(e) => setEdit({ ...edit, ticker: e.target.value.toUpperCase() })}
              className={`${inputCls} w-24`}
            />
          </Field>
          <Field label={cash ? "Amount ($)" : "Shares"}>
            <input
              required
              type="number"
              step="any"
              min="0"
              value={edit.shares}
              onChange={(e) => setEdit({ ...edit, shares: e.target.value })}
              className={`${inputCls} w-28`}
            />
          </Field>
          {!cash && (
            <>
              <Field label="Avg cost / share">
                <input
                  type="number"
                  step="any"
                  min="0"
                  placeholder="optional"
                  value={edit.avg}
                  onChange={(e) => setEdit({ ...edit, avg: e.target.value })}
                  className={`${inputCls} w-32`}
                />
              </Field>
              <Field label="Manual price (if no live quote)">
                <input
                  type="number"
                  step="any"
                  min="0"
                  placeholder="optional"
                  value={edit.manual_price}
                  onChange={(e) => setEdit({ ...edit, manual_price: e.target.value })}
                  className={`${inputCls} w-36`}
                />
              </Field>
            </>
          )}
          <Field label="Account">
            <select
              value={edit.account_id}
              onChange={(e) => setEdit({ ...edit, account_id: e.target.value })}
              className={inputCls}
            >
              <option value="">Not in an account</option>
              {accounts
                .filter((a) => a.type === "brokerage" || a.type === "retirement")
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </Field>
          <button className={btnCls}>Save</button>
          <button onClick={onCancel} className={ghostBtnCls} type="button">
            Cancel
          </button>
        </form>
      </td>
    </tr>
  );
}

const emptyAddForm = { ticker: "", shares: "", avg: "", manual_price: "" };

/** Add a holding straight into one account. Stays open to add several. */
function AddHoldingForm({
  accountId,
  onAdded,
  onClose,
  onError,
}: {
  accountId: number | null;
  onAdded: () => void;
  onClose: () => void;
  onError: (msg: string) => void;
}) {
  const [form, setForm] = useState(emptyAddForm);
  const cash = form.ticker === CASH_TICKER;

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const shares = Number(form.shares);
    try {
      await api("/api/finance/holdings", {
        method: "POST",
        body: JSON.stringify({
          account_id: accountId,
          ticker: form.ticker,
          shares,
          cost_basis: cash || form.avg === "" ? null : Number(form.avg) * shares,
          manual_price: cash || form.manual_price === "" ? null : Number(form.manual_price),
        }),
      });
      setForm(emptyAddForm);
      onAdded();
      (e.target as HTMLFormElement).querySelector("input")?.focus();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed");
    }
  }

  return (
    <form onSubmit={add} className="flex flex-wrap items-end gap-2 border-t border-line bg-lift/30 p-3">
      <Field label="Ticker">
        <input
          required
          autoFocus
          placeholder="e.g. AAPL"
          value={form.ticker}
          onChange={(e) => setForm({ ...form, ticker: e.target.value.toUpperCase() })}
          className={`${inputCls} w-24`}
        />
      </Field>
      <Field label={cash ? "Amount ($)" : "Shares"}>
        <input
          required
          type="number"
          step="any"
          min="0"
          value={form.shares}
          onChange={(e) => setForm({ ...form, shares: e.target.value })}
          className={`${inputCls} w-28`}
        />
      </Field>
      {!cash && (
        <>
          <Field label="Avg cost / share">
            <input
              type="number"
              step="any"
              min="0"
              placeholder="optional"
              value={form.avg}
              onChange={(e) => setForm({ ...form, avg: e.target.value })}
              className={`${inputCls} w-32`}
            />
          </Field>
          <Field label="Manual price (if no live quote)">
            <input
              type="number"
              step="any"
              min="0"
              placeholder="optional"
              value={form.manual_price}
              onChange={(e) => setForm({ ...form, manual_price: e.target.value })}
              className={`${inputCls} w-36`}
            />
          </Field>
        </>
      )}
      <button className={btnCls}>Add</button>
      <button type="button" onClick={onClose} className={ghostBtnCls}>
        Done
      </button>
      <p className="basis-full text-xs text-faint">
        For uninvested cash, use ticker {CASH_TICKER} and enter the dollar amount.
        New tickers get a live price on the next refresh.
      </p>
    </form>
  );
}

/**
 * One account's holdings as a table — shares, average cost, current price,
 * value and gain — with its own add / edit / remove. Used by the Holdings and
 * Retirement tabs; `accountId` null is the bucket of holdings in no account.
 */
function AccountHoldings({
  title,
  subtitle,
  accountId,
  holdings,
  accounts,
  note,
  onChanged,
}: {
  title: string;
  subtitle?: React.ReactNode;
  accountId: number | null;
  holdings: PricedHolding[];
  accounts: Account[];
  note: Note;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const rows = [...holdings].sort((a, b) => a.ticker.localeCompare(b.ticker));

  const total = rows.reduce((s, h) => s + (holdingValue(h) ?? 0), 0);
  // Gain only over positions with both a cost and a price, so a missing cost
  // never shows up as pure profit.
  const withGain = rows.filter((h) => holdingGain(h) != null);
  const totalGain = withGain.reduce((s, h) => s + (holdingGain(h) ?? 0), 0);
  const totalCost = withGain.reduce((s, h) => s + (h.cost_basis ?? 0), 0);

  async function remove(h: PricedHolding) {
    if (!confirm(`Remove ${h.ticker} from ${title}? Use this when you've sold all of it.`)) return;
    try {
      await api(`/api/finance/holdings/${h.id}`, { method: "DELETE" });
      onChanged();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-lift/40 px-3 py-2.5">
        <div className="flex min-w-0 flex-col">
          <h3 className="text-sm font-medium text-prose">{title}</h3>
          {subtitle && <span className="text-xs text-faint">{subtitle}</span>}
        </div>
        <div className="ml-auto flex items-baseline gap-3 text-right">
          <span className="text-sm tabular-nums text-prose">{fmtUSD(total)}</span>
          {withGain.length > 0 && (
            <span className="text-xs tabular-nums">
              <Gain gain={totalGain} cost={totalCost} />
            </span>
          )}
        </div>
        {accountId != null && !adding && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setEditingId(null);
            }}
            className={ghostBtnCls}
          >
            + Add holding
          </button>
        )}
      </header>

      {adding && accountId != null && (
        <AddHoldingForm
          accountId={accountId}
          onAdded={onChanged}
          onClose={() => setAdding(false)}
          onError={(msg) => note("err", msg)}
        />
      )}

      {rows.length > 0 ? (
        <div className="overflow-x-auto">
          {/* Fixed column widths so every account's columns line up. */}
          <table className="w-full min-w-[640px] table-fixed text-sm">
            <colgroup>
              <col className="w-[17%]" />
              <col className="w-[11%]" />
              <col className="w-[13%]" />
              <col className="w-[13%]" />
              <col className="w-[14%]" />
              <col className="w-[18%]" />
              <col className="w-[14%]" />
            </colgroup>
            <thead className="border-t border-line">
              <tr>
                <th className={`${thCls} text-left`}>Ticker</th>
                <th className={`${thCls} text-right`}>Shares</th>
                <th className={`${thCls} text-right`}>Avg cost</th>
                <th className={`${thCls} text-right`}>Price</th>
                <th className={`${thCls} text-right`}>Value</th>
                <th className={`${thCls} text-right`}>Gain / loss</th>
                <th className={thCls}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => {
                if (editingId === h.id) {
                  return (
                    <HoldingEditRow
                      key={h.id}
                      holding={h}
                      accounts={accounts}
                      onDone={() => {
                        setEditingId(null);
                        onChanged();
                      }}
                      onCancel={() => setEditingId(null)}
                      onError={(msg) => note("err", msg)}
                    />
                  );
                }
                const cash = isCash(h);
                const avg = avgCost(h);
                const value = holdingValue(h);
                return (
                  <tr key={h.id} className="border-t border-line transition-colors hover:bg-lift/30">
                    <td className="px-3 py-2.5 text-left">
                      <span className="font-medium text-prose">{cash ? "Cash" : h.ticker}</span>
                      {accountId == null && h.broker && (
                        <span className="ml-2 text-xs text-faint">{h.broker}</span>
                      )}
                    </td>
                    <td className={`${tdCls} text-subtle`}>{cash ? "—" : fmtShares(h.shares)}</td>
                    <td className={`${tdCls} text-subtle`}>
                      {cash ? "—" : avg != null ? fmtPrice(avg) : <span className="text-faint">not set</span>}
                    </td>
                    <td className={`${tdCls} text-subtle`}>
                      {cash ? (
                        "—"
                      ) : h.price != null ? (
                        <>
                          {h.price_source === "manual" ? (
                            // -mr offsets the padding so the digits stay in line.
                            <span
                              className="-mr-1.5 inline-block rounded border border-[#c98500] px-1.5 py-0.5 text-prose"
                              title="You typed this price in: there's no live quote for it, so it only changes when you edit it"
                            >
                              {fmtPrice(h.price)}
                            </span>
                          ) : (
                            fmtPrice(h.price)
                          )}
                          {h.price_source === "manual" && (
                            <span className="block text-[10px] text-faint">manual</span>
                          )}
                        </>
                      ) : (
                        <span style={{ color: DELTA_DOWN }}>no price</span>
                      )}
                    </td>
                    <td className={`${tdCls} text-prose`}>{value != null ? fmtUSD(value) : "—"}</td>
                    <td className={tdCls}>
                      <Gain gain={holdingGain(h)} cost={h.cost_basis} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <button
                        onClick={() => {
                          setEditingId(h.id);
                          setAdding(false);
                        }}
                        className={linkBtnCls}
                      >
                        edit
                      </button>
                      <button onClick={() => remove(h)} className={`${delBtnCls} ml-3`}>
                        remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        !adding && (
          <p className="border-t border-line px-3 py-3 text-sm text-faint">
            No holdings yet{accountId != null ? " — use “+ Add holding”." : "."}
          </p>
        )
      )}
    </section>
  );
}

/** Latest quote time across the holdings shown, for the "prices as of" line. */
function pricesAsOf(holdings: PricedHolding[]): string | null {
  const latest = holdings
    .map((h) => h.price_fetched_at)
    .filter((s): s is string => s != null)
    .sort()
    .pop();
  return latest ? fmtFetched(latest) : null;
}

function HoldingsTab({ note, touch }: TabProps) {
  const { items: allHoldings, loaded, reload } = useList<PricedHolding>("/api/finance/holdings");
  const { items: accounts, reload: reloadAccounts } = useList<Account>("/api/finance/accounts");
  const [newAccount, setNewAccount] = useState<{ name: string; institution: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const changed = () => {
    reload();
    touch();
  };

  // Retirement positions live on their own tab; showing them here too would
  // imply they are counted twice.
  const retirementIds = new Set(accounts.filter((a) => a.type === "retirement").map((a) => a.id));
  const holdings = allHoldings.filter(
    (h) => h.account_id == null || !retirementIds.has(h.account_id)
  );
  const loose = holdings.filter((h) => h.account_id == null);
  // Every brokerage account gets a section (so an empty one can be filled),
  // plus any other non-retirement account that happens to hold positions.
  const sections = accounts
    .filter(
      (a) =>
        a.type === "brokerage" ||
        (a.type !== "retirement" && holdings.some((h) => h.account_id === a.id))
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  const grandTotal = holdings.reduce((s, h) => s + (holdingValue(h) ?? 0), 0);
  const asOf = pricesAsOf(holdings);
  const looseBrokers = [...new Set(loose.map((h) => h.broker?.trim()).filter(Boolean))] as string[];

  async function createAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!newAccount) return;
    try {
      await api("/api/finance/accounts", {
        method: "POST",
        body: JSON.stringify({
          name: newAccount.name,
          type: "brokerage",
          institution: newAccount.institution,
          last_balance: null,
        }),
      });
      setNewAccount(null);
      reloadAccounts();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  /** Give each broker label on loose holdings its own account and move them in. */
  async function adoptBrokers() {
    setBusy(true);
    try {
      const byName = new Map(accounts.map((a) => [a.name.trim().toLowerCase(), a.id]));
      for (const broker of looseBrokers) {
        let id = byName.get(broker.toLowerCase());
        if (id == null) {
          const r = await api<{ id: number }>("/api/finance/accounts", {
            method: "POST",
            body: JSON.stringify({ name: broker, type: "brokerage", institution: broker, last_balance: null }),
          });
          id = r.id;
        }
        for (const h of loose.filter((x) => x.broker?.trim() === broker)) {
          await api(`/api/finance/holdings/${h.id}`, {
            method: "PUT",
            body: JSON.stringify({ account_id: id }),
          });
        }
      }
      note("ok", `Moved holdings into ${looseBrokers.length} account${looseBrokers.length === 1 ? "" : "s"}.`);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
      reloadAccounts();
      changed();
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex flex-col">
          <span className="text-xs text-faint">Total value of holdings</span>
          <span className="text-lg tabular-nums text-prose">{fmtUSD(grandTotal)}</span>
        </div>
        {asOf && <span className="text-xs text-faint">Prices as of {asOf}</span>}
        {!newAccount && (
          <button
            type="button"
            onClick={() => setNewAccount({ name: "", institution: "" })}
            className={`${ghostBtnCls} ml-auto`}
          >
            + New account
          </button>
        )}
      </div>

      {newAccount && (
        <form onSubmit={createAccount} className="flex flex-wrap items-end gap-2 rounded-lg border border-line p-3">
          <Field label="Account name">
            <input
              required
              autoFocus
              placeholder="e.g. Robinhood Individual"
              value={newAccount.name}
              onChange={(e) => setNewAccount({ ...newAccount, name: e.target.value })}
              className={`${inputCls} w-56`}
            />
          </Field>
          <Field label="Institution">
            <input
              placeholder="e.g. Robinhood"
              value={newAccount.institution}
              onChange={(e) => setNewAccount({ ...newAccount, institution: e.target.value })}
              className={`${inputCls} w-40`}
            />
          </Field>
          <button className={btnCls}>Create account</button>
          <button type="button" onClick={() => setNewAccount(null)} className={ghostBtnCls}>
            Cancel
          </button>
        </form>
      )}

      {sections.map((a) => (
        <AccountHoldings
          key={a.id}
          title={a.name}
          subtitle={a.institution || undefined}
          accountId={a.id}
          holdings={holdings.filter((h) => h.account_id === a.id)}
          accounts={accounts}
          note={note}
          onChanged={changed}
        />
      ))}

      {loose.length > 0 && (
        <AccountHoldings
          title="Not in an account"
          subtitle={
            <>
              Use edit to move each into an account
              {looseBrokers.length > 0 && (
                <>
                  , or{" "}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={adoptBrokers}
                    className="text-accent underline-offset-2 hover:underline disabled:opacity-50"
                  >
                    make an account for each broker ({looseBrokers.join(", ")})
                  </button>
                </>
              )}
              .
            </>
          }
          accountId={null}
          holdings={loose}
          accounts={accounts}
          note={note}
          onChanged={changed}
        />
      )}

      {loaded && sections.length === 0 && loose.length === 0 && (
        <p className="py-4 text-sm text-faint">
          No brokerage accounts yet — use &ldquo;+ New account&rdquo;, then add its holdings.
        </p>
      )}

      <details className="flex flex-col gap-3">
        <summary className="cursor-pointer text-sm text-subtle">Import holdings (paste)</summary>
        <div className="mt-3">
          <HoldingsImport
            onImported={(n) => {
              note("ok", `Added ${n} holdings.`);
              changed();
            }}
            onError={(msg) => note("err", msg)}
          />
        </div>
      </details>
    </div>
  );
}

// ---------- Retirement ----------

/**
 * Retirement accounts holding positions rather than a typed-in balance. A
 * position here is an ordinary holding attached to the account, priced from
 * the same live quotes as the brokerage ones; once an account has any, its
 * manual balance stops counting so the money is never added twice.
 */
function RetirementTab({ note, touch }: TabProps) {
  const { items: accounts, loaded: accountsLoaded } = useList<Account>("/api/finance/accounts");
  const { items: holdings, reload } = useList<PricedHolding>("/api/finance/holdings");
  const retirement = accounts
    .filter((a) => a.type === "retirement")
    .sort((a, b) => a.name.localeCompare(b.name));

  if (accountsLoaded && retirement.length === 0) {
    return (
      <p className="py-4 text-sm text-faint">
        No retirement accounts yet. Add one under Accounts with type
        &ldquo;retirement&rdquo; — a Roth IRA, traditional IRA or 401(k) — then
        add its positions here.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {retirement.map((a) => {
        const positions = holdings.filter((h) => h.account_id === a.id);
        const balance = a.last_balance != null ? fmtUSD(a.last_balance) : "no balance";
        return (
          <AccountHoldings
            key={a.id}
            title={a.name}
            subtitle={
              <>
                {a.institution && `${a.institution} · `}
                {positions.length > 0 ? (
                  <>
                    valued from its positions; manual balance{" "}
                    <span className="line-through">{balance}</span> ignored
                  </>
                ) : (
                  <>no positions — counts its manual balance ({balance})</>
                )}
              </>
            }
            accountId={a.id}
            holdings={positions}
            accounts={accounts}
            note={note}
            onChanged={() => {
              reload();
              touch();
            }}
          />
        );
      })}

      <p className="text-xs text-faint">
        Positions are priced from the same live quotes as your brokerage
        holdings, and refresh on the nightly run. An account with positions is
        valued from them, so its manual balance is ignored rather than added —
        add its uninvested cash (e.g. SPAXX) as ticker {CASH_TICKER} with the
        dollar amount.
      </p>
    </div>
  );
}

// ---------- CDs ----------

const emptyCdForm = {
  bank_name: "",
  principal: "",
  apy: "",
  open_date: "",
  maturity_date: "",
  term_months: "",
};

function cdProjectedMaturity(principal: number, apy: number, open: string, maturity: string): number {
  const years =
    (new Date(maturity + "T00:00:00Z").getTime() - new Date(open + "T00:00:00Z").getTime()) /
    (365.25 * 24 * 3600 * 1000);
  return principal * Math.pow(1 + apy / 100, Math.max(0, years));
}

function CdsTab({ note, touch }: TabProps) {
  const { items, loaded, reload } = useList<Cd>("/api/finance/cds");
  const [form, setForm] = useState(emptyCdForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [edit, setEdit] = useState(emptyCdForm);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/finance/cds", {
        method: "POST",
        body: JSON.stringify({
          ...form,
          principal: Number(form.principal),
          apy: Number(form.apy),
          term_months: form.term_months === "" ? null : Number(form.term_months),
        }),
      });
      setForm(emptyCdForm);
      reload();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function saveEdit(id: number) {
    try {
      await api(`/api/finance/cds/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          bank_name: edit.bank_name,
          principal: Number(edit.principal),
          apy: Number(edit.apy),
          open_date: edit.open_date,
          maturity_date: edit.maturity_date,
          term_months: edit.term_months === "" ? null : Number(edit.term_months),
        }),
      });
      setEditingId(null);
      reload();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function remove(id: number) {
    if (!confirm("Delete this CD?")) return;
    await api(`/api/finance/cds/${id}`, { method: "DELETE" });
    reload();
    touch();
  }

  const cdFields = (
    state: typeof emptyCdForm,
    set: (s: typeof emptyCdForm) => void
  ) => (
    <>
      <Field label="Bank">
        <input
          required
          value={state.bank_name}
          onChange={(e) => set({ ...state, bank_name: e.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="Principal">
        <input
          required
          type="number"
          step="0.01"
          min="0"
          value={state.principal}
          onChange={(e) => set({ ...state, principal: e.target.value })}
          className={`${inputCls} w-28`}
        />
      </Field>
      <Field label="APY %">
        <input
          required
          type="number"
          step="0.01"
          min="0"
          value={state.apy}
          onChange={(e) => set({ ...state, apy: e.target.value })}
          className={`${inputCls} w-24`}
        />
      </Field>
      <Field label="Opened">
        <input
          required
          type="date"
          value={state.open_date}
          onChange={(e) => set({ ...state, open_date: e.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="Matures">
        <input
          required
          type="date"
          value={state.maturity_date}
          onChange={(e) => set({ ...state, maturity_date: e.target.value })}
          className={inputCls}
        />
      </Field>
      <Field label="Term (mo)">
        <input
          type="number"
          value={state.term_months}
          onChange={(e) => set({ ...state, term_months: e.target.value })}
          className={`${inputCls} w-20`}
        />
      </Field>
    </>
  );

  const preview =
    form.principal && form.apy && form.open_date && form.maturity_date
      ? cdProjectedMaturity(
          Number(form.principal),
          Number(form.apy),
          form.open_date,
          form.maturity_date
        )
      : null;

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        {cdFields(form, setForm)}
        <button className={btnCls}>Add CD</button>
        {preview != null && Number.isFinite(preview) && (
          <span className="pb-1.5 text-xs text-faint">
            ≈ {fmtUSD(preview)} at maturity
          </span>
        )}
      </form>
      <ul>
        {items.map((cd) =>
          editingId === cd.id ? (
            <li key={cd.id} className="border-t border-line bg-lift/30 p-3">
              <div className="flex flex-wrap items-end gap-2">
                {cdFields(edit, setEdit)}
                <button onClick={() => saveEdit(cd.id)} className={btnCls} type="button">
                  Save
                </button>
                <button onClick={() => setEditingId(null)} className={ghostBtnCls} type="button">
                  Cancel
                </button>
              </div>
            </li>
          ) : (
            <Row key={cd.id}>
              <span className="text-prose">{cd.bank_name}</span>
              <span className="text-xs text-faint">
                {fmtUSD(cd.principal)} @ {cd.apy}% · {cd.open_date} → {cd.maturity_date}
              </span>
              <span className="ml-auto tabular-nums text-subtle">
                {fmtUSD(
                  cdProjectedMaturity(cd.principal, cd.apy, cd.open_date, cd.maturity_date)
                )}{" "}
                <span className="text-xs text-faint">at maturity</span>
              </span>
              <button
                onClick={() => {
                  setEditingId(cd.id);
                  setEdit({
                    bank_name: cd.bank_name,
                    principal: String(cd.principal),
                    apy: String(cd.apy),
                    open_date: cd.open_date,
                    maturity_date: cd.maturity_date,
                    term_months: cd.term_months == null ? "" : String(cd.term_months),
                  });
                }}
                className={linkBtnCls}
              >
                edit
              </button>
              <button onClick={() => remove(cd.id)} className={delBtnCls}>
                delete
              </button>
            </Row>
          )
        )}
        {loaded && items.length === 0 && (
          <p className="py-4 text-sm text-faint">No CDs yet.</p>
        )}
      </ul>
    </div>
  );
}

// ---------- Income ----------

function IncomeTab({ note, touch }: TabProps) {
  const { items, loaded, reload } = useList<Income>("/api/finance/income");
  const tax = summarizeTax(items);
  const [form, setForm] = useState({
    source_name: "",
    amount: "",
    tax_withheld: "",
    kind: "paycheck" as "paycheck" | "one_off" | "recurring",
    frequency: "monthly",
    date_received: "",
  });

  async function add(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/finance/income", {
        method: "POST",
        body: JSON.stringify({
          source_name: form.source_name,
          amount: Number(form.amount),
          tax_withheld: form.tax_withheld === "" ? null : Number(form.tax_withheld),
          frequency: form.kind === "recurring" ? form.frequency : form.kind,
          date_received: form.date_received || null,
        }),
      });
      setForm({ ...form, source_name: "", amount: "", tax_withheld: "", date_received: "" });
      reload();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setTax(id: number, value: string) {
    try {
      await api(`/api/finance/income/${id}`, {
        method: "PUT",
        body: JSON.stringify({ tax_withheld: value === "" ? null : Number(value) }),
      });
      reload();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function remove(id: number) {
    if (!confirm("Delete this income entry?")) return;
    await api(`/api/finance/income/${id}`, { method: "DELETE" });
    reload();
    touch();
  }

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={add} className="flex flex-wrap items-end gap-3">
        <Field label="Source">
          <input
            required
            placeholder="e.g. Salary"
            value={form.source_name}
            onChange={(e) => setForm({ ...form, source_name: e.target.value })}
            className={inputCls}
          />
        </Field>
        <Field label="Take-home amount">
          <input
            required
            type="number"
            step="0.01"
            min="0"
            value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })}
            className={`${inputCls} w-28`}
          />
        </Field>
        <Field label="Tax withheld">
          <input
            type="number"
            step="0.01"
            min="0"
            placeholder="optional"
            title="Tax withheld for the same period. Gross is take-home + tax."
            value={form.tax_withheld}
            onChange={(e) => setForm({ ...form, tax_withheld: e.target.value })}
            className={`${inputCls} w-28`}
          />
        </Field>
        <div className="flex flex-col gap-1 text-xs text-faint">
          Type
          <div className="flex items-center gap-3 py-1.5 text-sm text-subtle">
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={form.kind === "paycheck"}
                onChange={() => setForm({ ...form, kind: "paycheck" })}
              />
              Paycheck
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={form.kind === "one_off"}
                onChange={() => setForm({ ...form, kind: "one_off" })}
              />
              One-off
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="radio"
                checked={form.kind === "recurring"}
                onChange={() => setForm({ ...form, kind: "recurring" })}
              />
              Recurring
            </label>
          </div>
        </div>
        {form.kind === "recurring" && (
          <Field label="Frequency">
            <select
              value={form.frequency}
              onChange={(e) => setForm({ ...form, frequency: e.target.value })}
              className={inputCls}
            >
              <option value="weekly">weekly</option>
              <option value="biweekly">biweekly</option>
              <option value="monthly">monthly</option>
              <option value="irregular">irregular</option>
            </select>
          </Field>
        )}
        <Field label="Date received / expected">
          <input
            type="date"
            required={form.kind === "paycheck"}
            value={form.date_received}
            onChange={(e) => setForm({ ...form, date_received: e.target.value })}
            className={inputCls}
          />
        </Field>
        <button className={btnCls}>Log income</button>
      </form>
      <ul>
        {items.map((i) => (
          <Row key={i.id}>
            <span className="text-prose">{i.source_name}</span>
            <span className="text-xs text-faint">
              {i.frequency.replace("_", "-")}
              {i.date_received ? ` · ${i.date_received}` : ""}
            </span>
            <span className="ml-auto tabular-nums text-subtle">{fmtUSD(i.amount)}</span>
            <label className="flex items-center gap-1.5 text-xs text-faint">
              tax
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder="—"
                defaultValue={i.tax_withheld ?? ""}
                onBlur={(e) => {
                  const next = e.target.value === "" ? null : Number(e.target.value);
                  if (next !== i.tax_withheld) setTax(i.id, e.target.value);
                }}
                className="w-24 rounded border border-line bg-canvas px-1.5 py-1 text-xs tabular-nums text-prose outline-none focus:border-accent"
              />
            </label>
            <button onClick={() => remove(i.id)} className={delBtnCls}>
              delete
            </button>
          </Row>
        ))}
        {loaded && items.length === 0 && (
          <p className="py-4 text-sm text-faint">No income logged yet.</p>
        )}
      </ul>

      {tax.monthlyNet > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas/40 p-4">
          <h3 className="text-sm font-medium text-subtle">Tax withheld</h3>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-xs text-faint">Gross / mo</dt>
              <dd className="tabular-nums text-prose">{fmtUSD(tax.monthlyGross)}</dd>
            </div>
            <div>
              <dt className="text-xs text-faint">Withheld / mo</dt>
              <dd className="tabular-nums text-prose">{fmtUSD(tax.monthlyTax)}</dd>
            </div>
            <div>
              <dt className="text-xs text-faint">Take-home / mo</dt>
              <dd className="tabular-nums text-prose">{fmtUSD(tax.monthlyNet)}</dd>
            </div>
            <div>
              <dt className="text-xs text-faint">Effective rate</dt>
              <dd className="tabular-nums text-accent">
                {tax.effectiveRate != null
                  ? `${(tax.effectiveRate * 100).toFixed(1)}%`
                  : "—"}
              </dd>
            </div>
          </dl>
          {tax.missingTax > 0 && (
            <p className="text-xs text-faint">
              {tax.missingTax} recurring {tax.missingTax === 1 ? "entry has" : "entries have"}{" "}
              no tax figure yet, so the rate understates what you actually pay.
            </p>
          )}
          {tax.oneOffCount > 0 && (
            <p className="text-xs text-faint">
              {`Plus ${tax.oneOffCount} one-off / irregular ${
                tax.oneOffCount === 1 ? "entry" : "entries"
              }: ${fmtUSD(tax.oneOffNet)} take-home, ${fmtUSD(tax.oneOffTax)} withheld`}
              {" — not in the rate above, since a lump sum can't be annualized."}
            </p>
          )}
        </div>
      )}

      <p className="text-xs text-faint">
        Amounts are take-home; gross is take-home plus the tax you record beside
        it. Log each paycheck as a Paycheck: they build the pay history, year-to-date
        totals, and tax rate in the dashboard&apos;s Income section. Recurring entries
        (weekly / biweekly / monthly) feed the net-worth projection. One-off and
        irregular entries are recorded but not projected forward.
      </p>
    </div>
  );
}

// ---------- Settings (dashboard category visibility) ----------

function SettingsTab({ note, touch }: TabProps) {
  const [hidden, setHidden] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    api<{ hidden_categories: string[] }>("/api/finance/settings")
      .then((d) => {
        setHidden(d.hidden_categories ?? []);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);

  async function toggle(key: string, visible: boolean) {
    const next = visible ? hidden.filter((k) => k !== key) : [...hidden, key];
    setHidden(next);
    try {
      await api("/api/finance/settings", {
        method: "POST",
        body: JSON.stringify({ hidden_categories: next }),
      });
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-subtle">Dashboard categories</h3>
        <p className="text-xs text-faint">
          Uncheck a category to hide it from the dashboard. Net worth, the
          allocation chart, the over-time chart, and the projection all recompute
          from the categories you keep visible.
        </p>
        <ul className="flex flex-col gap-1">
          {NET_WORTH_CATEGORIES.map((c) => {
            const visible = !hidden.includes(c.key);
            return (
              <li key={c.key}>
                <label className="flex w-fit cursor-pointer items-center gap-2.5 py-1.5 text-sm text-subtle">
                  <input
                    type="checkbox"
                    checked={visible}
                    disabled={!loaded}
                    onChange={(e) => toggle(c.key, e.target.checked)}
                  />
                  {c.label}
                  {!visible && <span className="text-xs text-faint">(hidden)</span>}
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

// ---------- Spending (credit cards + monthly amounts) ----------

/** This month on the Mac's own calendar (UTC is already tomorrow in US evenings). */
function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** "2026-09" -> "September 2026" */
function monthName(month: string): string {
  const [y, m] = month.split("-");
  return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
}

/** Months back from `month` (inclusive), newest first. */
function recentMonths(month: string, count: number): string[] {
  const [y, m] = month.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    return d.toISOString().slice(0, 7);
  });
}

function billMonth(month: string, long = false): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: long ? "long" : "short",
    year: long ? "numeric" : "2-digit",
    timeZone: "UTC",
  });
}

/**
 * Bills paid outside your cards (rent, internet…), logged month by month: pick
 * a month, check or adjust each bill's amount (pre-filled with its usual
 * amount), and save. A grid shows what's been logged for recent months.
 */
function BillsSection({ note, touch }: TabProps) {
  const { items: bills, loaded, reload: reloadBills } = useList<Bill>("/api/finance/bills");
  const { items: payments, reload: reloadPayments } = useList<BillPayment>("/api/finance/bill-payments");
  const { taxonomy } = useTaxonomy();
  const [month, setMonth] = useState(currentMonth());
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [form, setForm] = useState({ name: "", amount: "" });
  const [saving, setSaving] = useState(false);

  const logged = (billId: number, m: string) => payments.find((p) => p.bill_id === billId && p.month === m);
  // What the month's box shows: your typing, else what's logged, else the usual amount.
  const valueFor = (b: Bill) => edits[`${month}|${b.id}`] ?? String(logged(b.id, month)?.amount ?? b.amount);
  const loggedCount = bills.filter((b) => logged(b.id, month)).length;
  const monthTotal = bills.reduce((s, b) => s + (Number(valueFor(b)) || 0), 0);
  // Six months ending at the latest of: this month, the one being logged, or any logged ahead.
  const newest = [currentMonth(), month, ...payments.map((p) => p.month)].sort().pop()!;
  const history = recentMonths(newest, 6);

  function refresh() {
    reloadBills();
    reloadPayments();
    touch();
  }

  async function saveMonth(e: React.FormEvent) {
    e.preventDefault();
    const entries = bills
      .map((b) => ({ bill_id: b.id, amount: valueFor(b).trim() }))
      .filter((x) => x.amount !== "")
      .map((x) => ({ ...x, amount: Number(x.amount) }));
    if (entries.some((x) => !Number.isFinite(x.amount) || x.amount < 0)) {
      note("err", "Amounts must be 0 or more");
      return;
    }
    setSaving(true);
    try {
      await api("/api/finance/bill-payments", { method: "POST", body: JSON.stringify({ month, entries }) });
      setEdits({});
      note("ok", `Logged ${entries.length} ${entries.length === 1 ? "bill" : "bills"} for ${billMonth(month, true)}`);
      refresh();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    } finally {
      setSaving(false);
    }
  }

  async function clearEntry(p: BillPayment, name: string) {
    if (!confirm(`Remove ${name} for ${billMonth(p.month, true)}?`)) return;
    await api(`/api/finance/bill-payments/${p.id}`, { method: "DELETE" });
    refresh();
  }

  async function addBill(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/finance/bills", {
        method: "POST",
        body: JSON.stringify({ name: form.name, amount: Number(form.amount) }),
      });
      setForm({ name: "", amount: "" });
      refresh();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setBillCategory(b: Bill, category_id: number | null) {
    try {
      await api(`/api/finance/bills/${b.id}`, { method: "PUT", body: JSON.stringify({ category_id }) });
      refresh();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setUsual(b: Bill, amount: number) {
    try {
      await api(`/api/finance/bills/${b.id}`, { method: "PUT", body: JSON.stringify({ amount }) });
      refresh();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setDueDay(b: Bill, due_day: number | null) {
    try {
      await api(`/api/finance/bills/${b.id}`, { method: "PUT", body: JSON.stringify({ due_day }) });
      refresh();
      note("ok", due_day ? `${b.name}: due on the ${ordinal(due_day)}.` : `${b.name}: due day cleared.`);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function removeBill(b: Bill) {
    if (!confirm(`Delete "${b.name}" and every month logged for it? Past spending totals will drop.`)) return;
    await api(`/api/finance/bills/${b.id}`, { method: "DELETE" });
    refresh();
  }

  return (
    <SectionBox title="Bills">
      <div>
        <p className="text-xs text-faint">
          Costs paid outside your cards, like rent or internet. Log what each one
          actually came to every month; they count toward spending under the
          Bills category.
        </p>
      </div>

      {bills.length > 0 && (
        <form onSubmit={saveMonth} className="flex flex-col gap-2 rounded-lg border border-line bg-canvas/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-prose">Log bills for</span>
            <input
              type="month"
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className={inputCls}
            />
            <span className="text-xs text-faint">
              {loggedCount === bills.length
                ? "✓ all logged — edit to correct"
                : `${loggedCount} of ${bills.length} logged`}
            </span>
          </div>
          <ul className="flex flex-col">
            {bills.map((b) => {
              const entry = logged(b.id, month);
              return (
                <li key={b.id} className="flex items-center gap-3 border-t border-line py-1.5 text-sm">
                  <span className="w-40 truncate text-prose">{b.name}</span>
                  <label className="flex items-center gap-1 text-xs text-faint">
                    $
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={valueFor(b)}
                      onChange={(e) => setEdits({ ...edits, [`${month}|${b.id}`]: e.target.value })}
                      className={`${inputCls} w-28 tabular-nums`}
                    />
                  </label>
                  <span className={`text-xs ${entry ? "text-[#17a06b]" : "text-faint"}`}>
                    {entry ? "✓ logged" : `not logged · usually ${fmtUSD(b.amount)}`}
                  </span>
                  {entry && (
                    <button type="button" onClick={() => clearEntry(entry, b.name)} className={`${delBtnCls} ml-auto`}>
                      clear
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-2">
            <button disabled={saving} className={btnCls}>
              {saving ? "Saving…" : `Save ${billMonth(month, true)}`}
            </button>
            <span className="text-xs tabular-nums text-faint">
              Total {fmtUSD(monthTotal)} · leave a box empty to skip that bill this month
            </span>
          </div>
        </form>
      )}

      {bills.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="text-xs text-faint">
                <th className="py-1 pr-3 text-left font-normal">Bill</th>
                {history.map((m) => (
                  <th key={m} className="px-2 py-1 text-right font-normal">
                    <button type="button" onClick={() => setMonth(m)} className={`hover:text-prose ${m === month ? "text-prose" : ""}`}>
                      {billMonth(m)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bills.map((b) => (
                <tr key={b.id} className="border-t border-line">
                  <td className="py-1 pr-3 text-subtle">{b.name}</td>
                  {history.map((m) => {
                    const p = logged(b.id, m);
                    return (
                      <td key={m} className={`px-2 py-1 text-right tabular-nums ${p ? "text-prose" : "text-faint"}`}>
                        {p ? fmtUSD(p.amount, 0) : "—"}
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr className="border-t border-line text-xs">
                <td className="py-1 pr-3 text-faint">Total</td>
                {history.map((m) => (
                  <td key={m} className="px-2 py-1 text-right tabular-nums text-subtle">
                    {fmtUSD(
                      payments.filter((p) => p.month === m).reduce((s, p) => s + p.amount, 0),
                      0
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
          <p className="mt-1 text-xs text-faint">Click a month to log or correct it above.</p>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <p className="text-xs text-faint">Your bills and their usual amounts (used to pre-fill each month)</p>
        <ul>
          {bills.map((b) => (
            <Row key={`${b.id}-${b.amount}`}>
              <span className="text-prose">{b.name}</span>
              <CategorySelect
                value={b.category_id}
                onChange={(category_id) => setBillCategory(b, category_id)}
                taxonomy={taxonomy}
                ariaLabel={`Category for ${b.name}`}
                className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-subtle outline-none focus:border-accent"
              />
              <label className="ml-auto flex items-center gap-1.5 text-xs text-faint">
                due on day
                <DayInput
                  value={b.due_day}
                  ariaLabel={`Due day for ${b.name}`}
                  onInvalid={() => note("err", "Pick a day from 1 to 31.")}
                  onSave={(day) => setDueDay(b, day)}
                />
              </label>
              <label className="flex items-center gap-1.5 text-xs text-faint">
                usually $
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  defaultValue={b.amount}
                  onBlur={(e) => {
                    const next = Number(e.target.value);
                    if (next > 0 && next !== b.amount) setUsual(b, next);
                  }}
                  className="w-24 rounded border border-line bg-canvas px-1.5 py-1 text-xs tabular-nums text-prose outline-none focus:border-accent"
                />
              </label>
              <button onClick={() => removeBill(b)} className={delBtnCls}>
                delete
              </button>
            </Row>
          ))}
          {loaded && bills.length === 0 && <p className="py-2 text-sm text-faint">No bills yet.</p>}
        </ul>
        <form onSubmit={addBill} className="flex flex-wrap items-end gap-2">
          <Field label="New bill">
            <input
              required
              placeholder="e.g. Electricity"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label="Usual amount">
            <input
              required
              type="number"
              step="0.01"
              min="0.01"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              className={`${inputCls} w-28`}
            />
          </Field>
          <button className={btnCls}>Add bill</button>
        </form>
      </div>
    </SectionBox>
  );
}

type ChecklistData = {
  cards: { id: number; name: string }[];
  bills: { id: number; name: string; start_month: string }[];
  activity: { card_id: number; month: string; count: number; last_date: string }[];
  card_totals: { card_id: number; month: string }[];
  bill_logs: { bill_id: number; month: string }[];
  marks: { kind: "card" | "bill"; ref_id: number; month: string }[];
  /** Months started by hand before they begin. */
  months: string[];
};
type ChecklistItem = {
  kind: "card" | "bill";
  id: number;
  name: string;
  /** How it counts as recorded without a manual tick, if it does. */
  auto: string | null;
  marked: boolean;
};

/** "2026-11-14" -> "Nov 14" */
function shortDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function lastDayOfMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Which cards and bills belong on a month's checklist, and their status. */
function checklistFor(data: ChecklistData, month: string): ChecklistItem[] {
  const marked = (kind: "card" | "bill", id: number) =>
    data.marks.some((x) => x.kind === kind && x.ref_id === id && x.month === month);

  const cards = data.cards.flatMap((c): ChecklistItem[] => {
    // A card only joins the checklist from the first month anything was
    // recorded for it, so adding a card doesn't flag years of old months.
    const months = [
      ...data.activity.filter((a) => a.card_id === c.id).map((a) => a.month),
      ...data.card_totals.filter((t) => t.card_id === c.id).map((t) => t.month),
      ...data.marks.filter((x) => x.kind === "card" && x.ref_id === c.id).map((x) => x.month),
    ].sort();
    if (months.length > 0 && months[0] > month) return [];
    const act = data.activity.find((a) => a.card_id === c.id && a.month === month);
    let auto: string | null = null;
    if (act) {
      const partial = act.last_date < lastDayOfMonth(month);
      auto = `${act.count} ${act.count === 1 ? "transaction" : "transactions"} imported${
        partial ? `, through ${shortDay(act.last_date)}` : ""
      }`;
    } else if (data.card_totals.some((t) => t.card_id === c.id && t.month === month)) {
      auto = "monthly total entered";
    }
    return [{ kind: "card", id: c.id, name: c.name, auto, marked: marked("card", c.id) }];
  });

  const bills = data.bills
    .filter((b) => b.start_month <= month)
    .map((b): ChecklistItem => ({
      kind: "bill",
      id: b.id,
      name: b.name,
      auto: data.bill_logs.some((l) => l.bill_id === b.id && l.month === month) ? "logged" : null,
      marked: marked("bill", b.id),
    }));

  return [...cards, ...bills];
}

/** "2026-12" -> "2027-01" */
function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}

/**
 * The months shown as tabs: the last six, plus upcoming ones that were started
 * by hand or already have something ticked or logged.
 */
function checklistMonths(data: ChecklistData, latest: string): string[] {
  const upcoming = [
    ...data.months,
    ...data.marks.map((x) => x.month),
    ...data.bill_logs.map((l) => l.month),
    ...data.card_totals.map((t) => t.month),
  ].filter((m) => m > latest);
  return [...new Set([...recentMonths(latest, 6), ...upcoming])].sort();
}

const isDone = (i: ChecklistItem) => i.auto !== null || i.marked;

/**
 * Month-end checklist: has each card's statement been imported (or its total
 * entered) and each bill been logged for the month? Imported transactions,
 * card totals and logged bills tick themselves; anything else (a card with no
 * activity, a bill skipped that month) can be ticked by hand.
 */
function MonthlyChecklist({ note, rev }: { note: Note; rev: number }) {
  const [data, setData] = useState<ChecklistData | null>(null);
  // Opens on the current month and follows it: on the 1st a fresh month's
  // checklist takes over, even with the page left open. A month you pick
  // stays picked until then.
  const [latest, setLatest] = useState(currentMonth);
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? latest;
  const setMonth = (m: string) => setPicked(m === latest ? null : m);
  const [ownRev, setOwnRev] = useState(0);

  const latestRef = useRef(latest);
  useEffect(() => {
    const check = () => {
      const now = currentMonth();
      if (now === latestRef.current) return;
      latestRef.current = now;
      setLatest(now);
      setPicked(null);
      setOwnRev((r) => r + 1);
    };
    const id = window.setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  useEffect(() => {
    api<ChecklistData>("/api/finance/checklist")
      .then(setData)
      .catch((e) => note("err", e instanceof Error ? e.message : "Couldn't load the checklist"));
  }, [rev, ownRev, note]);

  async function setMarked(item: ChecklistItem, done: boolean) {
    try {
      await api("/api/finance/checklist", {
        method: "PUT",
        body: JSON.stringify({ kind: item.kind, ref_id: item.id, month, done }),
      });
      setOwnRev((r) => r + 1);
    } catch (e) {
      note("err", e instanceof Error ? e.message : "Failed");
    }
  }

  async function changeMonth(m: string, method: "POST" | "DELETE") {
    try {
      await api("/api/finance/checklist", { method, body: JSON.stringify({ month: m }) });
      setPicked(method === "POST" ? m : null);
      setOwnRev((r) => r + 1);
    } catch (e) {
      note("err", e instanceof Error ? e.message : "Failed");
    }
  }

  if (!data || (data.cards.length === 0 && data.bills.length === 0)) return null;

  const items = checklistFor(data, month);
  const doneCount = items.filter(isDone).length;
  const tabs = checklistMonths(data, latest);
  // The first month not started yet, filling any gap before a later one.
  let upNext = nextMonth(latest);
  while (tabs.includes(upNext)) upNext = nextMonth(upNext);
  // A month opened from the picker gets a tab too while it's open.
  const months = tabs.includes(month) ? tabs : [...tabs, month].sort();
  // Only an untouched month can be removed; anything recorded keeps its tab.
  const removable = month > latest && data.months.includes(month) && doneCount === 0;
  const groups = [
    { label: "Card statements", items: items.filter((i) => i.kind === "card") },
    { label: "Bills", items: items.filter((i) => i.kind === "bill") },
  ].filter((g) => g.items.length > 0);

  return (
    <SectionBox title="Monthly checklist">
      <div className="flex flex-wrap gap-1.5">
        {months.map((m) => {
          const its = checklistFor(data, m);
          const n = its.filter(isDone).length;
          const complete = its.length > 0 && n === its.length;
          return (
            <button
              key={m}
              onClick={() => setMonth(m)}
              className={`flex flex-col items-start rounded-md border px-2.5 py-1 text-left transition-colors ${
                m === month ? "border-accent" : "border-line hover:border-accent-dim"
              }`}
            >
              <span className="text-xs text-prose">{billMonth(m)}</span>
              <span className={`text-[11px] tabular-nums ${complete ? "text-[#17a06b]" : "text-faint"}`}>
                {its.length === 0 ? "—" : complete ? "✓ all in" : `${n} of ${its.length}`}
              </span>
            </button>
          );
        })}
        <button
          onClick={() => changeMonth(upNext, "POST")}
          className="flex flex-col items-start rounded-md border border-dashed border-line px-2.5 py-1 text-left transition-colors hover:border-accent"
        >
          <span className="text-xs text-prose">+ New month</span>
          <span className="text-[11px] text-faint">{billMonth(upNext)}</span>
        </button>
        <label className="ml-auto flex items-center gap-2 self-center text-xs text-faint">
          Go to
          <input
            type="month"
            value={month}
            onChange={(e) => /^\d{4}-(0[1-9]|1[0-2])$/.test(e.target.value) && setMonth(e.target.value)}
            className={inputCls}
          />
        </label>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-line bg-canvas/40 p-3">
        <p className="text-sm text-prose">
          {billMonth(month, true)}
          <span className={`ml-2 text-xs ${items.length > 0 && doneCount === items.length ? "text-[#17a06b]" : "text-faint"}`}>
            {items.length === 0
              ? "nothing to record for this month"
              : doneCount === items.length
                ? "✓ everything recorded"
                : `${doneCount} of ${items.length} recorded`}
          </span>
          {removable && (
            <button onClick={() => changeMonth(month, "DELETE")} className={`${delBtnCls} ml-3`}>
              remove month
            </button>
          )}
        </p>
        {groups.map((g) => (
          <div key={g.label}>
            <p className="text-xs text-faint">{g.label}</p>
            <ul>
              {g.items.map((i) => (
                <li key={`${i.kind}-${i.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-line py-1.5 text-sm">
                  <span className={`w-4 ${isDone(i) ? "text-[#17a06b]" : "text-faint"}`}>
                    {isDone(i) ? "✓" : "○"}
                  </span>
                  <span className="w-40 truncate text-prose">{i.name}</span>
                  <span className={`text-xs ${isDone(i) ? "text-subtle" : "text-faint"}`}>
                    {i.auto ?? (i.marked ? "marked done" : i.kind === "card" ? "no statement yet" : "not logged")}
                  </span>
                  <span className="ml-auto" />
                  {i.marked ? (
                    <button onClick={() => setMarked(i, false)} className={linkBtnCls}>
                      unmark
                    </button>
                  ) : (
                    !i.auto && (
                      <button onClick={() => setMarked(i, true)} className={linkBtnCls}>
                        mark done
                      </button>
                    )
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </SectionBox>
  );
}

function SpendingTab({ note, touch: parentTouch }: TabProps) {
  // Bump the checklist whenever spending data changes here.
  const [rev, setRev] = useState(0);
  const touch = useCallback(() => {
    parentTouch();
    setRev((r) => r + 1);
  }, [parentTouch]);
  const { items: cards, loaded: cardsLoaded, reload: reloadCards } =
    useList<CreditCard>("/api/finance/credit-cards");
  const { items: payments, reload: reloadPayments } =
    useList<CardPayment>("/api/finance/card-payments");
  const { items: transactions, reload: reloadTx } =
    useList<Transaction>("/api/finance/transactions");
  const { items: benefits, reload: reloadBenefits } =
    useList<CardBenefit>("/api/finance/card-benefits");
  const { items: benefitUses, reload: reloadUses } =
    useList<BenefitUse>("/api/finance/benefit-uses");
  const { taxonomy } = useTaxonomy();

  const [benefitForm, setBenefitForm] = useState({
    card_id: "",
    name: "",
    amount: "",
    period: "annual",
    resets: "calendar",
    category_id: null as number | null,
    off_statement: false,
  });
  const emptyCard = { name: "", issuer: "", statement_day: "", due_day: "", anniversary: "" };
  const [cardForm, setCardForm] = useState(emptyCard);
  const [pay, setPay] = useState({ card_id: "", month: currentMonth(), amount: "" });
  const [showManual, setShowManual] = useState(false);
  const [txSearch, setTxSearch] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const [filterAmount, setFilterAmount] = useState("");
  const [filterCategory, setFilterCategory] = useState("");
  const [filterCard, setFilterCard] = useState("");
  const [filterHidden, setFilterHidden] = useState<"exclude" | "include" | "only">("exclude");
  const [filterKind, setFilterKind] = useState<"" | "everyday" | "lumpy">("");
  const [filterTravel, setFilterTravel] = useState(false);
  const [collapsedMonths, setCollapsedMonths] = useState<Set<string>>(new Set());
  const [selectedTx, setSelectedTx] = useState<Set<number>>(new Set());
  const [wipeConfirm, setWipeConfirm] = useState("");
  const [showWipe, setShowWipe] = useState(false);

  async function addCard(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/finance/credit-cards", {
        method: "POST",
        body: JSON.stringify({
          name: cardForm.name,
          issuer: cardForm.issuer,
          statement_day: cardForm.statement_day ? Number(cardForm.statement_day) : null,
          due_day: cardForm.due_day ? Number(cardForm.due_day) : null,
          anniversary: cardForm.anniversary || null,
        }),
      });
      setCardForm(emptyCard);
      reloadCards();
      setRev((r) => r + 1);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setCardFields(
    c: CreditCard,
    patch: { statement_day?: number | null; due_day?: number | null; anniversary?: string | null },
    message: string
  ) {
    try {
      await api(`/api/finance/credit-cards/${c.id}`, {
        method: "PUT",
        body: JSON.stringify(patch),
      });
      reloadCards();
      touch();
      note("ok", message);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setBenefitResets(b: CardBenefit, resets: CardBenefit["resets"]) {
    try {
      await api(`/api/finance/card-benefits/${b.id}`, {
        method: "PUT",
        body: JSON.stringify({ name: b.name, amount: b.amount, period: b.period, resets }),
      });
      reloadBenefits();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setBenefitOffStatement(b: CardBenefit, off: boolean) {
    try {
      await api(`/api/finance/card-benefits/${b.id}`, {
        method: "PUT",
        body: JSON.stringify({ name: b.name, amount: b.amount, period: b.period, off_statement: off }),
      });
      reloadBenefits();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  /** Monthly ↔ annual, converting the amount ($120/yr ↔ $10/mo). */
  async function setBenefitPeriod(b: CardBenefit, period: "annual" | "monthly") {
    if (period === b.period) return;
    const amount = Math.round((period === "monthly" ? b.amount / 12 : b.amount * 12) * 100) / 100;
    if (
      !window.confirm(
        `Count "${b.name}" as ${fmtUSD(amount)} ${period === "monthly" ? "a month" : "a year"} instead of ${fmtUSD(b.amount)} ${
          b.period === "monthly" ? "a month" : "a year"
        }?`
      )
    ) {
      return;
    }
    try {
      await api(`/api/finance/card-benefits/${b.id}`, {
        method: "PUT",
        body: JSON.stringify({ name: b.name, amount, period }),
      });
      reloadBenefits();
      touch();
      note("ok", `${b.name}: ${fmtUSD(amount)} ${period === "monthly" ? "per month" : "per year"}.`);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function removeCard(c: CreditCard) {
    if (!confirm(`Delete "${c.name}" and all its spending (manual + imported)?`)) return;
    await api(`/api/finance/credit-cards/${c.id}`, { method: "DELETE" });
    reloadCards();
    reloadPayments();
    reloadTx();
    touch();
  }

  async function logPayment(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/finance/card-payments", {
        method: "POST",
        body: JSON.stringify({
          card_id: Number(pay.card_id),
          month: pay.month,
          amount: Number(pay.amount),
        }),
      });
      setPay({ ...pay, amount: "" });
      reloadPayments();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function removePayment(id: number) {
    if (!confirm("Delete this monthly entry?")) return;
    await api(`/api/finance/card-payments/${id}`, { method: "DELETE" });
    reloadPayments();
    touch();
  }

  async function setTxCategory(id: number, category_id: number | null) {
    await api(`/api/finance/transactions/${id}`, {
      method: "PUT",
      body: JSON.stringify({ category_id }),
    });
    reloadTx();
    touch();
  }

  async function removeTx(id: number) {
    await api(`/api/finance/transactions/${id}`, { method: "DELETE" });
    setSelectedTx((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    reloadTx();
    touch();
  }

  /** Its credits already posted move to the new category too. */
  async function setBenefitCategory(b: CardBenefit, categoryId: number | null) {
    if (categoryId == null) return;
    try {
      const { moved } = await api<{ moved: number }>(`/api/finance/card-benefits/${b.id}`, {
        method: "PUT",
        body: JSON.stringify({ name: b.name, amount: b.amount, period: b.period, category_id: categoryId }),
      });
      reloadBenefits();
      if (moved > 0) reloadTx();
      touch();
      const name = taxonomy.categories.find((c) => c.id === categoryId)?.name ?? "the new category";
      note("ok", `${b.name} now pays back ${name}${moved > 0 ? `; ${moved} posted ${moved === 1 ? "credit" : "credits"} moved` : ""}.`);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function addBenefit(e: React.FormEvent) {
    e.preventDefault();
    if (benefitForm.category_id == null && !benefitForm.off_statement) {
      note("err", "Pick the category this credit pays back.");
      return;
    }
    try {
      await api("/api/finance/card-benefits", {
        method: "POST",
        body: JSON.stringify({
          card_id: Number(benefitForm.card_id),
          name: benefitForm.name,
          amount: Number(benefitForm.amount),
          period: benefitForm.period,
          resets: benefitForm.period === "annual" ? benefitForm.resets : "calendar",
          category_id: benefitForm.off_statement ? null : benefitForm.category_id,
          off_statement: benefitForm.off_statement,
        }),
      });
      setBenefitForm({ card_id: benefitForm.card_id, name: "", amount: "", period: "annual", resets: benefitForm.resets, category_id: null, off_statement: false });
      reloadBenefits();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function removeBenefit(b: CardBenefit) {
    if (
      !window.confirm(
        `Delete the "${b.name}" benefit? Credits tagged to it stay marked but become unassigned${
          benefitUses.some((u) => u.benefit_id === b.id) ? ", and the uses you logged are deleted" : ""
        }.`
      )
    ) {
      return;
    }
    await api(`/api/finance/card-benefits/${b.id}`, { method: "DELETE" });
    reloadBenefits();
    reloadUses();
    reloadTx();
    touch();
  }

  async function unflagTravel(t: Transaction) {
    if (!window.confirm(`Remove the relationship flag from "${t.description}"? Its category stays as it is.`)) return;
    try {
      await api("/api/finance/travel", { method: "DELETE", body: JSON.stringify({ transaction_id: t.id }) });
      reloadTx();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
    }
  }

  async function setTxBenefit(id: number, benefitId: number | null) {
    await api(`/api/finance/transactions/${id}`, {
      method: "PUT",
      body: JSON.stringify({ benefit_id: benefitId }),
    });
    reloadTx();
    touch();
  }

  async function setTxCardCredit(t: Transaction, isCardCredit: boolean) {
    // The same credit's other rows on this card (the credit and the issuer's
    // reversals of it) usually belong together, so offer to move them too.
    const key = normalizeDescription(t.description);
    const others = transactions.filter(
      (o) =>
        o.id !== t.id &&
        o.card_id === t.card_id &&
        o.is_card_credit !== isCardCredit &&
        normalizeDescription(o.description) === key
    );
    const matching =
      others.length > 0 &&
      window.confirm(
        `${others.length} other "${t.description}" row${others.length === 1 ? "" : "s"} on this card ` +
          (isCardCredit
            ? "look like the same card credit or its reversal. Mark them as card credits too?"
            : "are marked as card credits. Change them back too?")
      );
    await api(`/api/finance/transactions/${t.id}`, {
      method: "PUT",
      body: JSON.stringify({ is_card_credit: isCardCredit, matching }),
    });
    reloadTx();
    touch();
  }

  function toggleMonthCollapsed(month: string) {
    setCollapsedMonths((prev) => {
      const next = new Set(prev);
      if (next.has(month)) next.delete(month);
      else next.add(month);
      return next;
    });
  }

  function setMonthSelected(ids: number[], selected: boolean) {
    setSelectedTx((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function toggleTxSelected(id: number) {
    setSelectedTx((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function setSelectedTxHidden(ids: number[], hidden: boolean) {
    if (ids.length === 0) return;
    try {
      const res = await api<{ updated?: number }>("/api/finance/transactions", {
        method: "PATCH",
        body: JSON.stringify({ ids, hidden }),
      });
      setSelectedTx(new Set());
      reloadTx();
      note(
        "ok",
        `${hidden ? "Hid" : "Unhid"} ${res?.updated ?? ids.length} transactions.`
      );
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Update failed");
    }
  }

  async function setTxLumpy(ids: number[], lumpy: boolean) {
    if (ids.length === 0) return;
    try {
      const res = await api<{ updated?: number }>("/api/finance/transactions", {
        method: "PATCH",
        body: JSON.stringify({ ids, lumpy }),
      });
      if (ids.length > 1) {
        setSelectedTx(new Set());
        note("ok", `Marked ${res?.updated ?? ids.length} transactions as ${lumpy ? "lumpy" : "everyday"}.`);
      }
      reloadTx();
      touch();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Update failed");
    }
  }

  async function removeSelectedTx(ids: number[]) {
    if (ids.length === 0) return;
    if (
      !window.confirm(
        `Delete ${ids.length} transaction${ids.length === 1 ? "" : "s"}? This cannot be undone.`
      )
    ) {
      return;
    }
    try {
      const res = await api<{ deleted?: number }>("/api/finance/transactions", {
        method: "DELETE",
        body: JSON.stringify({ ids }),
      });
      setSelectedTx(new Set());
      reloadTx();
      touch();
      note("ok", `Deleted ${res?.deleted ?? ids.length} transactions.`);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Delete failed");
    }
  }

  async function wipeAllTx() {
    try {
      const res = await api<{ deleted?: number }>("/api/finance/transactions", {
        method: "DELETE",
        body: JSON.stringify({ all: true }),
      });
      setSelectedTx(new Set());
      setWipeConfirm("");
      setShowWipe(false);
      reloadTx();
      touch();
      note("ok", `Deleted all ${res?.deleted ?? 0} transactions.`);
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Delete failed");
    }
  }

  const cardName = (id: number) => cards.find((c) => c.id === id)?.name ?? "—";

  return (
    <div className="flex flex-col gap-8">
      <MonthlyChecklist note={note} rev={rev} />

      <BillsSection note={note} touch={touch} />

      <SectionBox title="Credit cards">
        <form onSubmit={addCard} className="flex flex-wrap items-end gap-2">
          <Field label="Card name">
            <input
              required
              placeholder="e.g. Chase Sapphire"
              value={cardForm.name}
              onChange={(e) => setCardForm({ ...cardForm, name: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label="Issuer (optional)">
            <input
              placeholder="Chase"
              value={cardForm.issuer}
              onChange={(e) => setCardForm({ ...cardForm, issuer: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label="Statement closes on day">
            <input
              type="number"
              min="1"
              max="31"
              step="1"
              placeholder="e.g. 15"
              value={cardForm.statement_day}
              onChange={(e) => setCardForm({ ...cardForm, statement_day: e.target.value })}
              className={`${inputCls} w-28`}
            />
          </Field>
          <Field label="Payment due on day">
            <input
              type="number"
              min="1"
              max="31"
              step="1"
              placeholder="e.g. 10"
              value={cardForm.due_day}
              onChange={(e) => setCardForm({ ...cardForm, due_day: e.target.value })}
              className={`${inputCls} w-28`}
            />
          </Field>
          <Field label="Anniversary (optional)">
            <input
              type="date"
              value={cardForm.anniversary}
              onChange={(e) => setCardForm({ ...cardForm, anniversary: e.target.value })}
              className={inputCls}
            />
          </Field>
          <button className={btnCls}>Add card</button>
        </form>
        <p className="text-xs text-faint">
          The day each statement closes lets the daily brief remind you a few days
          ahead and nudge you to import it once it&apos;s out. The anniversary (the
          day you opened the card, any year) is when its anniversary-year credits reset.
        </p>
        <ul>
          {cards.map((c) => (
            <Row key={c.id}>
              <span className="text-prose">{c.name}</span>
              {c.issuer && <span className="text-xs text-faint">{c.issuer}</span>}
              <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
                <label className="flex items-center gap-1.5 text-xs text-faint">
                  closes on day
                  <DayInput
                    value={c.statement_day}
                    ariaLabel={`Statement closing day for ${c.name}`}
                    onInvalid={() => note("err", "Pick a day from 1 to 31.")}
                    onSave={(day) =>
                      setCardFields(
                        c,
                        { statement_day: day },
                        day ? `${c.name}: statement closes on the ${ordinal(day)}.` : `${c.name}: statement day cleared.`
                      )
                    }
                  />
                </label>
                <label className="flex items-center gap-1.5 text-xs text-faint">
                  due on day
                  <DayInput
                    value={c.due_day}
                    ariaLabel={`Payment due day for ${c.name}`}
                    onInvalid={() => note("err", "Pick a day from 1 to 31.")}
                    onSave={(day) =>
                      setCardFields(
                        c,
                        { due_day: day },
                        day ? `${c.name}: payment due on the ${ordinal(day)}.` : `${c.name}: due day cleared.`
                      )
                    }
                  />
                </label>
                <label className="flex items-center gap-1.5 text-xs text-faint">
                  anniversary
                  <input
                    key={c.anniversary ?? "none"}
                    type="date"
                    aria-label={`Anniversary for ${c.name}`}
                    defaultValue={c.anniversary ? `${new Date().getFullYear()}-${c.anniversary}` : ""}
                    onBlur={(e) => {
                      const next = e.target.value ? e.target.value.slice(5) : null;
                      if (next !== c.anniversary) {
                        setCardFields(
                          c,
                          { anniversary: next },
                          next ? `${c.name}: anniversary ${anniversaryLabel(next)}.` : `${c.name}: anniversary cleared.`
                        );
                      }
                    }}
                    className="rounded border border-line bg-canvas px-1.5 py-1 text-xs tabular-nums text-prose outline-none focus:border-accent"
                  />
                </label>
              </div>
              <button onClick={() => removeCard(c)} className={delBtnCls}>
                delete
              </button>
            </Row>
          ))}
          {cardsLoaded && cards.length === 0 && (
            <p className="py-4 text-sm text-faint">
              No cards yet. Add a card, then import a statement or log a monthly
              total.
            </p>
          )}
        </ul>
      </SectionBox>

      {cards.length > 0 && (
        <SectionBox title="Card benefits">
          <p className="text-xs text-faint">
            The credits each card gives you back. Defining them lets the
            dashboard show how much of each is still unused, and Real spending
            take each one off the category it pays back. For one that never
            shows on a statement (like Uber Cash), pick &quot;added straight to
            another account&quot; and check it off in the section below.
          </p>
          <form onSubmit={addBenefit} className="flex flex-wrap items-end gap-2">
            <Field label="Card">
              <select
                required
                value={benefitForm.card_id}
                onChange={(e) =>
                  setBenefitForm({ ...benefitForm, card_id: e.target.value })
                }
                className={inputCls}
              >
                <option value="">Select card</option>
                {cards.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Benefit">
              <input
                required
                placeholder="e.g. Airline fee credit"
                value={benefitForm.name}
                onChange={(e) =>
                  setBenefitForm({ ...benefitForm, name: e.target.value })
                }
                className={inputCls}
              />
            </Field>
            <Field label="Amount">
              <input
                required
                type="number"
                step="0.01"
                min="0.01"
                placeholder="200"
                value={benefitForm.amount}
                onChange={(e) =>
                  setBenefitForm({ ...benefitForm, amount: e.target.value })
                }
                className={`${inputCls} w-28`}
              />
            </Field>
            <Field label="Amount is">
              <select
                value={benefitForm.period}
                onChange={(e) =>
                  setBenefitForm({ ...benefitForm, period: e.target.value })
                }
                className={inputCls}
              >
                <option value="annual">per year</option>
                <option value="monthly">per month</option>
              </select>
            </Field>
            {benefitForm.period === "annual" && (
              <Field label="Resets on">
                <select
                  value={benefitForm.resets}
                  onChange={(e) => setBenefitForm({ ...benefitForm, resets: e.target.value })}
                  className={inputCls}
                >
                  <option value="calendar">Jan 1 (calendar year)</option>
                  <option value="half">Jan 1 and Jul 1 (half each)</option>
                  <option value="anniversary">Card anniversary</option>
                </select>
              </Field>
            )}
            <Field label="Where it shows up">
              <select
                value={benefitForm.off_statement ? "off" : "on"}
                onChange={(e) => setBenefitForm({ ...benefitForm, off_statement: e.target.value === "off" })}
                className={inputCls}
              >
                <option value="on">on the card statement</option>
                <option value="off">added straight to another account</option>
              </select>
            </Field>
            {!benefitForm.off_statement && (
            <Field label="Pays back">
              <CategorySelect
                value={benefitForm.category_id}
                onChange={(id) => setBenefitForm({ ...benefitForm, category_id: id })}
                taxonomy={taxonomy}
                noneLabel="Select category"
                className={inputCls}
              />
            </Field>
            )}
            <button className={btnCls}>Add benefit</button>
          </form>
          {benefits.length === 0 ? (
            <p className="py-3 text-sm text-faint">
              No benefits yet — add one to start tracking what&apos;s unused.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] table-fixed text-sm">
                <colgroup>
                  <col className="w-[19%]" />
                  <col className="w-[9%]" />
                  <col className="w-[11%]" />
                  <col className="w-[14%]" />
                  <col className="w-[17%]" />
                  <col className="w-[23%]" />
                  <col className="w-[7%]" />
                </colgroup>
                <thead className="text-left text-xs text-faint">
                  <tr>
                    <th className="p-2 font-normal">Benefit</th>
                    <th className="px-2 py-2 text-right font-normal">Amount</th>
                    <th className="px-2 py-2 font-normal">Per</th>
                    <th className="px-2 py-2 font-normal">Tracked</th>
                    <th className="px-2 py-2 font-normal">Pays back</th>
                    <th className="px-2 py-2 font-normal">Resets</th>
                    <th className="py-2 pl-2">
                      <span className="sr-only">Delete</span>
                    </th>
                  </tr>
                </thead>
                {cards
                  .filter((c) => benefits.some((b) => b.card_id === c.id))
                  .map((c) => (
                    <tbody key={c.id}>
                      <tr className="border-t border-line bg-lift/40">
                        <th colSpan={7} scope="rowgroup" className="px-2 py-1.5 text-left text-xs font-semibold text-prose">
                          {c.name}
                        </th>
                      </tr>
                      {benefits
                        .filter((b) => b.card_id === c.id)
                        .map((b) => {
                          const uses = benefitUses.filter((u) => u.benefit_id === b.id);
                          return (
                            <Fragment key={b.id}>
                              <tr className="border-t border-line">
                                <td className="truncate py-2 pr-2 pl-2 text-prose" title={b.name}>
                                  {b.name}
                                </td>
                                <td className="px-2 py-2 text-right tabular-nums text-prose">{fmtUSD(b.amount)}</td>
                                <td className="px-2 py-2">
                                  <select
                                    aria-label={`Whether ${b.name} is a monthly or annual credit`}
                                    value={b.period}
                                    onChange={(e) => setBenefitPeriod(b, e.target.value as "annual" | "monthly")}
                                    className={benefitSelectCls}
                                  >
                                    <option value="annual">year</option>
                                    <option value="monthly">month</option>
                                  </select>
                                </td>
                                <td className="px-2 py-2">
                                  <select
                                    aria-label={`Where ${b.name} shows up`}
                                    value={b.off_statement ? "off" : "on"}
                                    onChange={(e) => setBenefitOffStatement(b, e.target.value === "off")}
                                    className={benefitSelectCls}
                                  >
                                    <option value="on">on statement</option>
                                    <option value="off">by hand</option>
                                  </select>
                                </td>
                                <td className="px-2 py-2">
                                  {b.off_statement ? (
                                    <span className="text-xs text-faint">—</span>
                                  ) : (
                                    <CategorySelect
                                      value={b.category_id}
                                      onChange={(id) => setBenefitCategory(b, id)}
                                      taxonomy={taxonomy}
                                      noneLabel="Select category"
                                      ariaLabel={`Category ${b.name} pays back`}
                                      className={`w-full rounded border bg-canvas px-1.5 py-1 text-xs outline-none focus:border-accent ${
                                        b.category_id == null ? "border-[#c98500] text-[#e0a84a]" : "border-line text-prose"
                                      }`}
                                    />
                                  )}
                                </td>
                                <td className="px-2 py-2">
                                  {b.period === "annual" ? (
                                    <select
                                      aria-label={`When ${b.name} resets`}
                                      value={b.resets}
                                      onChange={(e) => setBenefitResets(b, e.target.value as CardBenefit["resets"])}
                                      className={benefitSelectCls}
                                    >
                                      <option value="calendar">Jan 1</option>
                                      <option value="half">Jan 1 &amp; Jul 1 ({fmtUSD(b.amount / 2, b.amount % 2 === 0 ? 0 : 2)} each)</option>
                                      <option value="anniversary">
                                        {c.anniversary ? `Anniversary (${anniversaryLabel(c.anniversary)})` : "Anniversary (not set)"}
                                      </option>
                                    </select>
                                  ) : (
                                    <span className="pl-1.5 text-xs text-faint">every month</span>
                                  )}
                                  {b.period === "annual" && b.resets === "anniversary" && !c.anniversary && (
                                    <p className="mt-1 text-xs text-[#c98500]">set the card&apos;s anniversary above</p>
                                  )}
                                </td>
                                <td className="py-2 pl-2 text-right">
                                  <button onClick={() => removeBenefit(b)} aria-label={`Delete ${b.name}`} className={delBtnCls}>
                                    delete
                                  </button>
                                </td>
                              </tr>
                              {!b.off_statement && uses.length > 0 && (
                                <tr>
                                  <td colSpan={7} className="pb-3">
                                    <BenefitUses
                                      benefit={b}
                                      uses={uses}
                                      note={note}
                                      onChange={() => {
                                        reloadUses();
                                        touch();
                                      }}
                                    />
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          );
                        })}
                    </tbody>
                  ))}
              </table>
            </div>
          )}
        </SectionBox>
      )}

      {benefits.some((b) => b.off_statement) && (
        <SectionBox title="Hand-logged benefits">
          <HandLoggedBenefits
            benefits={benefits.filter((b) => b.off_statement)}
            uses={benefitUses}
            cards={cards}
            onChange={async () => {
              await reloadUses();
              touch();
            }}
            onError={(msg) => note("err", msg)}
          />
        </SectionBox>
      )}

      {cards.length > 0 && (
        <>
          <SectionBox title="Import a statement">
            <StatementImport
              cards={cards}
              onImported={(n) => {
                note("ok", `Imported ${n} transactions.`);
                reloadTx();
                touch();
              }}
              onError={(msg) => note("err", msg)}
            />
          </SectionBox>

          <SectionBox title="Relationship spending">
            <TravelMatches
              onApplied={(n) => {
                if (n > 0) note("ok", `Flagged ${n} charge${n === 1 ? "" : "s"} as relationship spending.`);
                reloadTx();
                touch();
              }}
              onError={(msg) => note("err", msg)}
            />
          </SectionBox>

          {/* Recent transactions */}
          {(() => {
            const q = txSearch.trim().toLowerCase();
            // Exact to the cent. A plain number finds charges and refunds of
            // that size; a leading minus finds refunds only.
            const amountText = filterAmount.replace(/[$,\s]/g, "").replace("−", "-");
            const wantCents = amountText === "" ? null : Math.round(Number(amountText) * 100);
            const amountMatches = (amount: number) => {
              if (wantCents == null) return true;
              const cents = Math.round(amount * 100);
              return amountText.startsWith("-") ? cents === wantCents : Math.abs(cents) === wantCents;
            };
            const matches = transactions.filter(
              (t) =>
                (q === "" || t.description.toLowerCase().includes(q)) &&
                (filterDate === "" || t.date === filterDate) &&
                amountMatches(t.amount) &&
                (filterCategory === "" ||
                  (filterCategory === "none"
                    ? t.category_id == null
                    : String(t.category_id) === filterCategory)) &&
                (filterCard === "" || String(t.card_id) === filterCard) &&
                (filterKind === "" || (filterKind === "lumpy") === t.lumpy) &&
                (!filterTravel || t.in_travel_budget)
            );
            const filtered = matches.filter(
              (t) =>
                filterHidden === "include" ||
                filterTravel ||
                (filterHidden === "only" ? t.hidden : !t.hidden)
            );
            // Only counted when nothing shows, to say where the match went.
            const hiddenMatches = filterHidden === "exclude" ? matches.length - filtered.length : 0;
            const hiddenCount = transactions.filter((t) => t.hidden).length;
            const filterActive =
              q !== "" ||
              filterDate !== "" ||
              amountText !== "" ||
              filterCategory !== "" ||
              filterCard !== "" ||
              filterHidden !== "exclude" ||
              filterKind !== "" ||
              filterTravel;
            const filteredTotal = filtered.reduce((s, t) => s + t.amount, 0);
            const selectedShown = filtered.filter((t) => selectedTx.has(t.id));
            const allShownSelected =
              filtered.length > 0 && selectedShown.length === filtered.length;

            // Rows arrive newest-first, so walking them in order keeps the
            // months in order too.
            const monthGroups: { month: string; rows: Transaction[]; total: number }[] = [];
            for (const t of filtered) {
              const month = t.date.slice(0, 7);
              const last = monthGroups[monthGroups.length - 1];
              if (last && last.month === month) last.rows.push(t);
              else monthGroups.push({ month, rows: [t], total: 0 });
            }
            for (const g of monthGroups) {
              g.total = g.rows.reduce((s, t) => s + t.amount, 0);
            }
            return (
              <SectionBox
                title="Recent transactions"
                extra={
                  transactions.length > 0 && (
                    <span className="text-xs text-faint">
                      ({filterActive ? `${filtered.length} of ${transactions.length}` : transactions.length})
                    </span>
                  )
                }
              >
                {transactions.length === 0 ? (
                  <p className="text-sm text-faint">
                    No imported transactions yet. Import a statement above.
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="search"
                        placeholder="Search description…"
                        value={txSearch}
                        onChange={(e) => setTxSearch(e.target.value)}
                        className={`${inputCls} w-56`}
                      />
                      <input
                        type="date"
                        aria-label="Transaction date"
                        title="Only transactions on this date"
                        value={filterDate}
                        onChange={(e) => setFilterDate(e.target.value)}
                        className={inputCls}
                      />
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label="Exact amount"
                        placeholder="Exact amount…"
                        title="Matches to the cent, charges and refunds. Start with − for refunds only."
                        value={filterAmount}
                        onChange={(e) => setFilterAmount(e.target.value)}
                        className={`${inputCls} w-36`}
                      />
                      <select
                        value={filterCategory}
                        onChange={(e) => setFilterCategory(e.target.value)}
                        className={inputCls}
                      >
                        <option value="">All categories</option>
                        <option value="none">Uncategorized</option>
                        {taxonomy.groups.map((g) => (
                          <optgroup key={g.id} label={g.name}>
                            {taxonomy.categories
                              .filter((c) => c.group_id === g.id)
                              .map((c) => (
                                <option key={c.id} value={String(c.id)}>
                                  {c.name}
                                </option>
                              ))}
                          </optgroup>
                        ))}
                      </select>
                      <select
                        value={filterCard}
                        onChange={(e) => setFilterCard(e.target.value)}
                        className={inputCls}
                      >
                        <option value="">All cards</option>
                        {cards.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={filterHidden}
                        onChange={(e) =>
                          setFilterHidden(e.target.value as "exclude" | "include" | "only")
                        }
                        className={inputCls}
                        title="Hidden rows are left out of this list only — totals are unaffected"
                      >
                        <option value="exclude">Hide hidden{hiddenCount > 0 ? ` (${hiddenCount})` : ""}</option>
                        <option value="include">Show hidden</option>
                        <option value="only">Only hidden</option>
                      </select>
                      <select
                        value={filterKind}
                        onChange={(e) => setFilterKind(e.target.value as "" | "everyday" | "lumpy")}
                        className={inputCls}
                        title="Everyday spending or lumpy spending (trips, annual fees, one-offs)"
                      >
                        <option value="">Everyday and lumpy</option>
                        <option value="everyday">Everyday only</option>
                        <option value="lumpy">Lumpy only</option>
                      </select>
                      {(filterTravel || transactions.some((t) => t.in_travel_budget)) && (
                        <label className="flex items-center gap-1.5 text-xs text-faint">
                          <input type="checkbox" checked={filterTravel} onChange={(e) => setFilterTravel(e.target.checked)} />
                          Relationship
                        </label>
                      )}
                      {filterActive && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setTxSearch("");
                              setFilterDate("");
                              setFilterAmount("");
                              setFilterCategory("");
                              setFilterCard("");
                              setFilterHidden("exclude");
                              setFilterKind("");
                              setFilterTravel(false);
                            }}
                            className={linkBtnCls}
                          >
                            clear filters
                          </button>
                          <span className="ml-auto text-xs text-faint tabular-nums">
                            {fmtUSD(filteredTotal)} total
                          </span>
                        </>
                      )}
                    </div>
                    <div className="max-h-96 overflow-y-auto rounded border border-line">
                      <table className="w-full text-sm">
                        <thead className="sticky top-0 bg-surface text-left text-xs text-faint">
                          <tr>
                            <th className="p-2 font-normal">
                              <input
                                type="checkbox"
                                aria-label="Select all shown"
                                checked={allShownSelected}
                                onChange={() =>
                                  setSelectedTx(
                                    allShownSelected
                                      ? new Set()
                                      : new Set(filtered.map((t) => t.id))
                                  )
                                }
                              />
                            </th>
                            <th className="p-2 font-normal">Date</th>
                            <th className="p-2 font-normal">Card</th>
                            <th className="p-2 font-normal">Description</th>
                            <th className="p-2 text-right font-normal">Amount</th>
                            <th className="p-2 font-normal">Category</th>
                            <th
                              className="p-2 font-normal"
                              title="Refund or card benefit credit (and charge or credit reversal)"
                            >
                              Type
                            </th>
                            <th
                              className="p-2 font-normal"
                              title="Everyday spending, or lumpy: trips, annual fees and other one-offs kept apart on the dashboard"
                            >
                              Kind
                            </th>
                            <th className="p-2 font-normal"></th>
                          </tr>
                        </thead>
                        <tbody>
                          {filtered.length === 0 ? (
                            <tr>
                              <td colSpan={9} className="p-4 text-center text-sm text-faint">
                                No transactions match those filters.
                                {hiddenMatches > 0 &&
                                  ` ${hiddenMatches} hidden ${hiddenMatches === 1 ? "one does" : "ones do"}: choose "Show hidden" to see ${hiddenMatches === 1 ? "it" : "them"}.`}
                              </td>
                            </tr>
                          ) : (
                            monthGroups.map((g) => {
                              const ids = g.rows.map((t) => t.id);
                              const allSelected = ids.every((id) => selectedTx.has(id));
                              const collapsed = collapsedMonths.has(g.month);
                              return (
                            <Fragment key={g.month}>
                              <tr className="border-t border-line bg-canvas/60">
                                <td className="p-2">
                                  <input
                                    type="checkbox"
                                    aria-label={`Select all of ${monthName(g.month)}`}
                                    checked={allSelected}
                                    onChange={() => setMonthSelected(ids, !allSelected)}
                                  />
                                </td>
                                <td colSpan={8} className="p-2">
                                  <button
                                    type="button"
                                    onClick={() => toggleMonthCollapsed(g.month)}
                                    aria-expanded={!collapsed}
                                    className="flex w-full items-center gap-2 text-left text-xs text-subtle transition-colors hover:text-prose"
                                  >
                                    <span className="text-faint">{collapsed ? "▸" : "▾"}</span>
                                    <span className="font-medium">{monthName(g.month)}</span>
                                    <span className="text-faint">
                                      {g.rows.length} row{g.rows.length === 1 ? "" : "s"}
                                    </span>
                                    <span className="ml-auto tabular-nums text-faint">
                                      {fmtUSD(g.total)}
                                    </span>
                                  </button>
                                </td>
                              </tr>
                              {!collapsed &&
                            g.rows.map((t) => (
                      <tr
                        key={t.id}
                        className={`border-t border-line ${t.hidden ? "opacity-45" : ""}`}
                      >
                        <td className="p-2">
                          <input
                            type="checkbox"
                            aria-label={`Select ${t.description}`}
                            checked={selectedTx.has(t.id)}
                            onChange={() => toggleTxSelected(t.id)}
                          />
                        </td>
                        <td className="p-2 tabular-nums text-subtle">{t.date}</td>
                        <td className="p-2 text-faint">{cardName(t.card_id)}</td>
                        <td
                          className="max-w-[240px] truncate p-2 text-subtle"
                          title={t.description}
                        >
                          {t.in_travel_budget && (
                            <button
                              type="button"
                              onClick={() => unflagTravel(t)}
                              title="Relationship spending: also in the travel budget. Click to remove this flag."
                              aria-label={`${t.description} is relationship spending; remove flag`}
                              className="mr-2 rounded border border-accent-dim bg-accent-dim/30 px-1.5 py-0.5 text-[11px] text-prose hover:border-accent"
                            >
                              relationship
                            </button>
                          )}
                          {t.description}
                          {t.hidden && (
                            <span className="ml-2 text-xs text-faint">hidden</span>
                          )}
                        </td>
                        <td
                          className={`p-2 text-right tabular-nums ${
                            t.amount < 0 ? "text-green-400" : "text-prose"
                          }`}
                        >
                          {fmtUSD(t.amount)}
                        </td>
                        <td className="p-2">
                          <CategorySelect
                            value={t.category_id}
                            onChange={(id) => setTxCategory(t.id, id)}
                            taxonomy={taxonomy}
                            ariaLabel={`Category for ${t.description}`}
                            className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent"
                          />
                        </td>
                        <td className="p-2">
                          <div className="flex items-center gap-2">
                            {/* Asked outright: a merchant refund nets against
                                its category; a card credit (or the issuer
                                clawing one back) goes under Card credits. */}
                            <select
                              aria-label={`What ${t.description} is`}
                              title={
                                t.amount < 0
                                  ? "Refund: money back from the merchant, nets against its category. Card credit: a card benefit or points redemption."
                                  : "Charge: ordinary spending. Credit reversal: the issuer taking back a card credit."
                              }
                              value={t.is_card_credit ? "credit" : "plain"}
                              onChange={(e) => setTxCardCredit(t, e.target.value === "credit")}
                              className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent"
                            >
                              <option value="plain">{t.amount < 0 ? "Refund" : "Charge"}</option>
                              <option value="credit">{t.amount < 0 ? "Card credit" : "Credit reversal"}</option>
                            </select>
                            {t.is_card_credit && (
                              <select
                                aria-label={`Benefit for ${t.description}`}
                                value={t.benefit_id ?? ""}
                                onChange={(e) =>
                                  setTxBenefit(
                                    t.id,
                                    e.target.value === "" ? null : Number(e.target.value)
                                  )
                                }
                                className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent"
                              >
                                <option value="">unassigned</option>
                                {benefits
                                  .filter((b) => b.card_id === t.card_id && (!b.off_statement || b.id === t.benefit_id))
                                  .map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {b.name}
                                    </option>
                                  ))}
                              </select>
                            )}
                          </div>
                        </td>
                        <td className="p-2">
                          <select
                            aria-label={`Kind of spending for ${t.description}`}
                            value={t.lumpy ? "lumpy" : "everyday"}
                            onChange={(e) => setTxLumpy([t.id], e.target.value === "lumpy")}
                            className={`rounded border bg-canvas px-1.5 py-1 text-xs outline-none focus:border-accent ${
                              t.lumpy ? "border-[#c98500] text-[#e0a84a]" : "border-line text-prose"
                            }`}
                          >
                            <option value="everyday">Everyday</option>
                            <option value="lumpy">Lumpy</option>
                          </select>
                        </td>
                        <td className="p-2">
                          <button onClick={() => removeTx(t.id)} className={delBtnCls}>
                            delete
                          </button>
                        </td>
                      </tr>
                            ))}
                            </Fragment>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={selectedShown.length === 0}
                        onClick={() =>
                          setSelectedTxHidden(
                            selectedShown.map((t) => t.id),
                            true
                          )
                        }
                        className={`${ghostBtnCls} disabled:opacity-40`}
                      >
                        Hide selected ({selectedShown.length})
                      </button>
                      <button
                        type="button"
                        disabled={selectedShown.every((t) => !t.hidden)}
                        onClick={() =>
                          setSelectedTxHidden(
                            selectedShown.map((t) => t.id),
                            false
                          )
                        }
                        className={`${ghostBtnCls} disabled:opacity-40`}
                      >
                        Unhide selected
                      </button>
                      <button
                        type="button"
                        disabled={selectedShown.every((t) => t.lumpy)}
                        onClick={() => setTxLumpy(selectedShown.map((t) => t.id), true)}
                        className={`${ghostBtnCls} disabled:opacity-40`}
                      >
                        Mark lumpy
                      </button>
                      <button
                        type="button"
                        disabled={selectedShown.every((t) => !t.lumpy)}
                        onClick={() => setTxLumpy(selectedShown.map((t) => t.id), false)}
                        className={`${ghostBtnCls} disabled:opacity-40`}
                      >
                        Mark everyday
                      </button>
                      <button
                        type="button"
                        disabled={selectedShown.length === 0}
                        onClick={() =>
                          removeSelectedTx(selectedShown.map((t) => t.id))
                        }
                        className="rounded-md border border-line px-3 py-1.5 text-sm text-subtle transition-colors hover:border-red-400 hover:text-red-400 disabled:opacity-40 disabled:hover:border-line disabled:hover:text-subtle"
                      >
                        Delete selected ({selectedShown.length})
                      </button>
                      {selectedShown.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedTx(new Set())}
                          className={linkBtnCls}
                        >
                          clear selection
                        </button>
                      )}
                      <span className="ml-auto text-xs text-faint">
                        {selectedShown.length} of {filtered.length} selected
                      </span>
                    </div>

                    <div className="flex flex-col gap-2 rounded-md border border-red-900/60 p-3">
                      <button
                        type="button"
                        onClick={() => setShowWipe((v) => !v)}
                        className="self-start text-xs text-faint transition-colors hover:text-red-400"
                      >
                        {showWipe ? "▾" : "▸"} Danger zone
                      </button>
                      {showWipe && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs text-subtle">
                            Delete all {transactions.length} transactions — type
                            DELETE to confirm:
                          </span>
                          <input
                            value={wipeConfirm}
                            onChange={(e) => setWipeConfirm(e.target.value)}
                            placeholder="DELETE"
                            className={`${inputCls} w-28`}
                          />
                          <button
                            type="button"
                            disabled={wipeConfirm !== "DELETE"}
                            onClick={wipeAllTx}
                            className="rounded-md border border-red-900 px-3 py-1.5 text-sm text-red-400 transition-opacity hover:opacity-80 disabled:opacity-40"
                          >
                            Delete all
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </SectionBox>
            );
          })()}

          <LumpyReview
            cards={cards}
            rev={rev}
            note={note}
            onChanged={() => {
              reloadTx();
              touch();
            }}
          />

          <SectionBox title="Monthly card totals" extra={<span className="text-xs text-faint">for a card without a statement</span>}>
            <button
              type="button"
              onClick={() => setShowManual((v) => !v)}
              className="self-start text-sm text-faint transition-colors hover:text-subtle"
            >
              {showManual ? "▾" : "▸"} Enter a monthly total by hand (no statement)
            </button>
            {showManual && (
              <>
                <form onSubmit={logPayment} className="flex flex-wrap items-end gap-2">
                  <Field label="Card">
                    <select
                      required
                      value={pay.card_id}
                      onChange={(e) => setPay({ ...pay, card_id: e.target.value })}
                      className={inputCls}
                    >
                      <option value="">Select card</option>
                      {cards.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Month">
                    <input
                      required
                      type="month"
                      value={pay.month}
                      onChange={(e) => setPay({ ...pay, month: e.target.value })}
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Amount spent">
                    <input
                      required
                      type="number"
                      step="0.01"
                      min="0"
                      value={pay.amount}
                      onChange={(e) => setPay({ ...pay, amount: e.target.value })}
                      className={`${inputCls} w-32`}
                    />
                  </Field>
                  <button className={btnCls}>Save</button>
                </form>
                <p className="text-xs text-faint">
                  A whole-month total for a card, used when you haven&apos;t imported
                  a statement for that card+month (imported transactions take
                  precedence). Uncategorized.
                </p>
                <ul>
                  {payments.map((p) => (
                    <Row key={p.id}>
                      <span className="text-prose">{cardName(p.card_id)}</span>
                      <span className="text-xs text-faint">{p.month}</span>
                      <span className="ml-auto tabular-nums text-subtle">
                        {fmtUSD(p.amount)}
                      </span>
                      <button onClick={() => removePayment(p.id)} className={delBtnCls}>
                        delete
                      </button>
                    </Row>
                  ))}
                </ul>
              </>
            )}
          </SectionBox>
        </>
      )}
    </div>
  );
}

// ---------- Categories (labels, merchant rules, budgets, re-sort) ----------

type ResortReport = {
  total_transactions: number;
  changes: number;
  categories: {
    category_id: number | null;
    name: string;
    group: string | null;
    count: number;
    total: number;
    top_merchants: { name: string; total: number; count: number }[];
  }[];
  subscriptions: { name: string; amount: number; count: number }[];
  change_list: {
    id: number;
    date: string;
    description: string;
    amount: number;
    merchant: string;
    from: string;
    to: string;
    reason: string;
  }[];
};

/** Proposed moves of one merchant between the same two categories. */
type ResortGroup = { key: string; merchant: string; from: string; to: string; rows: ResortReport["change_list"] };

function groupResortChanges(list: ResortReport["change_list"]): ResortGroup[] {
  const groups = new Map<string, ResortGroup>();
  for (const c of list) {
    const key = `${c.merchant}|${c.from}|${c.to}`;
    const g = groups.get(key) ?? { key, merchant: c.merchant, from: c.from, to: c.to, rows: [] };
    g.rows.push(c);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.merchant.localeCompare(b.merchant));
}

/**
 * The re-sort's proposed moves, one line per merchant and move, each with a
 * checkbox; open a line to leave single transactions out.
 */
function ResortChanges({
  groups,
  excluded,
  setExcluded,
}: {
  groups: ResortGroup[];
  excluded: Set<number>;
  setExcluded: (next: Set<number>) => void;
}) {
  const set = (ids: number[], include: boolean) => {
    const next = new Set(excluded);
    for (const id of ids) {
      if (include) next.delete(id);
      else next.add(id);
    }
    setExcluded(next);
  };
  const all = groups.flatMap((g) => g.rows.map((r) => r.id));
  return (
    <div className="rounded border border-line text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line p-2 text-xs text-faint">
        <span>
          Changes · untick any to keep its current category (it won&apos;t be offered again; you
          can still change it under Spending)
        </span>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={() => set(all, true)} className="hover:text-subtle">
            tick all
          </button>
          <button type="button" onClick={() => set(all, false)} className="hover:text-subtle">
            untick all
          </button>
        </span>
      </div>
      <ul className="max-h-96 overflow-y-auto">
        {groups.map((g) => {
          const ids = g.rows.map((r) => r.id);
          const on = ids.filter((id) => !excluded.has(id)).length;
          const total = g.rows.reduce((sum, r) => sum + r.amount, 0);
          return (
            <li key={g.key} className="border-t border-line first:border-t-0">
              <details>
                <summary className="flex cursor-pointer list-none items-center gap-2 p-2">
                  <input
                    type="checkbox"
                    aria-label={`Apply ${g.merchant}: ${g.from} to ${g.to}`}
                    checked={on === ids.length}
                    ref={(el) => {
                      if (el) el.indeterminate = on > 0 && on < ids.length;
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => set(ids, on < ids.length)}
                  />
                  <span className={on === 0 ? "text-faint line-through" : "text-prose"}>{g.merchant}</span>
                  <span className="text-xs text-faint">
                    {g.from} → <span className="text-subtle">{g.to}</span>
                  </span>
                  <span className="ml-auto text-xs tabular-nums text-faint">
                    {g.rows.length > 1 ? `${on === ids.length ? "" : `${on} of `}${g.rows.length} · ` : ""}
                    {fmtUSD(total)}
                  </span>
                </summary>
                <ul className="pb-1 pl-8 pr-2">
                  {g.rows.map((r) => (
                    <li key={r.id} className="flex items-center gap-2 py-0.5 text-xs">
                      <input
                        type="checkbox"
                        aria-label={`Apply ${r.description} on ${r.date}`}
                        checked={!excluded.has(r.id)}
                        onChange={() => set([r.id], excluded.has(r.id))}
                      />
                      <span className="tabular-nums text-faint">{r.date}</span>
                      <span className="truncate text-subtle">{r.description}</span>
                      <span className="text-faint">({r.reason})</span>
                      <span className="ml-auto tabular-nums text-subtle">{fmtUSD(r.amount)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Everything about how spending is labelled: rename / add / move / delete
 * groups and categories, the merchant rules you've taught, budgets, and the
 * reviewed re-sort that applies all of it to past transactions.
 */
type LumpyItem = {
  id: number;
  card_id: number;
  date: string;
  description: string;
  amount: number;
  category: string;
  lumpy: boolean;
  by_you: boolean;
  over: boolean;
};
type LumpyData = { threshold: number | null; items: LumpyItem[] };
const LUMPY_OPEN_KEY = "manage.lumpy.open";

/**
 * Every transaction counted as lumpy, to check: the ones the threshold
 * flagged (keep them or send them back to everyday), the ones you marked,
 * and the big ones you've set to everyday.
 */
function LumpyReview({
  cards,
  rev,
  note,
  onChanged,
}: {
  cards: CreditCard[];
  rev: number;
  note: Note;
  onChanged: () => void;
}) {
  const [data, setData] = useState<LumpyData | null>(null);
  const [showEveryday, setShowEveryday] = useState(false);
  // Minimized or not, remembered on this Mac between visits. Nothing renders
  // before the list loads in the browser, so the server's guess never shows.
  const [open, setOpen] = useState(() =>
    typeof window === "undefined" ? true : localStorage.getItem(LUMPY_OPEN_KEY) !== "0"
  );
  function toggleOpen() {
    setOpen((o) => {
      localStorage.setItem(LUMPY_OPEN_KEY, o ? "0" : "1");
      return !o;
    });
  }
  useEffect(() => {
    api<LumpyData>("/api/finance/lumpy")
      .then(setData)
      .catch(() => setData(null));
  }, [rev]);
  if (!data) return null;

  const cardName = new Map(cards.map((c) => [c.id, c.name]));
  const flagged = data.items.filter((i) => i.lumpy && !i.by_you);
  const confirmed = data.items.filter((i) => i.lumpy && i.by_you);
  const everyday = data.items.filter((i) => !i.lumpy);
  const total = [...flagged, ...confirmed].reduce((s, i) => s + i.amount, 0);
  const thr = data.threshold;

  async function mark(ids: number[], lumpy: boolean | null, ok: string) {
    if (!ids.length) return;
    try {
      await api("/api/finance/transactions", { method: "PATCH", body: JSON.stringify({ ids, lumpy }) });
      note("ok", ok);
      onChanged();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Update failed");
    }
  }
  async function saveThreshold(v: number | null) {
    try {
      setData(await api<LumpyData>("/api/finance/lumpy", { method: "PUT", body: JSON.stringify({ threshold: v }) }));
      note("ok", v == null ? "Lumpy threshold off: only rows you mark count." : `Charges of ${fmtUSD(v, 0)} or more now count as lumpy.`);
      onChanged();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Could not save the threshold");
    }
  }

  const item = (i: LumpyItem, actions: React.ReactNode, tag: string) => (
    <li key={i.id} className="flex flex-col gap-0.5 border-t border-line py-2 text-sm transition-colors hover:bg-lift/30">
      <span className="flex items-baseline gap-3">
        <span className="shrink-0 tabular-nums text-faint">
          {i.date.slice(5).replace("-", "/")}/{i.date.slice(2, 4)}
        </span>
        <span className="min-w-0 flex-1 truncate text-prose" title={i.description}>
          {i.description}
        </span>
        <span className="shrink-0 tabular-nums text-prose">{fmtUSD(i.amount)}</span>
      </span>
      <span className="flex flex-wrap items-baseline gap-x-3 text-xs text-faint">
        <span className="min-w-0 flex-1">
          {i.category} · {cardName.get(i.card_id) ?? "card"} · {tag}
        </span>
        <span className="flex gap-3">{actions}</span>
      </span>
    </li>
  );
  const why = (i: LumpyItem) => (i.by_you ? (i.over ? "kept by you" : "marked by you") : `over ${fmtUSD(thr ?? 0, 0)}`);

  return (
    <SectionBox
      title="Lumpy spending"
      open={open}
      onToggle={toggleOpen}
      extra={
        <span className="text-xs text-faint">
          {flagged.length + confirmed.length} rows · {fmtUSD(total, 0)}
          {flagged.length ? ` · ${flagged.length} to review` : ""}
        </span>
      }
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-subtle">
        <span>Count charges of</span>
        <BudgetInput
          key={`thr:${thr ?? ""}`}
          label="Lumpy threshold"
          value={thr}
          suffix="or more as lumpy"
          placeholder="off"
          onSave={saveThreshold}
        />
      </div>
      <p className="text-xs text-faint">
        Lumpy spending (trips, annual fees, big one-offs) is shown apart from everyday spending on the dashboard.
        Refunds that big count too; card credits never do. Anything you set by hand stays the way you set it, whatever
        the threshold. Clear the box to turn the threshold off.
      </p>

      {flagged.length > 0 && (
        <div>
          <div className="flex items-baseline gap-3 pb-1">
            <h4 className="text-xs font-medium uppercase tracking-wide text-subtle">To review · {flagged.length}</h4>
            <button
              type="button"
              className={linkBtnCls}
              onClick={() => mark(flagged.map((i) => i.id), true, `Kept ${flagged.length} as lumpy.`)}
            >
              keep all as lumpy
            </button>
          </div>
          <ul>
            {flagged.map((i) =>
              item(
                i,
                <>
                  <button type="button" className={linkBtnCls} onClick={() => mark([i.id], true, "Kept as lumpy.")}>
                    keep
                  </button>
                  <button type="button" className={linkBtnCls} onClick={() => mark([i.id], false, "Moved to everyday.")}>
                    everyday
                  </button>
                </>,
                why(i)
              )
            )}
          </ul>
        </div>
      )}

      {confirmed.length > 0 && (
        <div>
          <h4 className="pb-1 text-xs font-medium uppercase tracking-wide text-subtle">Lumpy · {confirmed.length}</h4>
          <ul>
            {confirmed.map((i) =>
              item(
                i,
                <button type="button" className={linkBtnCls} onClick={() => mark([i.id], false, "Moved to everyday.")}>
                  everyday
                </button>,
                why(i)
              )
            )}
          </ul>
        </div>
      )}

      {flagged.length + confirmed.length === 0 && (
        <p className="py-2 text-sm text-faint">
          Nothing counts as lumpy yet.{" "}
          {thr == null
            ? "Set a threshold above, or mark rows Lumpy in Recent transactions."
            : `No charge is ${fmtUSD(thr, 0)} or more.`}
        </p>
      )}

      {everyday.length > 0 && (
        <div>
          <button type="button" className={linkBtnCls} onClick={() => setShowEveryday((v) => !v)}>
            {showEveryday ? "▾" : "▸"} {everyday.length} over {fmtUSD(thr ?? 0, 0)} you set to everyday
          </button>
          {showEveryday && (
            <ul className="mt-1">
              {everyday.map((i) =>
                item(
                  i,
                  <button type="button" className={linkBtnCls} onClick={() => mark([i.id], true, "Marked lumpy.")}>
                    lumpy
                  </button>,
                  "everyday by you"
                )
              )}
            </ul>
          )}
        </div>
      )}
    </SectionBox>
  );
}

/** A budget amount that saves when you leave the box or press Enter; empty removes it. */
function BudgetInput({
  value,
  label,
  onSave,
  suffix = "/mo",
  placeholder = "none",
}: {
  value: number | null;
  label: string;
  onSave: (v: number | null) => void;
  suffix?: string;
  placeholder?: string;
}) {
  // Null while not being edited: the box shows the saved value.
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value == null ? "" : String(Math.round(value * 100) / 100));
  function commit() {
    if (text == null) return;
    const t = text.trim().replace(/[$,]/g, "");
    setText(null);
    const next = t === "" ? null : Number(t);
    if (next != null && (!Number.isFinite(next) || next < 0)) return;
    if (next === value) return;
    onSave(next);
  }
  return (
    <span className="flex items-center justify-end gap-1 text-xs text-faint">
      $
      <input
        aria-label={label}
        inputMode="decimal"
        placeholder={placeholder}
        value={shown}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setText(null);
        }}
        className="w-24 rounded border border-line bg-canvas px-1.5 py-1 text-right text-sm tabular-nums text-prose outline-none placeholder:text-faint/60 focus:border-accent"
      />
      {suffix}
    </span>
  );
}

type Typical = { months: string[]; byCategory: Record<number, number> };

/**
 * Budgets laid out the way spending is grouped: one for each group
 * (Essentials, Travel) and, under it, one for any category inside it.
 * Each row shows what that line typically costs a month.
 */
function BudgetPlanner({
  taxonomy,
  budgets,
  run,
}: {
  taxonomy: Taxonomy;
  budgets: Budget[];
  run: (action: () => Promise<unknown>, ok?: string) => Promise<void>;
}) {
  const [typical, setTypical] = useState<Typical | null>(null);
  useEffect(() => {
    api<Typical>("/api/finance/budgets/typical")
      .then(setTypical)
      .catch(() => setTypical(null));
  }, [budgets]);

  const groupBudget = (id: number) => budgets.find((b) => b.group_id === id);
  const catBudget = (id: number) => budgets.find((b) => b.category_id === id);
  const typ = (catId: number) => typical?.byCategory[catId] ?? 0;
  const monthNames = (typical?.months ?? []).map((m) =>
    new Date(`${m}-01T00:00:00`).toLocaleDateString("en-US", { month: "short" })
  );

  function save(target: { group_id: number } | { category_id: number }, existing: Budget | undefined, v: number | null) {
    if (v == null) {
      if (!existing) return;
      run(() => api("/api/finance/budgets", { method: "DELETE", body: JSON.stringify({ id: existing.id }) }), "Budget removed.");
      return;
    }
    run(() => api("/api/finance/budgets", { method: "POST", body: JSON.stringify({ ...target, monthly_limit: v }) }), "Budget saved.");
  }

  const setMode = (id: number, budget_mode: BudgetMode) =>
    run(
      () => api(`/api/finance/category-groups/${id}`, { method: "PUT", body: JSON.stringify({ budget_mode }) }),
      budget_mode === "off" ? "Budget turned off." : `Budgeted ${budget_mode}.`
    );

  // A group with category budgets comes back already summed from them.
  const planned = taxonomy.groups.reduce((s, g) => s + (g.budget_mode === "off" ? 0 : (groupBudget(g.id)?.monthly_limit ?? 0)), 0);
  const typicalAll = taxonomy.categories.reduce((s, c) => s + typ(c.id), 0);
  const typLabel = (v: number) => (typical?.months.length ? (Math.abs(v) < 0.5 ? "—" : fmtUSD(v, 0)) : "");

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-faint">
        Set one number for a group, or fill in its categories and the group becomes their total. Changes save when
        you leave the box; clear a box to remove that budget. Choose Off to stop
        budgeting a group; its numbers are kept.
        {typical?.months.length
          ? ` "Typical" is the average of ${monthNames.join(", ")}, your latest complete month${monthNames.length === 1 ? "" : "s"}.`
          : ""}
      </p>
      <div className="grid grid-cols-[1fr_auto_auto] items-center text-sm">
        <span className="px-3 pb-1 text-xs text-faint">Group / category</span>
        <span className="px-3 pb-1 text-right text-xs text-faint">Typical</span>
        <span className="pb-1 text-right text-xs text-faint">Budget</span>
        {taxonomy.groups.map((g) => {
          const cats = taxonomy.categories.filter((c) => c.group_id === g.id);
          const own = groupBudget(g.id);
          const summed = cats.some((c) => catBudget(c.id));
          const blank = cats.filter((c) => !catBudget(c.id)).map((c) => c.name);
          const off = g.budget_mode === "off";
          const groupTypical = cats.reduce((t, c) => t + typ(c.id), 0);
          return (
            <Fragment key={g.id}>
              <span className="mt-2 rounded-l-md border-y border-l border-accent-dim bg-accent-dim/30 px-3 py-2 font-medium text-prose">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {g.name}
                  <select
                    aria-label={`How ${g.name} is budgeted`}
                    value={g.budget_mode}
                    onChange={(e) => setMode(g.id, e.target.value as BudgetMode)}
                    className="rounded border border-line bg-canvas px-1.5 py-0.5 text-xs font-normal text-prose outline-none focus:border-accent"
                  >
                    <option value="monthly">Monthly</option>
                    <option value="off">Off</option>
                  </select>
                </span>
              </span>
              <span className="mt-2 border-y border-accent-dim bg-accent-dim/30 px-3 py-2 text-right tabular-nums text-subtle">
                {typLabel(groupTypical)}
              </span>
              <span className="mt-2 rounded-r-md border-y border-r border-accent-dim bg-accent-dim/30 py-1 pr-2">
                {off ? (
                  <span className="flex justify-end py-1.5 text-xs font-normal text-faint">no budget</span>
                ) : summed ? (
                  <span
                    aria-label={`${g.name} monthly budget, the total of its categories`}
                    className="flex items-center justify-end gap-1 py-1 text-xs text-faint"
                  >
                    <span className="w-24 pr-1.5 text-right text-sm font-medium tabular-nums text-prose">
                      {fmtUSD(own?.monthly_limit ?? 0, 0)}
                    </span>
                    /mo
                  </span>
                ) : (
                  <BudgetInput
                    key={`g${g.id}:${own?.monthly_limit ?? ""}`}
                    label={`${g.name} monthly budget`}
                    value={own?.monthly_limit ?? null}
                    suffix="/mo"
                    onSave={(v) => save({ group_id: g.id }, own, v)}
                  />
                )}
              </span>
              {summed && !off && (
                <span className="col-span-3 px-3 pt-1 text-xs text-faint">
                  Total of its categories.
                  {blank.length
                    ? ` ${blank.join(", ")} ${blank.length === 1 ? "has" : "have"} no budget, so ${blank.length === 1 ? "it counts" : "they count"} as $0.`
                    : ""}{" "}
                  Clear them all to set one number for {g.name} instead.
                </span>
              )}
              {!off && cats.map((c) => {
                const b = catBudget(c.id);
                return (
                  <Fragment key={c.id}>
                    <span className="border-b border-line py-1.5 pl-8 text-subtle">{c.name}</span>
                    <span className="border-b border-line px-3 py-1.5 text-right text-xs tabular-nums text-faint">
                      {typLabel(typ(c.id))}
                    </span>
                    <span className="border-b border-line py-1 pr-2">
                      <BudgetInput
                        key={`c${c.id}:${b?.monthly_limit ?? ""}`}
                        label={`${c.name} monthly budget`}
                        value={b?.monthly_limit ?? null}
                        suffix="/mo"
                        onSave={(v) => save({ category_id: c.id }, b, v)}
                      />
                    </span>
                  </Fragment>
                );
              })}
            </Fragment>
          );
        })}
        <span className="mt-3 border-t border-accent-dim px-3 pt-2 font-medium text-prose">Planned a month</span>
        <span className="mt-3 border-t border-accent-dim px-3 pt-2 text-right tabular-nums text-subtle">
          {typLabel(typicalAll)}
        </span>
        <span className="mt-3 border-t border-accent-dim pt-2 pr-2 text-right tabular-nums text-prose">
          {planned > 0 ? `${fmtUSD(planned, 0)}/mo` : "—"}
        </span>
      </div>
      <p className="text-xs text-faint">Planned adds up the group budgets. Groups with no budget aren&apos;t counted.</p>
    </div>
  );
}

function CategoriesTab({ note, touch }: TabProps) {
  const { taxonomy, reload: reloadTax } = useTaxonomy();
  const { items: rules, reload: reloadRules } = useList<MerchantRule>("/api/finance/merchant-rules");
  const { items: budgets, reload: reloadBudgets } = useList<Budget>("/api/finance/budgets");
  const [report, setReport] = useState<ResortReport | null>(null);
  // Transactions unticked in the preview: they keep their current category.
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [newCat, setNewCat] = useState<Record<number, string>>({});
  const [newGroup, setNewGroup] = useState("");
  const [deleting, setDeleting] = useState<{ id: number; moveTo: number | null } | null>(null);
  const [ruleSearch, setRuleSearch] = useState("");

  function refreshAll() {
    reloadTax();
    reloadRules();
    reloadBudgets();
    touch();
  }

  async function run(action: () => Promise<unknown>, ok?: string) {
    try {
      await action();
      if (ok) note("ok", ok);
      refreshAll();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Failed");
      refreshAll();
    }
  }

  async function preview() {
    setBusy(true);
    try {
      setReport(await api<ResortReport>("/api/finance/categories/resort"));
      setExcluded(new Set());
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  }

  async function applyResort() {
    if (!report) return;
    const ticked = report.changes - excluded.size;
    if (
      !confirm(
        `Re-sort ${ticked} transaction${ticked === 1 ? "" : "s"}?` +
          (excluded.size ? ` The ${excluded.size} you unticked keep their category.` : "") +
          " Your database is backed up first."
      )
    )
      return;
    setBusy(true);
    try {
      const r = await api<{ changed: number; kept: number; backup: string | null }>(
        "/api/finance/categories/resort",
        { method: "POST", body: JSON.stringify({ exclude: [...excluded] }) }
      );
      note(
        "ok",
        `Re-sorted ${r.changed} transactions${r.kept ? `, kept ${r.kept} as they were` : ""}.${
          r.backup ? ` Backup saved to ${r.backup}` : ""
        }`
      );
      setExcluded(new Set());
      setReport(null);
      refreshAll();
    } catch (err) {
      note("err", err instanceof Error ? err.message : "Re-sort failed");
    } finally {
      setBusy(false);
    }
  }

  const rename = (kind: "group" | "category", id: number, name: string) =>
    run(() =>
      api(kind === "group" ? `/api/finance/category-groups/${id}` : `/api/finance/categories/${id}`, {
        method: "PUT",
        body: JSON.stringify({ name }),
      })
    );

  const shownRules = rules.filter(
    (r) => !ruleSearch.trim() || r.match_key.includes(ruleSearch.trim().toLowerCase())
  );

  return (
    <div className="flex flex-col gap-8">
      {/* Re-sort */}
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-subtle">Sort past transactions</h3>
        <p className="text-xs text-faint">
          New statements are sorted as they&apos;re imported. This applies the current labels and
          rules to everything already imported: categories you picked by hand stay put, then
          your merchant rules, the keyword rules and the card issuer&apos;s label decide, card
          benefit credits and their reversals move to Card credits, and monthly repeat charges
          become Subscriptions. Preview first; nothing changes until you
          apply, and the database is backed up before it does.
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={preview} disabled={busy} className={ghostBtnCls}>
            {report ? "Refresh preview" : "Preview re-sort"}
          </button>
          {report && (
            <>
              <button
                type="button"
                onClick={applyResort}
                disabled={busy || report.changes - excluded.size === 0}
                className={btnCls}
              >
                Apply ({report.changes - excluded.size}
                {excluded.size ? ` of ${report.changes}` : ""}{" "}
                {report.changes === 1 ? "change" : "changes"})
              </button>
              <button type="button" onClick={() => setReport(null)} className={ghostBtnCls}>
                Cancel
              </button>
            </>
          )}
        </div>
        {report && report.change_list.length > 0 && (
          <ResortChanges
            groups={groupResortChanges(report.change_list)}
            excluded={excluded}
            setExcluded={setExcluded}
          />
        )}
        {report && (
          <div className="overflow-x-auto rounded border border-line">
            <p className="border-b border-line p-2 text-xs text-faint">
              Where everything lands with every change applied:
            </p>
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-faint">
                <tr>
                  <th className="p-2 font-normal">Category</th>
                  <th className="p-2 text-right font-normal">Transactions</th>
                  <th className="p-2 text-right font-normal">Net total</th>
                  <th className="p-2 font-normal">Top merchants</th>
                </tr>
              </thead>
              <tbody>
                {report.categories.map((c) => (
                  <tr key={c.category_id ?? "none"} className="border-t border-line align-top">
                    <td className={`p-2 ${c.category_id == null ? "text-[#e6a23c]" : "text-prose"}`}>
                      {c.group && <span className="text-xs text-faint">{c.group} › </span>}
                      {c.name}
                    </td>
                    <td className="p-2 text-right tabular-nums text-subtle">{c.count}</td>
                    <td className="p-2 text-right tabular-nums text-prose">{fmtUSD(c.total)}</td>
                    <td className="p-2 text-xs text-faint">
                      {c.top_merchants.map((m) => `${m.name} ${fmtUSD(m.total, 0)}`).join(" · ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {report.subscriptions.length > 0 && (
              <p className="border-t border-line p-2 text-xs text-faint">
                Monthly charges found:{" "}
                {report.subscriptions.map((s) => `${s.name} ${fmtUSD(s.amount)}`).join(" · ")}
              </p>
            )}
            <p className="border-t border-line p-2 text-xs text-faint">
              Something in the wrong place? Fix one of its transactions under Spending (that teaches
              its merchant), or add a rule below, then refresh the preview.
            </p>
          </div>
        )}
      </div>

      {/* Groups & categories */}
      <div className="flex flex-col gap-4">
        <h3 className="text-sm font-medium text-subtle">Groups &amp; categories</h3>
        <p className="text-xs text-faint">
          Rename anything — click a name and type. Built-in categories keep their keyword rules
          when renamed.
        </p>
        {taxonomy.groups.map((g) => {
          const cats = taxonomy.categories.filter((c) => c.group_id === g.id);
          return (
            <div key={g.id} className="rounded-lg border border-line p-3">
              <div className="flex items-center gap-2">
                <input
                  key={g.name}
                  defaultValue={g.name}
                  aria-label="Group name"
                  onBlur={(e) => {
                    const next = e.target.value.trim();
                    if (next && next !== g.name) rename("group", g.id, next);
                  }}
                  className="w-48 rounded border border-transparent bg-transparent px-1.5 py-1 text-sm font-medium text-prose outline-none hover:border-line focus:border-accent"
                />
                <span className="text-xs text-faint">group</span>
                {cats.length === 0 && (
                  <button
                    type="button"
                    onClick={() => run(() => api(`/api/finance/category-groups/${g.id}`, { method: "DELETE" }))}
                    className={`ml-auto ${delBtnCls}`}
                  >
                    delete group
                  </button>
                )}
              </div>
              <ul className="mt-2">
                {cats.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-2 border-t border-line py-1.5 pl-4 text-sm">
                    <input
                      key={c.name}
                      defaultValue={c.name}
                      aria-label="Category name"
                      onBlur={(e) => {
                        const next = e.target.value.trim();
                        if (next && next !== c.name) rename("category", c.id, next);
                      }}
                      className="w-48 rounded border border-transparent bg-transparent px-1.5 py-1 text-sm text-subtle outline-none hover:border-line focus:border-accent"
                    />
                    <select
                      aria-label={`Group for ${c.name}`}
                      value={c.group_id}
                      onChange={(e) =>
                        run(() =>
                          api(`/api/finance/categories/${c.id}`, {
                            method: "PUT",
                            body: JSON.stringify({ group_id: Number(e.target.value) }),
                          })
                        )
                      }
                      className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-faint outline-none focus:border-accent"
                    >
                      {taxonomy.groups.map((o) => (
                        <option key={o.id} value={o.id}>
                          in {o.name}
                        </option>
                      ))}
                    </select>
                    <span className="ml-auto" />
                    {deleting?.id === c.id ? (
                      <span className="flex items-center gap-1.5 text-xs text-faint">
                        move its transactions to
                        <CategorySelect
                          value={deleting.moveTo}
                          onChange={(id) => setDeleting({ id: c.id, moveTo: id })}
                          taxonomy={{ ...taxonomy, categories: taxonomy.categories.filter((o) => o.id !== c.id) }}
                          className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const moveTo = deleting.moveTo;
                            setDeleting(null);
                            run(
                              () =>
                                api(`/api/finance/categories/${c.id}`, {
                                  method: "DELETE",
                                  body: JSON.stringify({ move_to: moveTo }),
                                }),
                              `Deleted "${c.name}".`
                            );
                          }}
                          className="text-red-400 hover:text-red-300"
                        >
                          delete
                        </button>
                        <button type="button" onClick={() => setDeleting(null)} className={linkBtnCls}>
                          cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setDeleting({ id: c.id, moveTo: null })}
                        className={delBtnCls}
                      >
                        delete
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = (newCat[g.id] ?? "").trim();
                  if (!name) return;
                  setNewCat({ ...newCat, [g.id]: "" });
                  run(() =>
                    api("/api/finance/categories", {
                      method: "POST",
                      body: JSON.stringify({ name, group_id: g.id }),
                    })
                  );
                }}
                className="mt-2 flex items-center gap-2 pl-4"
              >
                <input
                  placeholder={`New category in ${g.name}`}
                  value={newCat[g.id] ?? ""}
                  onChange={(e) => setNewCat({ ...newCat, [g.id]: e.target.value })}
                  className={`${inputCls} w-56 py-1 text-xs`}
                />
                <button className={ghostBtnCls} disabled={!(newCat[g.id] ?? "").trim()}>
                  Add
                </button>
              </form>
            </div>
          );
        })}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const name = newGroup.trim();
            if (!name) return;
            setNewGroup("");
            run(() => api("/api/finance/categories", { method: "POST", body: JSON.stringify({ kind: "group", name }) }));
          }}
          className="flex items-center gap-2"
        >
          <input
            placeholder="New group"
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
            className={`${inputCls} w-56`}
          />
          <button className={ghostBtnCls} disabled={!newGroup.trim()}>
            Add group
          </button>
        </form>
      </div>

      {/* Merchant rules */}
      <div className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-subtle">Learned merchants</h3>
        <p className="text-xs text-faint">
          Picking a transaction&apos;s category (under Spending, or in the import preview) teaches a
          rule, so that merchant lands there from then on. Rules beat the issuer&apos;s label and the
          keywords. Widen the match text to cover more variants.
        </p>
        {rules.length > 8 && (
          <input
            type="search"
            placeholder="Search merchants…"
            value={ruleSearch}
            onChange={(e) => setRuleSearch(e.target.value)}
            className={`${inputCls} w-56`}
          />
        )}
        <ul>
          {shownRules.map((r) => (
            <Row key={`${r.id}-${r.match_key}-${r.category_id}`}>
              <input
                defaultValue={r.match_key}
                aria-label="Match text"
                onBlur={(e) => {
                  const next = e.target.value.trim();
                  if (next && next !== r.match_key)
                    run(() =>
                      api(`/api/finance/merchant-rules/${r.id}`, {
                        method: "PUT",
                        body: JSON.stringify({ match_key: next, category_id: r.category_id }),
                      })
                    );
                }}
                className="w-48 rounded border border-line bg-canvas px-1.5 py-1 font-mono text-xs text-prose outline-none focus:border-accent"
              />
              <span className="text-xs text-faint">→</span>
              <CategorySelect
                value={r.category_id}
                onChange={(category_id) =>
                  run(() =>
                    api(`/api/finance/merchant-rules/${r.id}`, {
                      method: "PUT",
                      body: JSON.stringify({ match_key: r.match_key, category_id }),
                    })
                  )
                }
                taxonomy={taxonomy}
                ariaLabel={`Category for ${r.match_key}`}
                className="rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent"
              />
              <span className="ml-auto" />
              <button
                onClick={() => run(() => api(`/api/finance/merchant-rules/${r.id}`, { method: "DELETE" }))}
                className={delBtnCls}
              >
                delete
              </button>
            </Row>
          ))}
          {rules.length === 0 && (
            <p className="py-3 text-sm text-faint">
              No rules yet. Recategorize a transaction under Spending and one appears here.
            </p>
          )}
        </ul>
      </div>

      {/* Budgets */}
      <SectionBox
        title="Budgets"
        extra={<span className="text-xs text-faint">by group, with any category inside it</span>}
      >
        <BudgetPlanner taxonomy={taxonomy} budgets={budgets} run={run} />
      </SectionBox>
    </div>
  );
}
