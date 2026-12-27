"use client";

import { useState, type ReactNode } from "react";

/**
 * Switches the spending card between the usual view, this month's budgets,
 * the everyday vs. lumpy comparison and the shared travel budget. All stay mounted, so each keeps its
 * own picks.
 */
export default function SpendingViews({
  all,
  kinds,
  budgets,
  together,
}: {
  all: ReactNode;
  kinds: ReactNode;
  budgets: ReactNode;
  together: ReactNode;
}) {
  const [view, setView] = useState<"all" | "budgets" | "kinds" | "together">("all");
  return (
    <div className="flex flex-col gap-4">
      <div className="flex w-fit max-w-full flex-wrap gap-1 rounded-lg border border-line p-0.5">
        {(
          [
            ["all", "All spending"],
            ["budgets", "Budgets"],
            ["kinds", "Everyday vs lumpy"],
            ["together", "Travel together"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setView(key)}
            aria-pressed={view === key}
            className={`rounded-md px-3 py-1 text-xs transition-colors ${
              view === key ? "bg-lift text-prose" : "text-faint hover:text-subtle"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div hidden={view !== "all"}>{all}</div>
      <div hidden={view !== "budgets"}>{budgets}</div>
      <div hidden={view !== "kinds"}>{kinds}</div>
      <div hidden={view !== "together"}>{together}</div>
    </div>
  );
}
