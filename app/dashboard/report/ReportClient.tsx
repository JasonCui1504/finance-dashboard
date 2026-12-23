"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  PERIODS,
  PRESETS,
  SECTIONS,
  SECTION_GROUPS,
  SECTION_KEYS,
  periodLabel,
  reportQuery,
  resolvePeriod,
  addMonths,
  type PeriodKey,
  type SectionKey,
  type TxGrouping,
} from "../../../lib/finance/report/sections";

const btnCls =
  "rounded-md bg-accent px-4 py-2 text-sm font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50";
const ghostBtnCls =
  "rounded-md border border-line px-3 py-1.5 text-sm text-subtle transition-colors hover:border-accent hover:text-prose disabled:opacity-50";
const inputCls =
  "rounded-md border border-line bg-canvas px-2.5 py-1.5 text-sm text-prose outline-none transition-colors focus:border-accent";

type Ready = { url: string; filename: string; pages: number; bytes: number; query: string };

export default function ReportClient({ thisMonth }: { thisMonth: string }) {
  const initial = PRESETS.find((p) => p.key === "detailed") ?? PRESETS[0];
  const [sections, setSections] = useState<Set<SectionKey>>(new Set(initial.sections));
  const [period, setPeriod] = useState<PeriodKey>(initial.period);
  const [from, setFrom] = useState(addMonths(thisMonth, -11));
  const [to, setTo] = useState(thisMonth);
  const [txGroup, setTxGroup] = useState<TxGrouping>(initial.txGroup);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState<Ready | null>(null);

  // The preset the current choices match exactly, if any.
  const activePreset = useMemo(
    () =>
      PRESETS.find(
        (p) =>
          p.period === period &&
          (!sections.has("transactions") || p.txGroup === txGroup) &&
          p.sections.length === sections.size &&
          p.sections.every((s) => sections.has(s))
      ) ?? null,
    [sections, period, txGroup]
  );

  const query = useMemo(
    () =>
      reportQuery({ sections: [...sections], period, from, to, txGroup }) +
      (activePreset ? `&preset=${activePreset.key}` : ""),
    [sections, period, from, to, txGroup, activePreset]
  );

  // A generated file no longer matches once the choices change.
  const current = ready && ready.query === query ? ready : null;

  function applyPreset(key: string) {
    const p = PRESETS.find((x) => x.key === key)!;
    setSections(new Set(p.sections));
    setPeriod(p.period);
    setTxGroup(p.txGroup);
    setError(null);
  }

  function toggle(key: SectionKey, on: boolean) {
    setSections((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleGroup(group: string, on: boolean) {
    setSections((prev) => {
      const next = new Set(prev);
      for (const s of SECTIONS) {
        if (s.group !== group) continue;
        if (on) next.add(s.key);
        else next.delete(s.key);
      }
      return next;
    });
  }

  const range =
    period === "all"
      ? null
      : resolvePeriod({ period, from, to }, thisMonth, null);
  const customInvalid = period === "custom" && (!from || !to);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/finance/report?${query}&download=1`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Couldn't generate the report (${res.status}).`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "financial-report.pdf";
      if (ready) URL.revokeObjectURL(ready.url);
      setReady({
        url: URL.createObjectURL(blob),
        filename,
        pages: Number(res.headers.get("X-Report-Pages") ?? 0),
        bytes: blob.size,
        query,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <header className="fin-rise flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-medium">Report</h1>
        <Link href="/dashboard" className="text-sm text-faint hover:text-subtle">
          ← Dashboard
        </Link>
      </header>

      <section className="fin-card fin-rise rounded-xl border border-line bg-surface p-5">
        <h2 className="mb-3 text-sm font-medium text-subtle">Start from a preset</h2>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {PRESETS.map((p) => {
            const active = activePreset?.key === p.key;
            return (
              <button
                key={p.key}
                type="button"
                onClick={() => applyPreset(p.key)}
                aria-pressed={active}
                className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  active ? "border-accent bg-accent-dim/40" : "border-line hover:border-accent"
                }`}
              >
                <span className="block text-sm text-prose">{p.label}</span>
                <span className="mt-0.5 block text-xs text-faint">{p.detail}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-xs text-faint">
          {activePreset ? (
            <>Using <span className="text-subtle">{activePreset.label}</span>. Change anything below to make it your own.</>
          ) : (
            "Custom selection."
          )}
        </p>
      </section>

      <section className="fin-card fin-rise rounded-xl border border-line bg-surface p-5">
        <h2 className="mb-3 text-sm font-medium text-subtle">Period</h2>
        <div className="flex flex-wrap items-center gap-2">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => setPeriod(p.key)}
              aria-pressed={period === p.key}
              className={`rounded-md border px-3 py-1.5 text-sm transition-colors ${
                period === p.key ? "border-accent bg-accent-dim/40 text-prose" : "border-line text-subtle hover:border-accent"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        {period === "custom" && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-subtle">
            <label className="flex items-center gap-2">
              From
              <input type="month" className={inputCls} value={from} max={thisMonth} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label className="flex items-center gap-2">
              to
              <input type="month" className={inputCls} value={to} max={thisMonth} onChange={(e) => setTo(e.target.value)} />
            </label>
          </div>
        )}
        <p className="mt-3 text-xs text-faint">
          {range ? periodLabel(range.from <= range.to ? range.from : range.to, range.from <= range.to ? range.to : range.from) : "Everything recorded, from the first month with data"}
          . Spending, income and transactions cover this period; balances, holdings and CDs are as of today.
        </p>
      </section>

      <section className="fin-card fin-rise rounded-xl border border-line bg-surface p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-subtle">
            What goes in it <span className="text-faint">· {sections.size} of {SECTIONS.length} sections</span>
          </h2>
          <div className="flex gap-2">
            <button type="button" className={ghostBtnCls} onClick={() => setSections(new Set(SECTION_KEYS))}>
              Select all
            </button>
            <button type="button" className={ghostBtnCls} onClick={() => setSections(new Set())}>
              Clear
            </button>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-x-8 gap-y-5 md:grid-cols-2">
          {SECTION_GROUPS.map((g) => {
            const items = SECTIONS.filter((s) => s.group === g);
            const all = items.every((s) => sections.has(s.key));
            return (
              <div key={g}>
                <label className="mb-1 flex w-fit cursor-pointer items-center gap-2.5 text-xs font-medium uppercase tracking-wide text-faint">
                  <input type="checkbox" checked={all} onChange={(e) => toggleGroup(g, e.target.checked)} />
                  {g}
                </label>
                <ul>
                  {items.map((s) => (
                    <li key={s.key}>
                      <label className="flex cursor-pointer items-start gap-2.5 py-1 text-sm text-subtle">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={sections.has(s.key)}
                          onChange={(e) => toggle(s.key, e.target.checked)}
                        />
                        <span>
                          <span className="text-prose">{s.label}</span>
                          <span className="block text-xs text-faint">{s.detail}</span>
                        </span>
                      </label>
                      {s.key === "transactions" && sections.has("transactions") && (
                        <div className="mb-1 ml-6 flex flex-wrap gap-3 text-xs text-subtle">
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input type="radio" name="txGroup" checked={txGroup === "card"} onChange={() => setTxGroup("card")} />
                            By card, two columns (most compact)
                          </label>
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input type="radio" name="txGroup" checked={txGroup === "month"} onChange={() => setTxGroup("month")} />
                            By month, with a card column
                          </label>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      <section className="fin-card fin-rise flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-5">
        <button type="button" className={btnCls} onClick={generate} disabled={busy || sections.size === 0 || customInvalid}>
          {busy ? "Generating…" : "Generate report"}
        </button>
        {sections.size === 0 && <span className="text-sm text-faint">Choose at least one section.</span>}
        {error && <span className="text-sm text-[#e66767]">{error}</span>}
        {current && (
          <>
            <span className="text-sm text-subtle">
              Ready · {current.pages} page{current.pages === 1 ? "" : "s"} · {(current.bytes / 1024).toFixed(0)} KB
            </span>
            <div className="ml-auto flex gap-2">
              <a href={current.url} download={current.filename} className={btnCls}>
                Download PDF
              </a>
              <a
                href={`/api/finance/report?${current.query}`}
                target="_blank"
                rel="noopener"
                className={ghostBtnCls + " py-2"}
              >
                Open in new tab
              </a>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
