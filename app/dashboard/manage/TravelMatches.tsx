"use client";

import { useState } from "react";
import type { Charge, TravelMatch, TravelStatus } from "../../../lib/finance/travel";
import { fmtUSD } from "../components/format";

const btnCls =
  "rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50";
const ghostBtnCls =
  "rounded-md border border-line px-3 py-1.5 text-sm text-subtle transition-colors hover:border-accent hover:text-prose disabled:opacity-50";
const selectCls =
  "max-w-full rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent";

const monthLabel = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * A charge is picked for you only when it's the sole candidate and no other
 * expense could claim it; anything less certain is left for you to choose.
 */
export function initialPicks(matches: TravelMatch[]): Record<number, number> {
  const claims = new Map<number, number>();
  for (const m of matches) for (const c of [...m.likely, ...m.earlier]) claims.set(c.id, (claims.get(c.id) ?? 0) + 1);
  return Object.fromEntries(
    matches
      .filter((m) => m.likely.length === 1 && claims.get(m.likely[0].id) === 1)
      .map((m) => [m.expense.id, m.likely[0].id])
  );
}

/** Matches your travel budget expenses to card charges, and flags the ones you confirm. */
export default function TravelMatches({ onApplied, onError }: { onApplied: (n: number) => void; onError: (msg: string) => void }) {
  const [data, setData] = useState<TravelStatus | null>(null);
  const [picks, setPicks] = useState<Record<number, number>>({});
  const [busy, setBusy] = useState(false);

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
    const d = await call<TravelStatus>();
    setData(d);
    setPicks(initialPicks(d.matches));
  }
  const choosePerson = (id: number) =>
    run(async () => {
      await call({ method: "PUT", body: JSON.stringify({ person_id: id }) });
      await load();
    });
  const apply = () =>
    run(async () => {
      const links = Object.entries(picks).map(([e, t]) => ({ expense_id: Number(e), transaction_id: t }));
      await call({ method: "POST", body: JSON.stringify({ links }) });
      onApplied(links.length);
      await load();
    });

  const found = data?.matches.filter((m) => m.likely.length + m.earlier.length > 0) ?? [];
  const missing = data?.matches.filter((m) => m.likely.length + m.earlier.length === 0) ?? [];
  const count = Object.keys(picks).length;
  const usedBy = new Map(Object.entries(picks).map(([e, t]) => [t, Number(e)]));

  const option = (c: Charge, expenseId: number) => (
    <option key={c.id} value={c.id} disabled={usedBy.has(c.id) && usedBy.get(c.id) !== expenseId}>
      {dayLabel(c.date)} · {c.description.slice(0, 40)} · {c.card} · {c.category}
    </option>
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-faint">
        Finds your expenses in the travel budget app that are also on a card statement, by month and exact amount.
        Charges you confirm get a &quot;travel budget&quot; flag; ones logged there as &quot;Dates&quot; also move to your
        Dates category. The travel budget is only read, never changed.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => run(load)} disabled={busy} className={ghostBtnCls}>
          {busy ? "Working…" : data ? "Check again" : "Check travel budget"}
        </button>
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
      {data?.configured && data.person_id != null && data.matches.length === 0 && (
        <p className="text-sm text-faint">
          {data.matched > 0 ? `All ${data.matched} of your expenses are already flagged.` : "No expenses found for this person."}
        </p>
      )}

      {found.length > 0 && (
        <>
          <ul>
            {found.map(({ expense, likely, earlier }) => (
              <li key={expense.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-2 text-sm">
                <span className="w-20 text-xs text-faint">{monthLabel(expense.month)}</span>
                <span className="w-20 text-right tabular-nums text-prose">{fmtUSD(expense.amount)}</span>
                <span className="min-w-0 flex-1 truncate text-subtle">{[expense.category, expense.trip, expense.notes].filter(Boolean).join(" · ")}</span>
                <select
                  aria-label={`Card charge for the ${fmtUSD(expense.amount)} ${expense.category} expense in ${monthLabel(expense.month)}`}
                  value={picks[expense.id] ?? ""}
                  onChange={(e) => {
                    const next = { ...picks };
                    if (e.target.value) next[expense.id] = Number(e.target.value);
                    else delete next[expense.id];
                    setPicks(next);
                  }}
                  className={selectCls}
                >
                  <option value="">{likely.length === 1 && earlier.length === 0 ? "Skip" : `Choose (${likely.length + earlier.length} possible)`}</option>
                  {likely.map((c) => option(c, expense.id))}
                  {earlier.length > 0 && <optgroup label="Charged earlier (booked ahead?)">{earlier.map((c) => option(c, expense.id))}</optgroup>}
                </select>
              </li>
            ))}
          </ul>
          <button type="button" onClick={apply} disabled={busy || count === 0} className={`${btnCls} self-start`}>
            Flag {count} charge{count === 1 ? "" : "s"}
          </button>
        </>
      )}

      {missing.length > 0 && (
        <details className="text-xs text-faint">
          <summary className="cursor-pointer select-none hover:text-subtle">
            {missing.length} expense{missing.length === 1 ? "" : "s"} with no matching card charge
          </summary>
          <p className="mt-1">Paid another way, split, on a statement not imported yet, or logged with a rounded amount.</p>
          <ul className="mt-1">
            {missing.map(({ expense }) => (
              <li key={expense.id}>
                {monthLabel(expense.month)} · {fmtUSD(expense.amount)} · {expense.category}
                {expense.notes ? ` · ${expense.notes}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
