"use client";

import { useSyncExternalStore } from "react";
import type { Day } from "./SpendingRange";

/**
 * "real": card credits come off the category they paid back.
 * "total": categories show what was charged, with card credits on a line of
 * their own. Both come to the same overall total, and refunds count in both.
 */
export type SpendMode = "real" | "total";

const KEY = "finance-spend-mode";
const listeners = new Set<() => void>();
// Used when the browser won't store the choice.
let fallback: SpendMode = "real";

function read(): SpendMode {
  try {
    const v = localStorage.getItem(KEY);
    return v === "total" || v === "real" ? v : fallback;
  } catch {
    return fallback;
  }
}
function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}
function setSpendMode(mode: SpendMode) {
  fallback = mode;
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // Kept for this visit only.
  }
  listeners.forEach((cb) => cb());
}

/** The remembered choice, shared by every spending view on the page. */
export function useSpendMode(): SpendMode {
  return useSyncExternalStore(subscribe, read, () => "real");
}

/**
 * Activity as the mode counts it. A credit with no category can't come off
 * one, so in "real" it stays a line of its own.
 */
export function applySpendMode(days: Day[], mode: SpendMode): Day[] {
  if (mode === "total") return days;
  return days.map((d) => (d.credit && d.category_id != null ? { ...d, credit: false } : d));
}

const OPTIONS: { key: SpendMode; label: string; title: string }[] = [
  { key: "real", label: "Real spending", title: "Card credits taken off the categories they paid back" },
  { key: "total", label: "Total spending", title: "Categories before card credits, which are listed on their own line" },
];

export default function SpendModeToggle() {
  const mode = useSpendMode();
  return (
    <div className="flex gap-1 rounded-md border border-line p-0.5" role="group" aria-label="Card credits">
      {OPTIONS.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={mode === o.key}
          title={o.title}
          onClick={() => setSpendMode(o.key)}
          className={`rounded px-2.5 py-1 text-xs transition-colors ${
            mode === o.key ? "bg-lift text-prose" : "text-faint hover:text-subtle"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
