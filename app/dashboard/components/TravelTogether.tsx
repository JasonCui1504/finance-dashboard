"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TravelExpense, TravelTogether as Data } from "../../../lib/finance/travel";
import { SLOTS } from "./CategoryDonut";
import { fmtUSD } from "./format";

const NO_TRIP = "Not tied to a trip";
const monthLabel = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

type Line = { key: string; name: string; total: number; byPerson: Map<number, number> };

function linesBy(expenses: TravelExpense[], keyOf: (e: TravelExpense) => string): Line[] {
  const out = new Map<string, Line>();
  for (const e of expenses) {
    const key = keyOf(e);
    const l = out.get(key) ?? out.set(key, { key, name: key, total: 0, byPerson: new Map() }).get(key)!;
    l.total += e.amount;
    l.byPerson.set(e.person_id, (l.byPerson.get(e.person_id) ?? 0) + e.amount);
  }
  return [...out.values()].sort((a, b) => b.total - a.total);
}

/** One line per trip, category or month, its bar split by who paid. */
function Breakdown({
  title,
  unit,
  lines,
  people,
  colors,
}: {
  title: string;
  /** One and many: ["trip", "trips"]. */
  unit: [string, string];
  lines: Line[];
  people: Data["people"];
  colors: Map<number, string>;
}) {
  const max = Math.max(...lines.map((l) => l.total), 1);
  return (
    <section className="overflow-hidden rounded-lg border border-line">
      <header className="flex items-baseline justify-between gap-2 border-b border-line bg-lift/60 px-4 py-2.5">
        <h3 className="text-sm font-semibold text-prose">{title}</h3>
        <span className="text-xs text-faint">
          {lines.length} {lines.length === 1 ? unit[0] : unit[1]}
        </span>
      </header>
      <ul className="flex flex-col gap-3 p-4">
        {lines.map((l) => (
          <li key={l.key}>
            <div className="flex items-baseline gap-2 text-sm">
              <span className="min-w-0 truncate text-subtle">{l.name}</span>
              <span className="ml-auto tabular-nums text-prose">{fmtUSD(l.total)}</span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-canvas" aria-hidden>
              <div className="flex h-full gap-px" style={{ width: `${Math.max(0, (l.total / max) * 100)}%` }}>
                {people.map((p) => {
                  const v = l.byPerson.get(p.id) ?? 0;
                  return v > 0 ? <div key={p.id} style={{ flexGrow: v, flexBasis: 0, background: colors.get(p.id) }} /> : null;
                })}
              </div>
            </div>
            {people.length > 1 && (
              <p className="mt-0.5 text-[11px] tabular-nums text-faint">
                {people
                  .filter((p) => Math.abs(l.byPerson.get(p.id) ?? 0) >= 0.005)
                  .map((p) => `${p.name} ${fmtUSD(l.byPerson.get(p.id)!)}`)
                  .join(" · ")}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the two of you spent together, from the shared travel budget app. */
export default function TravelTogether({ data }: { data: Data }) {
  const router = useRouter();
  const [year, setYear] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function update() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/finance/travel");
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Update failed");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusy(false);
    }
  }

  if (!data.configured && !data.synced_at) {
    return (
      <p className="text-sm text-faint">
        Not connected to the travel budget yet. The README&apos;s &quot;Travel budget link&quot; section has the setup steps.
      </p>
    );
  }

  const years = [...new Set(data.expenses.map((e) => e.month.slice(0, 4)))].sort().reverse();
  const shown = year === "all" ? data.expenses : data.expenses.filter((e) => e.month.startsWith(year));
  const total = shown.reduce((s, e) => s + e.amount, 0);
  const colors = new Map(data.people.map((p, i) => [p.id, SLOTS[(i + 1) % SLOTS.length]]));
  const paid = data.people.map((p) => ({ p, total: shown.filter((e) => e.person_id === p.id).reduce((s, e) => s + e.amount, 0) }));
  const mine = shown.filter((e) => e.person_id === data.person_id);
  const matched = mine.filter((e) => e.matched);
  const sumOf = (list: TravelExpense[]) => list.reduce((s, e) => s + e.amount, 0);
  const months = linesBy(shown, (e) => e.month)
    .sort((a, b) => b.key.localeCompare(a.key))
    .map((l) => ({ ...l, name: monthLabel(l.key) }));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Year"
          value={year}
          onChange={(e) => setYear(e.target.value)}
          className="rounded-md border border-line bg-canvas px-2 py-1 text-xs text-prose outline-none focus:border-accent"
        >
          <option value="all">All time</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={update}
          disabled={busy || !data.configured}
          className="text-xs text-faint transition-colors hover:text-subtle disabled:opacity-50"
        >
          {busy ? "Updating…" : "Update now"}
        </button>
        {data.synced_at && (
          <span className="text-xs text-faint" suppressHydrationWarning>
            updated {new Date(data.synced_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
          </span>
        )}
        {error && <span className="text-xs text-[#e66767]">{error}</span>}
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-faint">No expenses in the travel budget{data.synced_at ? "" : " yet; click Update now"}.</p>
      ) : (
        <>
          <div>
            <p className="text-3xl tabular-nums text-prose">{fmtUSD(total)}</p>
            <p className="mt-1 text-xs text-faint">
              spent together · {shown.length} expense{shown.length === 1 ? "" : "s"}
            </p>
            <div className="mt-3 flex h-2 max-w-xl gap-0.5 overflow-hidden rounded-full bg-canvas" aria-hidden>
              {paid.filter((x) => x.total > 0).map(({ p, total: t }) => (
                <div key={p.id} style={{ flexGrow: t, flexBasis: 0, background: colors.get(p.id) }} />
              ))}
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
              {paid.map(({ p, total: t }) => (
                <li key={p.id} className="flex items-baseline gap-2">
                  <span className="h-2.5 w-2.5 self-center rounded-full" style={{ background: colors.get(p.id) }} aria-hidden />
                  <span className="text-subtle">
                    {p.name}
                    {p.id === data.person_id ? " (you)" : ""}
                  </span>
                  <span className="tabular-nums text-prose">{fmtUSD(t)}</span>
                  <span className="text-xs tabular-nums text-faint">{total > 0 ? `${Math.round((t / total) * 100)}%` : ""}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="border-t border-line pt-5">
            <p className="mb-3 text-xs text-faint">The same {fmtUSD(total)}, split three ways</p>
            <div className="grid items-start gap-4 md:grid-cols-3">
              <Breakdown title="By trip" unit={["trip", "trips"]} lines={linesBy(shown, (e) => e.trip ?? NO_TRIP)} people={data.people} colors={colors} />
              <Breakdown title="By category" unit={["category", "categories"]} lines={linesBy(shown, (e) => e.category)} people={data.people} colors={colors} />
              <Breakdown title="By month" unit={["month", "months"]} lines={months} people={data.people} colors={colors} />
            </div>
          </div>
        </>
      )}

      <p className="text-[11px] leading-relaxed text-faint">
        Everything logged in the travel budget app, including visits and dates, by who paid.{" "}
        {data.person_id == null
          ? "Pick which person you are under Manage → Spending → Relationship spending to match these to your card charges."
          : `${matched.length} of your ${mine.length} expenses (${fmtUSD(sumOf(matched))} of ${fmtUSD(sumOf(mine))}) are matched to a card charge, so they're already in your own spending.`}{" "}
        This total isn&apos;t added to any other figure on the dashboard.
      </p>
    </div>
  );
}
