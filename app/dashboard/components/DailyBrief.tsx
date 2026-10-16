"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { DailyBrief as Brief } from "../../../lib/finance/brief";
import { DELTA_DOWN } from "./format";

const ACTION = "#fab219";

function Section({
  title,
  items,
  color,
  empty,
}: {
  title: string;
  items: string[];
  color: string;
  empty: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-faint">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-faint">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm leading-relaxed text-subtle">
          {items.map((item, i) => (
            <li key={i} className="flex gap-2.5">
              <span
                className="mt-[0.55em] inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: color }}
                aria-hidden
              />
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The local model's daily brief, generated after the 17:00 refresh. Rendered
 * as plain text on purpose — never as markdown or HTML.
 */
export default function DailyBrief({
  brief,
  isToday,
  generatedLabel,
  model,
}: {
  brief: Brief | null;
  isToday: boolean;
  /** e.g. "Today at 5:01 PM" or "Oct 14, 2026" — formatted on the server. */
  generatedLabel: string | null;
  model: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/finance/brief", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Request failed (${res.status})`);
      }
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="fin-card fin-rise rounded-xl border border-line bg-surface p-5">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-sm font-medium text-subtle">Daily brief</h2>
        {generatedLabel && (
          <span className="text-xs text-faint">
            {isToday ? generatedLabel : `From ${generatedLabel} · not updated today`}
          </span>
        )}
        <button
          onClick={generate}
          disabled={busy}
          className="ml-auto rounded-md border border-line px-3 py-1 text-xs text-subtle transition-colors hover:border-accent hover:text-prose disabled:opacity-50"
        >
          {busy ? "Generating… (up to a minute)" : brief ? "Regenerate" : "Generate today's brief"}
        </button>
      </div>

      {brief ? (
        <>
          <p className="text-base leading-snug text-prose">{brief.headline}</p>
          <div className="mt-4 grid gap-5 md:grid-cols-3">
            <Section title="Performance" items={brief.performance} color="var(--accent)" empty="No performance notes." />
            <Section title="Action items" items={brief.actions} color={ACTION} empty="Nothing to do today." />
            <Section title="Warning signs" items={brief.warnings} color={DELTA_DOWN} empty="No warning signs." />
          </div>
          <p className="mt-4 text-xs text-faint">
            Written on this Mac by {model ?? "a local model"} from your dashboard figures. It can misread
            numbers, so check the cards below before acting. Not financial advice.
          </p>
        </>
      ) : (
        <p className="text-sm text-faint">
          No brief yet. One is written automatically after the daily 5 pm refresh, or generate one now.
        </p>
      )}
      {error && <p className="mt-3 text-xs text-red-400">{error}</p>}
    </section>
  );
}
