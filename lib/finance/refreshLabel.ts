import type { LastRefresh } from "./queries";

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

/**
 * "Last refresh: Dec 31, 2026, 5:00 PM (automatic)". When you ran the latest
 * one, the last automatic run follows. Server-side only, in the Mac's time.
 */
export function refreshLabel(last: LastRefresh): string {
  const { auto, manual } = last;
  if (manual && (!auto || manual > auto)) {
    return `Last refresh: ${when(manual)} (run by you)${auto ? ` · last automatic: ${when(auto)}` : ""}`;
  }
  return auto ? `Last refresh: ${when(auto)} (automatic)` : "Last refresh: none recorded yet";
}
