"use client";

import { useRef, useState } from "react";
import { HAND_LOG_START, benefitWindow, type BenefitResets } from "../../../lib/finance/benefitWindow";
import { fmtUSD } from "../components/format";

type Benefit = {
  id: number;
  card_id: number;
  name: string;
  amount: number;
  period: "annual" | "monthly";
  resets: BenefitResets;
};
type Use = { id: number; benefit_id: number; date: string; amount: number };
type Card = { id: number; name: string; anniversary: string | null };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FIRST_YEAR = Number(HAND_LOG_START.slice(0, 4));
const smallCls = "rounded border border-line bg-canvas px-1.5 py-1 text-xs text-prose outline-none focus:border-accent";
const navCls = "rounded border border-line px-2 py-0.5 text-subtle hover:border-accent hover:text-prose disabled:opacity-30";

const sum = (list: Use[]) => list.reduce((s, u) => s + u.amount, 0);
const monthName = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const lastDay = (m: string) =>
  `${m}-${String(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).getUTCDate()).padStart(2, "0")}`;

/** What one period of the credit is worth. */
const perPeriod = (b: Benefit) => (b.period === "annual" && b.resets === "half" ? b.amount / 2 : b.amount);

/** Whether `date` falls in the same month, half or benefit year as `day`. */
function samePeriod(b: Benefit, anniversary: string | null, day: string, date: string): boolean {
  if (b.period === "monthly") return date.slice(0, 7) === day.slice(0, 7);
  if (b.resets === "half") return date.slice(0, 4) === day.slice(0, 4) && date.slice(5, 7) > "06" === day.slice(5, 7) > "06";
  const w = benefitWindow(b, anniversary, day);
  return date >= w.start && date < w.end;
}

async function send(path: string, init: RequestInit): Promise<void> {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
  if (res.ok) return;
  const body = await res.json().catch(() => null);
  throw new Error(body?.error ?? `Request failed (${res.status})`);
}

