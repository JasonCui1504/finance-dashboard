"use client";

import { useEffect, useState } from "react";
import { PAID_WITH } from "../../../lib/finance/paidWith";
import type { Charge, TravelExpense, TravelMatch, TravelMatched, TravelStatus } from "../../../lib/finance/travel";
import { fmtUSD } from "../components/format";

const ghostBtnCls =
  "rounded-md border border-line px-3 py-1.5 text-sm text-subtle transition-colors hover:border-accent hover:text-prose disabled:opacity-50";
const selectCls =
  "max-w-full rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent disabled:opacity-50";

const monthLabel = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const signed = (n: number) => (n < 0 ? `−${fmtUSD(-n)}` : fmtUSD(n));
const chargeLabel = (c: Charge) => `${dayLabel(c.date)} · ${signed(c.amount)} · ${c.description.slice(0, 40)}`;
const about = (e: TravelExpense) => [e.category, e.trip, e.notes].filter(Boolean).join(" · ");
const isOff = (m: TravelMatched) => Math.abs(m.total - m.expense.amount) >= 0.005;

function ExpenseLabel({ expense }: { expense: TravelExpense }) {
  return (
    <>
      <span className="w-20 text-xs text-faint">{monthLabel(expense.month)}</span>
      <span className="w-20 text-right tabular-nums text-prose">{fmtUSD(expense.amount)}</span>
      <span className="min-w-40 flex-1 truncate text-subtle" title={about(expense)}>
        {about(expense)}
      </span>
    </>
  );
}

