import Link from "next/link";
import type { RelationshipSpending as Data } from "../../../lib/finance/travel";
import { fmtUSD } from "./format";

type Group = { id: number | null; name: string; color: string };

/**
 * How much of the period's spending was flagged as relationship spending. A
 * share of the groups above, never added to them: the bar's full width is all
 * spending, the coloured part is the flagged charges by group.
 */
export default function RelationshipSpending({
  data,
  groups,
  groupOf,
  net,
  from,
  to,
}: {
  data: Data;
  groups: Group[];
  /** Category id to group id; anything missing is uncategorized. */
  groupOf: Map<number, number>;
  net: number;
  /** YYYY-MM-DD, inclusive. */
  from: string;
  to: string;
}) {
  const charges = data.charges.filter((c) => c.date >= from && c.date <= to);
  const total = charges.reduce((s, c) => s + c.amount, 0);
  const byGroup = new Map<number | null, number>();
  for (const c of charges) {
    const g = c.category_id == null ? null : (groupOf.get(c.category_id) ?? null);
    byGroup.set(g, (byGroup.get(g) ?? 0) + c.amount);
  }
  const parts = groups
    .map((g) => ({ ...g, total: byGroup.get(g.id) ?? 0 }))
    .filter((g) => g.total > 0)
    .sort((a, b) => b.total - a.total);
  // Refunds can leave the net below what was flagged; the bar is then full.
  const whole = Math.max(net, total);
  const share = net > 0 && total <= net ? (total / net) * 100 : null;
  // The travel budget records months, not days.
  const missing = data.unmatched.filter((e) => e.month >= from.slice(0, 7) && e.month <= to.slice(0, 7));
  const missingTotal = missing.reduce((s, e) => s + e.amount, 0);

  const manage = (label: string) => (
    <Link href="/dashboard/manage" className="text-accent hover:underline">
      {label}
    </Link>
  );

  return (
    <section aria-label="Relationship spending" className="rounded-lg border border-line p-4">
      <h3 className="text-sm text-prose">Relationship</h3>
      {!data.connected ? (
        <p className="mt-2 text-xs text-faint">
          Not connected to the travel budget yet. The README&apos;s &quot;Travel budget link&quot; section has the steps.
        </p>
      ) : !data.person_set ? (
        <p className="mt-2 text-xs text-faint">
          Pick which person you are under {manage("Manage → Spending → Relationship spending")} to match your charges.
        </p>
      ) : (
        <>
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
            <span className="text-2xl tabular-nums text-prose">{fmtUSD(total)}</span>
            {share != null && (
              <span className="text-xs text-faint">
                {share > 0 && share < 1 ? "under 1" : Math.round(share)}% of {fmtUSD(net)} spent
              </span>
            )}
          </p>
          <div
            className="mt-2 flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-canvas"
            role="img"
            aria-label={`${fmtUSD(total)} of ${fmtUSD(net)} was relationship spending${
              parts.length ? `: ${parts.map((p) => `${p.name} ${fmtUSD(p.total)}`).join(", ")}` : ""
            }`}
          >
            {parts.map((p) => (
              <div
                key={p.name}
                title={`${p.name}: ${fmtUSD(p.total)}`}
                style={{ width: `${(p.total / whole) * 100}%`, minWidth: 3, background: p.color }}
              />
            ))}
          </div>
          {parts.length > 0 ? (
            <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs">
              {parts.map((p) => (
                <li key={p.name} className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full" style={{ background: p.color }} aria-hidden />
                  <span className="text-subtle">{p.name}</span>
                  <span className="tabular-nums text-prose">{fmtUSD(p.total)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-xs text-faint">No flagged charges in this period.</p>
          )}
          {missing.length > 0 && (
            <p className="mt-2.5 text-xs text-faint">
              Not included: {missing.length} expense{missing.length === 1 ? "" : "s"} ({fmtUSD(missingTotal)}) in the travel
              budget for these months without a matching card charge. {manage("Review")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
