import Link from "next/link";
import type { RelationshipSpending as Data } from "../../../lib/finance/travel";
import { PAID_WITH, UNMARKED } from "../../../lib/finance/paidWith";
import { fmtUSD } from "./format";

type Group = { id: number | null; name: string; color: string };

/**
 * Everything of yours in the travel budget for the period, less your credits
 * there. The bar splits it by group, then in stripes what never hit a card. Nothing here
 * is added to the spending totals above.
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
  // The travel budget records months, not days.
  const inMonths = (e: { month: string }) => e.month >= from.slice(0, 7) && e.month <= to.slice(0, 7);
  const sum = (list: { amount: number }[]) => list.reduce((s, e) => s + e.amount, 0);
  const offCard = data.unmatched.filter(inMonths);
  // Taken straight from the travel budget: most never post to a card.
  const credits = -sum(data.credits.filter(inMonths));
  const later = data.unmatched.filter((e) => e.month > to.slice(0, 7));
  const all = total + sum(offCard);
  const parts = [
    ...groups
      .map((g) => ({ name: g.name, fill: g.color, total: byGroup.get(g.id) ?? 0 }))
      .filter((g) => g.total > 0)
      .sort((a, b) => b.total - a.total),
    ...[...PAID_WITH, { key: null, ...UNMARKED }]
      .map((p) => ({ name: p.label, fill: p.fill, total: sum(offCard.filter((e) => e.paid_with === p.key)) }))
      .filter((p) => p.total > 0),
  ];
  const share = net > 0 && total > 0 && total <= net ? (total / net) * 100 : null;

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
            <span className="text-2xl tabular-nums text-prose">{fmtUSD(all - credits)}</span>
            {credits > 0 && (
              <span className="text-xs text-faint">
                after credits · {fmtUSD(all)} − {fmtUSD(credits)}
              </span>
            )}
          </p>
          {parts.length > 0 ? (
            <>
              <div
                className="mt-2 flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-canvas"
                role="img"
                aria-label={parts.map((p) => `${p.name} ${fmtUSD(p.total)}`).join(", ")}
              >
                {parts.map((p) => (
                  <div
                    key={p.name}
                    title={`${p.name}: ${fmtUSD(p.total)}`}
                    style={{ flexGrow: p.total, flexBasis: 0, minWidth: 3, background: p.fill }}
                  />
                ))}
              </div>
              <ul className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-xs">
                {parts.map((p) => (
                  <li key={p.name} className="flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.fill }} aria-hidden />
                    <span className="text-subtle">{p.name}</span>
                    <span className="tabular-nums text-prose">{fmtUSD(p.total)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-2 text-xs text-faint">Nothing logged for this period.</p>
          )}
          {(share != null || later.length > 0) && (
            <p className="mt-2.5 text-xs text-faint">
              {share != null &&
                `${fmtUSD(total)} on cards, ${share < 1 ? "under 1" : Math.round(share)}% of your spending. `}
              {later.length > 0 && (
                <>
                  {fmtUSD(sum(later))} more is logged for later months. {manage("Review")}
                </>
              )}
            </p>
          )}
        </>
      )}
    </section>
  );
}