/** A year of months to check off for each benefit that never shows on a statement. */
export default function HandLoggedBenefits({
  benefits,
  uses,
  cards,
  onChange,
  onError,
}: {
  benefits: Benefit[];
  uses: Use[];
  cards: Card[];
  /** Resolves once `uses` is up to date. */
  onChange: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const today = new Date().toLocaleDateString("en-CA");
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(thisYear);
  // Cells being saved. The ref stops a double click, which lands before the
  // state has disabled the button, from logging the same month twice.
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const [part, setPart] = useState({ benefit_id: "", amount: "", date: today });

  async function run(key: string, action: () => Promise<void>) {
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    setSaving((s) => new Set(s).add(key));
    try {
      await action();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed");
    }
    await onChange();
    inFlight.current.delete(key);
    setSaving((s) => new Set([...s].filter((k) => k !== key)));
  }
  const log = (benefitId: number, date: string, amount: number) =>
    send("/api/finance/benefit-uses", { method: "POST", body: JSON.stringify({ benefit_id: benefitId, date, amount }) });

  function toggle(b: Benefit, month: string, inMonth: Use[], left: number) {
    if (inMonth.length === 0) {
      run(`${b.id}|${month}`, () => log(b.id, month === today.slice(0, 7) ? today : lastDay(month), left));
      return;
    }
    // Checking it again only brings back one full use, so ask about anything else.
    const plain = inMonth.length === 1 && Math.abs(inMonth[0].amount - perPeriod(b)) < 0.005;
    if (!plain && !window.confirm(`Clear the ${fmtUSD(sum(inMonth))} of ${b.name} logged in ${monthName(month)}?`)) return;
    run(`${b.id}|${month}`, async () => {
      for (const u of inMonth) await send(`/api/finance/benefit-uses/${u.id}`, { method: "DELETE" });
    });
  }

  const months = MONTHS.map((_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-faint">
          Check each month you used the credit. Click again to undo. Starts {monthName(HAND_LOG_START)}.
        </p>
        <div className="flex items-center gap-2 text-xs">
          <button type="button" aria-label="Previous year" disabled={year <= FIRST_YEAR} onClick={() => setYear(year - 1)} className={navCls}>
            ‹
          </button>
          <span className="tabular-nums text-prose">{year}</span>
          <button type="button" aria-label="Next year" disabled={year >= thisYear} onClick={() => setYear(year + 1)} className={navCls}>
            ›
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] table-fixed text-sm">
          <colgroup>
            <col className="w-[22%]" />
            {months.map((m) => (
              <col key={m} />
            ))}
            <col className="w-[9%]" />
          </colgroup>
          <thead className="text-xs text-faint">
            <tr>
              <th className="p-2 text-left font-normal">Benefit</th>
              {months.map((m, i) => (
                <th key={m} className={`py-2 text-center font-normal ${m === today.slice(0, 7) ? "text-prose" : ""}`}>
                  {MONTHS[i]}
                </th>
              ))}
              <th className="py-2 pl-2 text-right font-normal">Used</th>
            </tr>
          </thead>
          <tbody>
            {benefits.map((b) => {
              const card = cards.find((c) => c.id === b.card_id);
              const mine = uses.filter((u) => u.benefit_id === b.id);
              const full = perPeriod(b);
              return (
                <tr key={b.id} className="border-t border-line">
                  <td className="p-2">
                    <p className="truncate text-prose" title={b.name}>
                      {b.name}
                    </p>
                    <p className="truncate text-xs text-faint">
                      {fmtUSD(full, full % 1 === 0 ? 0 : 2)}{" "}
                      {b.period === "monthly" ? "a month" : b.resets === "half" ? "a half-year" : "a year"} · {card?.name}
                    </p>
                  </td>
                  {months.map((m) => {
                    const blocked = m < HAND_LOG_START;
                    const future = m > today.slice(0, 7);
                    const inMonth = mine.filter((u) => u.date.startsWith(m));
                    const day = m === today.slice(0, 7) ? today : lastDay(m);
                    const left =
                      Math.round((full - sum(mine.filter((u) => samePeriod(b, card?.anniversary ?? null, day, u.date)))) * 100) / 100;
                    const used = sum(inMonth);
                    const label = `${b.name}, ${monthName(m)}`;
                    if (blocked) {
                      return (
                        <td key={m} className="py-2 text-center">
                          <span
                            title={`Before ${monthName(HAND_LOG_START)}`}
                            className="mx-auto block h-7 w-7 rounded opacity-50"
                            style={{ background: "repeating-linear-gradient(45deg, #8aa49840 0 2px, transparent 2px 5px)" }}
                          />
                        </td>
                      );
                    }
                    const spent = inMonth.length === 0 && left <= 0;
                    return (
                      <td key={m} className="py-2 text-center">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={inMonth.length === 0 ? false : used >= full - 0.005 ? true : "mixed"}
                          aria-label={label}
                          title={
                            inMonth.length > 0
                              ? `${label}: ${fmtUSD(used)} used`
                              : spent
                                ? `${label}: already used this period`
                                : label
                          }
                          disabled={saving.has(`${b.id}|${m}`) || (inMonth.length === 0 && (future || spent))}
                          onClick={() => toggle(b, m, inMonth, left)}
                          className={`mx-auto flex h-7 min-w-7 items-center justify-center rounded border px-1 text-xs tabular-nums transition-colors ${
                            inMonth.length > 0
                              ? used >= full - 0.005
                                ? "w-7 border-accent bg-accent text-canvas"
                                : "border-accent text-prose"
                              : future || spent
                                ? "w-7 border-dashed border-line opacity-50"
                                : "w-7 border-subtle bg-canvas hover:border-accent"
                          }`}
                        >
                          {inMonth.length === 0 ? "" : used >= full - 0.005 ? "✓" : fmtUSD(used, 0)}
                        </button>
                      </td>
                    );
                  })}
                  <td className="py-2 pl-2 text-right tabular-nums text-prose">
                    {fmtUSD(sum(mine.filter((u) => u.date.startsWith(`${year}-`))))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <details className="text-xs text-faint">
        <summary className="cursor-pointer select-none hover:text-prose">Used only part of one?</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            run("part", async () => {
              await log(Number(part.benefit_id), part.date, Number(part.amount));
              setPart((p) => ({ ...p, amount: "" }));
            });
          }}
          className="mt-2 flex flex-wrap items-center gap-2"
        >
          <select
            required
            aria-label="Benefit used"
            value={part.benefit_id}
            onChange={(e) => setPart({ ...part, benefit_id: e.target.value })}
            className={smallCls}
          >
            <option value="">Select benefit</option>
            {benefits.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
          <input
            required
            type="number"
            step="0.01"
            min="0.01"
            placeholder="Amount"
            aria-label="Amount used"
            value={part.amount}
            onChange={(e) => setPart({ ...part, amount: e.target.value })}
            className={`${smallCls} w-24`}
          />
          on
          <input
            required
            type="date"
            aria-label="Date used"
            min={`${HAND_LOG_START}-01`}
            max={today}
            value={part.date}
            onChange={(e) => setPart({ ...part, date: e.target.value })}
            className={smallCls}
          />
          <button disabled={saving.has("part")} className={navCls}>
            Log it
          </button>
        </form>
      </details>
    </div>
  );
}
