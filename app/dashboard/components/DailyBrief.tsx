"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type {
  BriefDismissals,
  BriefSection,
  DailyBrief as Brief,
} from "../../../lib/finance/brief";
import { DELTA_DOWN } from "./format";
import { BRIEF_COLLAPSED_COOKIE } from "./briefCookie";

const ACTION = "#fab219";

function Dot({ color }: { color: string }) {
  return (
    <span
      className="mt-[0.55em] inline-block h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ background: color }}
      aria-hidden
    />
  );
}

function Section({
  title,
  items,
  color,
  empty,
  done,
  onToggle,
}: {
  title: string;
  items: string[];
  color: string;
  empty: string;
  /** Ticked off today; only action items and warnings can be ticked. */
  done?: Set<string>;
  onToggle?: (item: string, done: boolean) => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const open = done ? items.filter((i) => !done.has(i)) : items;
  const ticked = done ? items.filter((i) => done.has(i)) : [];

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-faint">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-faint">{empty}</p>
      ) : open.length === 0 ? (
        <p className="text-sm text-faint">All done for today.</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm leading-relaxed text-subtle">
          {open.map((item) => (
            <li key={item} className="flex gap-2.5">
              {onToggle ? (
                <button
                  onClick={() => onToggle(item, true)}
                  title="Done for today"
                  aria-label={`Mark done for today: ${item}`}
                  className="group/tick mt-[0.3em] flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors hover:bg-[color:var(--tick)]"
                  style={{ borderColor: color, ["--tick" as string]: color }}
                >
                  <span className="text-[9px] leading-none text-canvas opacity-0 group-hover/tick:opacity-100" aria-hidden>
                    ✓
                  </span>
                </button>
              ) : (
                <Dot color={color} />
              )}
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
      {ticked.length > 0 && onToggle && (
        <div className="flex flex-col gap-1.5">
          <button
            onClick={() => setShowDone((v) => !v)}
            className="self-start text-xs text-faint transition-colors hover:text-subtle"
          >
            {showDone ? "Hide" : "Show"} {ticked.length} done today
          </button>
          {showDone && (
            <ul className="flex flex-col gap-1.5 text-xs leading-relaxed text-faint">
              {ticked.map((item) => (
                <li key={item} className="flex gap-2.5">
                  <span className="shrink-0 text-[#17a06b]" aria-hidden>✓</span>
                  <span className="line-through">{item}</span>
                  <button
                    onClick={() => onToggle(item, false)}
                    className="ml-auto shrink-0 transition-colors hover:text-subtle"
                  >
                    undo
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The local model's daily brief, generated after the 17:00 refresh. Rendered
 * as plain text on purpose — never as markdown or HTML. Action items and
 * warnings can be ticked off; they stay hidden for the rest of the day.
 */
export default function DailyBrief({
  brief,
  isToday,
  generatedLabel,
  model,
  done: initialDone,
  collapsed: initialCollapsed = false,
}: {
  brief: Brief | null;
  isToday: boolean;
  /** e.g. "Today at 5:01 PM" or "Oct 14, 2026" — formatted on the server. */
  generatedLabel: string | null;
  model: string | null;
  /** Items ticked off today. */
  done: BriefDismissals;
  /** Start collapsed to the headline (remembered from last time). */
  collapsed?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(initialCollapsed);

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${BRIEF_COLLAPSED_COOKIE}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
  }
  const [done, setDone] = useState(() => ({
    actions: new Set(initialDone.actions),
    warnings: new Set(initialDone.warnings),
  }));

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

  function update(section: BriefSection, item: string, isDone: boolean) {
    setDone((prev) => {
      const next = new Set(prev[section]);
      if (isDone) next.add(item);
      else next.delete(item);
      return { ...prev, [section]: next };
    });
  }

  async function toggle(section: BriefSection, item: string, isDone: boolean) {
    setError(null);
    update(section, item, isDone);
    try {
      const res = await fetch("/api/finance/brief/dismissals", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ section, item, done: isDone }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Request failed (${res.status})`);
      }
    } catch (err) {
      update(section, item, !isDone);
      setError(`Couldn't save that: ${(err as Error).message}`);
    }
  }

  const openActions = brief ? brief.actions.filter((a) => !done.actions.has(a)).length : 0;
  const openWarnings = brief ? brief.warnings.filter((w) => !done.warnings.has(w)).length : 0;
  const counts = [
    openActions ? `${openActions} to do` : null,
    openWarnings ? `${openWarnings} warning${openWarnings === 1 ? "" : "s"}` : null,
  ].filter(Boolean);

  return (
    <section className={`fin-card fin-rise rounded-xl border border-line bg-surface ${collapsed ? "px-5 py-3" : "p-5"}`}>
      <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${collapsed ? "" : "mb-3"}`}>
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? "Show the full brief" : "Collapse to the headline"}
          className="flex items-center gap-1.5 text-sm font-medium text-subtle transition-colors hover:text-prose"
        >
          <span className="w-3 text-xs text-faint" aria-hidden>
            {collapsed ? "▸" : "▾"}
          </span>
          <h2>Daily brief</h2>
        </button>
        {collapsed && counts.length > 0 && <span className="text-xs text-[#e0a84a]">{counts.join(" · ")}</span>}
        {generatedLabel && !collapsed && (
          <span className="text-xs text-faint">
            {isToday ? generatedLabel : `From ${generatedLabel} · not updated today`}
          </span>
        )}
        {!collapsed && (
          <button
            onClick={generate}
            disabled={busy}
            className="ml-auto rounded-md border border-line px-3 py-1 text-xs text-subtle transition-colors hover:border-accent hover:text-prose disabled:opacity-50"
          >
            {busy ? "Generating… (up to a minute)" : brief ? "Regenerate" : "Generate today's brief"}
          </button>
        )}
        {collapsed && brief && (
          <p className="w-full truncate text-sm text-prose sm:w-auto sm:min-w-0 sm:flex-1" title={brief.headline}>
            {brief.headline}
          </p>
        )}
      </div>

      {collapsed ? null : brief ? (
        <>
          <p className="text-base leading-snug text-prose">{brief.headline}</p>
          <div className="mt-4 grid gap-5 md:grid-cols-3">
            <Section title="Performance" items={brief.performance} color="var(--accent)" empty="No performance notes." />
            <Section
              title="Action items"
              items={brief.actions}
              color={ACTION}
              empty="Nothing to do today."
              done={done.actions}
              onToggle={(item, d) => toggle("actions", item, d)}
            />
            <Section
              title="Warning signs"
              items={brief.warnings}
              color={DELTA_DOWN}
              empty="No warning signs."
              done={done.warnings}
              onToggle={(item, d) => toggle("warnings", item, d)}
            />
          </div>
          <p className="mt-4 text-xs text-faint">
            Written on this Mac by {model ?? "a local model"} from your dashboard figures. It can misread
            numbers, so check the cards below before acting. Not financial advice. Tick off action items and
            warnings to hide them for the rest of today.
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
