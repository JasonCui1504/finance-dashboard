import { getSpendingActivity, getSpendingByKind } from "../../../lib/finance/queries";
import { getTaxonomy, listSpendingBudgets } from "../../../lib/finance/taxonomy";
import SpendingBudgets from "./SpendingBudgets";
import SpendingKinds from "./SpendingKinds";
import SpendingRange from "./SpendingRange";
import SpendingViews from "./SpendingViews";

/**
 * Server half of the spending card: loads the per-day activity, labels and
 * budgets itself, so the dashboard page only passes what it already has.
 */
export default async function SpendingRangeSection({
  cards,
  bills,
  today,
}: {
  cards: { id: number; name: string; issuer: string }[];
  bills: { id: number; name: string }[];
  today: string;
}) {
  const [{ days, merchants, monthly }, taxonomy, budgets, kinds] = await Promise.all([
    getSpendingActivity(),
    getTaxonomy(),
    listSpendingBudgets(),
    getSpendingByKind(),
  ]);
  const all = (
    <>
      <SpendingRange
        cards={cards}
        bills={bills}
        days={days}
        merchants={merchants}
        monthly={monthly}
        taxonomy={taxonomy}
        budgets={budgets}
        today={today}
      />
      <p className="mt-4 text-xs text-faint">
        Spending is tracked separately from net worth — it&apos;s a cash-flow
        view, not a balance-sheet liability. Amounts known only per month
        (manual card totals, bills) count on the 1st of their month.
      </p>
    </>
  );
  return (
    <SpendingViews
      all={all}
      kinds={<SpendingKinds {...kinds} />}
      budgets={<SpendingBudgets days={days} monthly={monthly} taxonomy={taxonomy} budgets={budgets} today={today} />}
    />
  );
}