/** Ties your travel budget expenses to card charges, or to how else they were paid. */
export default function TravelMatches({ onApplied, onError }: { onApplied: (n: number) => void; onError: (msg: string) => void }) {
  const [data, setData] = useState<TravelStatus | null>(null);
  const [busy, setBusy] = useState(false);

  // Opens on the last check; "Check again" reads the travel budget anew.
  useEffect(() => {
    fetch("/api/finance/travel?cached=1")
      .then((res) => (res.ok ? res.json() : null))
      .then((d: TravelStatus | null) => {
        if (d?.synced_at) setData((now) => now ?? d);
      })
      .catch(() => {});
  }, []);

  async function call<T>(init?: RequestInit): Promise<T> {
    const res = await fetch("/api/finance/travel", { headers: { "Content-Type": "application/json" }, ...init });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status})`);
    return body as T;
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }
  async function load() {
    const d = await call<TravelStatus & { flagged: number }>();
    setData(d);
    onApplied(d.flagged);
  }
  const choosePerson = (id: number) =>
    run(async () => {
      await call({ method: "PUT", body: JSON.stringify({ person_id: id }) });
      await load();
    });
  /** Saves one choice; `flagged` is how many charges it flagged. */
  const save = (method: "POST" | "PATCH" | "DELETE", body: object, flagged = 0) =>
    run(async () => {
      setData(await call<TravelStatus>({ method, body: JSON.stringify(body) }));
      onApplied(flagged);
    });

  // A choice is "paid:<kind>", "tx:<id>" or "pair:<id>:<id>"; blank clears the mark.
  function choose(expense: TravelExpense, value: string) {
    const [kind, a, b] = value.split(":");
    if (kind === "tx") save("POST", { expense_id: expense.id, transaction_id: Number(a) }, 1);
    else if (kind === "pair") save("POST", { expense_id: expense.id, transaction_id: Number(a), extra_id: Number(b) }, 2);
    else save("PATCH", { expense_id: expense.id, paid_with: kind === "paid" ? a : null });
  }

  const possible = (m: TravelMatch) => m.likely.length + m.other.length + m.close.length + m.pairs.length;
  const txOptions = (label: string, list: Charge[]) =>
    list.length > 0 && (
      <optgroup label={label}>
        {list.map((c) => (
          <option key={c.id} value={`tx:${c.id}`}>
            {chargeLabel(c)} · {c.card}
          </option>
        ))}
      </optgroup>
    );
  // The ones that don't add up first.
  const matched = [...(data?.matched ?? [])].sort((a, b) => Number(isOff(b)) - Number(isOff(a)));
  const offCount = matched.filter(isOff).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => run(load)} disabled={busy} className={ghostBtnCls}>
          {busy ? "Working…" : data ? "Check again" : "Check travel budget"}
        </button>
        {data?.synced_at && (
          <span className="text-xs text-faint">
            Last checked{" "}
            {new Date(data.synced_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
          </span>
        )}
        {data?.configured && (
          <label className="flex items-center gap-1.5 text-xs text-faint">
            You are
            <select
              value={data.person_id ?? ""}
              disabled={busy}
              onChange={(e) => e.target.value && choosePerson(Number(e.target.value))}
              className={selectCls}
            >
              <option value="">Pick a person</option>
              {data.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {data && !data.configured && (
        <p className="text-sm text-[#c98500]">
          Not connected yet. Add TRAVEL_DATABASE_URL and TRAVEL_DATABASE_AUTH_TOKEN to .env.local; the README&apos;s
          &quot;Travel budget link&quot; section has the steps.
        </p>
      )}
      {data?.configured && data.person_id != null && data.matches.length + data.matched.length === 0 && (
        <p className="text-sm text-faint">No expenses found for this person.</p>
      )}

      {data && data.matches.length > 0 && (
        <div>
          <p className="mb-1 text-xs text-subtle">No card charge ({data.matches.length})</p>
          <ul>
            {data.matches.map((m) => (
              <li key={m.expense.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-2 text-sm">
                <ExpenseLabel expense={m.expense} />
                <select
                  aria-label={`How the ${fmtUSD(m.expense.amount)} ${m.expense.category} expense in ${monthLabel(m.expense.month)} was paid`}
                  value={m.expense.paid_with ? `paid:${m.expense.paid_with}` : ""}
                  disabled={busy}
                  onChange={(e) => choose(m.expense, e.target.value)}
                  className={`${selectCls} w-72`}
                >
                  <option value="">
                    {m.expense.paid_with
                      ? "Not marked"
                      : `How was it paid?${possible(m) > 0 ? ` (${possible(m)} possible ${possible(m) === 1 ? "charge" : "charges"})` : ""}`}
                  </option>
                  <option value="paid:pending">Pending payment (not charged yet)</option>
                  <optgroup label="Not on a card">
                    {PAID_WITH.filter((p) => p.key !== "pending").map((p) => (
                      <option key={p.key} value={`paid:${p.key}`}>
                        {p.label}
                      </option>
                    ))}
                  </optgroup>
                  {txOptions("Same amount, that month", m.likely)}
                  {txOptions("Same amount, another month", m.other)}
                  {m.pairs.length > 0 && (
                    <optgroup label="Two that add up to it">
                      {m.pairs.map(({ main, extra }) => (
                        <option key={`${main.id}-${extra.id}`} value={`pair:${main.id}:${extra.id}`}>
                          {fmtUSD(main.amount)} {extra.amount < 0 ? "−" : "+"} {fmtUSD(Math.abs(extra.amount))} · {dayLabel(main.date)} ·{" "}
                          {main.description.slice(0, 30)}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {txOptions("Close amount", m.close)}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}

      {matched.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer select-none text-xs text-subtle hover:text-prose">
            Matched to a card ({matched.length}){offCount > 0 ? ` · ${offCount} with a different amount` : ""} · open to add a refund or
            second charge
          </summary>
          <ul className="mt-1">
            {matched.map((m) => (
              <li key={m.expense.id} className="border-t border-line py-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <ExpenseLabel expense={m.expense} />
                  <span className={`text-xs tabular-nums ${isOff(m) ? "text-[#c98500]" : "text-faint"}`}>
                    {isOff(m)
                      ? `${signed(m.total)} on card, ${fmtUSD(Math.abs(m.total - m.expense.amount))} ${m.total > m.expense.amount ? "more" : "less"} than logged`
                      : "✓ adds up"}
                  </span>
                </div>
                <ul className="mt-1 flex flex-col gap-1 pl-3 text-xs text-faint">
                  {[m.main, ...m.extras].map((c) => (
                    <li key={c.id}>
                      {chargeLabel(c)} · {c.card}{" "}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => save("DELETE", { transaction_id: c.id })}
                        aria-label={`Remove ${chargeLabel(c)} from this expense`}
                        className="text-faint hover:text-red-400"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                  {m.suggestions.length > 0 && (
                    <li>
                      <select
                        aria-label={`Add a refund or another charge to the ${fmtUSD(m.expense.amount)} ${m.expense.category} expense`}
                        value=""
                        disabled={busy}
                        onChange={(e) => e.target.value && save("POST", { expense_id: m.expense.id, extra_id: Number(e.target.value) }, 1)}
                        className={`${selectCls} w-72`}
                      >
                        <option value="">+ Add a refund or another charge</option>
                        {m.suggestions.map((c) => (
                          <option key={c.id} value={c.id}>
                            {chargeLabel(c)}
                          </option>
                        ))}
                      </select>
                    </li>
                  )}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
