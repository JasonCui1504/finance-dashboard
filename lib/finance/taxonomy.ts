import { isBudgetMode, type BudgetMode } from "./budgetMode";
import { categorizeSlug } from "./categories";
import { getDb } from "./db";

export type SpendingGroup = {
  id: number;
  /** Set for the built-in groups ("fixed", …); survives renaming. */
  slug: string | null;
  name: string;
  sort_order: number;
  budget_mode: BudgetMode;
};

export type SpendingCategory = {
  id: number;
  group_id: number;
  /** Set for the built-in categories; the keyword rules point at it. */
  slug: string | null;
  name: string;
  sort_order: number;
};

export type Taxonomy = { groups: SpendingGroup[]; categories: SpendingCategory[] };

/** Every group and category, in display order. */
export async function getTaxonomy(): Promise<Taxonomy> {
  const db = await getDb();
  const [g, c] = await Promise.all([
    db.execute("SELECT * FROM spending_groups ORDER BY sort_order, id"),
    db.execute("SELECT * FROM spending_categories ORDER BY sort_order, id"),
  ]);
  return {
    groups: g.rows.map((r) => ({
      id: Number(r.id),
      slug: r.slug == null ? null : String(r.slug),
      name: String(r.name),
      sort_order: Number(r.sort_order),
      budget_mode: isBudgetMode(String(r.budget_mode)) ? (String(r.budget_mode) as BudgetMode) : "monthly",
    })),
    categories: c.rows.map((r) => ({
      id: Number(r.id),
      group_id: Number(r.group_id),
      slug: r.slug == null ? null : String(r.slug),
      name: String(r.name),
      sort_order: Number(r.sort_order),
    })),
  };
}

export type SpendingBudget = {
  id: number;
  group_id: number | null;
  category_id: number | null;
  monthly_limit: number;
  mode: BudgetMode;
  /** A group budget that is the sum of its categories' budgets. */
  from_categories?: boolean;
};

/**
 * Budgets as they apply. A group with any category budgets is budgeted at
 * their sum (a category left blank counts as nothing); only a group with
 * none uses the amount set for the group itself. A summed group with no
 * stored row of its own gets id −group_id. Groups whose budget is turned off
 * are left out unless `includeOff`.
 */
export async function listSpendingBudgets(includeOff = false): Promise<SpendingBudget[]> {
  const db = await getDb();
  const [rs, cats, groups] = await Promise.all([
    db.execute("SELECT * FROM spending_budgets ORDER BY id"),
    db.execute("SELECT id, group_id FROM spending_categories"),
    db.execute("SELECT id, budget_mode FROM spending_groups"),
  ]);
  const groupOf = new Map(cats.rows.map((r) => [Number(r.id), Number(r.group_id)]));
  const modeOf = new Map(groups.rows.map((r) => [Number(r.id), String(r.budget_mode) as BudgetMode]));
  const rows: SpendingBudget[] = rs.rows.map((r) => ({
    id: Number(r.id),
    group_id: r.group_id == null ? null : Number(r.group_id),
    category_id: r.category_id == null ? null : Number(r.category_id),
    monthly_limit: Number(r.monthly_limit),
    mode: modeOf.get(r.group_id == null ? (groupOf.get(Number(r.category_id)) ?? -1) : Number(r.group_id)) ?? "monthly",
  }));
  const sums = new Map<number, number>();
  for (const b of rows) {
    const g = b.category_id != null ? groupOf.get(b.category_id) : undefined;
    if (g != null) sums.set(g, (sums.get(g) ?? 0) + b.monthly_limit);
  }
  for (const [g, total] of sums) {
    const limit = Math.round(total * 100) / 100;
    const own = rows.find((b) => b.group_id === g);
    if (own) Object.assign(own, { monthly_limit: limit, from_categories: true });
    else rows.push({ id: -g, group_id: g, category_id: null, monthly_limit: limit, mode: modeOf.get(g) ?? "monthly", from_categories: true });
  }
  return includeOff ? rows : rows.filter((b) => b.mode !== "off");
}

/** A category id that exists, or null; `undefined` input means "not given". */
export async function resolveCategoryId(raw: unknown): Promise<number | null | "invalid"> {
  if (raw == null || raw === "") return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return "invalid";
  const db = await getDb();
  const rs = await db.execute({ sql: "SELECT id FROM spending_categories WHERE id = ?", args: [id] });
  return rs.rows.length ? id : "invalid";
}

/** Name of a category for the text mirror column ("Uncategorized" for none). */
export async function categoryLabel(id: number | null): Promise<string> {
  if (id == null) return "Uncategorized";
  const db = await getDb();
  const rs = await db.execute({ sql: "SELECT name FROM spending_categories WHERE id = ?", args: [id] });
  return rs.rows.length ? String(rs.rows[0].name) : "Uncategorized";
}

/** Bills are fixed costs: a Fixed category guessed from the name. */
export async function guessBillCategoryId(name: string): Promise<number | null> {
  const db = await getDb();
  const rs = await db.execute(
    `SELECT c.id, c.slug FROM spending_categories c
     JOIN spending_groups g ON g.id = c.group_id WHERE g.slug = 'fixed'`
  );
  const bySlug = new Map(rs.rows.map((r) => [String(r.slug), Number(r.id)]));
  const guess = categorizeSlug(name);
  return (guess && bySlug.get(guess)) ?? bySlug.get("utilities") ?? null;
}
