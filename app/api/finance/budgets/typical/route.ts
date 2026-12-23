import { NextRequest } from "next/server";
import { requireSession } from "../../../../../lib/finance/api";
import { localDate } from "../../../../../lib/finance/brief";
import { getCategorySpendByMonth, getMonthlySpending } from "../../../../../lib/finance/queries";
import { getTaxonomy } from "../../../../../lib/finance/taxonomy";

/**
 * What each category typically costs a month, to set budgets against: the
 * average of the latest three complete months (every statement in, not the
 * current month). Category id → dollars.
 */
export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const thisMonth = localDate().slice(0, 7);
  const [monthly, points, taxonomy] = await Promise.all([
    getMonthlySpending(null),
    getCategorySpendByMonth("category"),
    getTaxonomy(),
  ]);
  const months = monthly
    .filter((m) => !m.partial && m.month < thisMonth)
    .map((m) => m.month)
    .sort()
    .slice(-3);
  const idByName = new Map(taxonomy.categories.map((c) => [c.name, c.id]));
  const byCategory: Record<number, number> = {};
  if (months.length) {
    for (const p of points) {
      const id = idByName.get(p.category);
      if (id == null || !months.includes(p.month)) continue;
      byCategory[id] = (byCategory[id] ?? 0) + p.total / months.length;
    }
  }
  return Response.json({ months, byCategory });
}
