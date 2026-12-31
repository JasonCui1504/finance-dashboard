import { normalizeDescription } from "./categories";
import { getDb } from "./db";

// Card benefit credits ("SELECT HOTELS CREDIT $250", "AMEX Dining Credit")
// reimburse spending, so they belong under Card credits, not the category of
// whatever they paid back. Issuers also claw a credit back with a positive
// row carrying the same description when the purchase behind it is refunded
// (Chase posts "SELECT HOTELS CREDIT $250 +250.00"). That reversal is part of
// the same benefit: left as an ordinary charge it lands in a spending
// category and moves money between months, while the credit's net stays right.

/** Words that put "credit" in a merchant's name rather than a statement credit. */
const NOT_A_BENEFIT = /\b(payment|karma|union|bureau|repair|score|card services)\b/i;

/** A statement description that reads as a card benefit credit. */
export function looksLikeBenefitCredit(description: string): boolean {
  return /\bcredit\b/i.test(description) && !NOT_A_BENEFIT.test(description);
}

/** Same credit, compared across rows: case, spacing and `*` ignored. */
export const creditKey = (description: string) => normalizeDescription(description);

type BenefitRef = { id: number; card_id: number; name: string };

/**
 * The benefit a credit belongs to, when exactly one of the card's benefits
 * names it: its name's first distinctive word ("Select Hotel Credit" →
 * "select", "The Edit Credit" → "edit") appears as a whole word.
 */
export function matchBenefit(description: string, cardId: number, benefits: BenefitRef[]): number | null {
  const text = description.toLowerCase();
  const hits = benefits.filter((b) => {
    if (b.card_id !== cardId) return false;
    const word = b.name
      .toLowerCase()
      .split(/[^a-z0-9']+/)
      .find((w) => w.length >= 3 && !["the", "credit", "annual", "monthly"].includes(w));
    return word != null && new RegExp(`\\b${word.replace(/'/g, "'?")}\\b`).test(text);
  });
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * Mark benefit credits and their reversals, and attribute them to a benefit
 * when one clearly matches. Only rows whose credit flag you haven't set by
 * hand change. A positive row counts only as the reversal of a credit with
 * the same description on the same card, so a merchant that merely has
 * "credit" in its name is never pulled out of spending.
 */
export async function detectCardCredits(exclude: ReadonlySet<number> = new Set()): Promise<number> {
  const updates = (await planCardCredits()).filter((u) => !exclude.has(u.id));
  if (updates.length === 0) {
    await applyBenefitCategories();
    return 0;
  }
  const db = await getDb();
  await db.batch(
    updates.map((u) => ({
      sql: "UPDATE transactions SET is_card_credit = 1, benefit_id = ? WHERE id = ?",
      args: [u.benefit_id, u.id],
    })),
    "write"
  );
  await applyBenefitCategories();
  return updates.length;
}

/**
 * Credits take their benefit's category, except where you picked one for the
 * credit itself. With `benefitId`, every credit of that benefit follows: its
 * category was just picked, which is the newer choice.
 */
export async function applyBenefitCategories(benefitId?: number): Promise<number> {
  const db = await getDb();
  const rs = await db.execute({
    sql: `UPDATE transactions SET category_id = c.id, category = c.name
          FROM card_benefits b JOIN spending_categories c ON c.id = b.category_id
          WHERE b.id = transactions.benefit_id AND transactions.is_card_credit = 1
            AND transactions.category_id IS NOT c.id
            AND ${benefitId == null ? "transactions.category_source != 'user'" : "b.id = ?"}`,
    args: benefitId == null ? [] : [benefitId],
  });
  return rs.rowsAffected;
}

/** Rows detection would mark as card credits, and the benefit each gets. */
export async function planCardCredits(): Promise<{ id: number; benefit_id: number | null }[]> {
  const db = await getDb();
  const [rs, benefitsRs] = await Promise.all([
    db.execute(
      "SELECT id, card_id, description, amount, is_card_credit, benefit_id, card_credit_source FROM transactions"
    ),
    // Off-statement benefits never post, so no credit can be theirs.
    db.execute("SELECT id, card_id, name FROM card_benefits WHERE off_statement = 0"),
  ]);
  const benefits = benefitsRs.rows.map((r) => ({ id: Number(r.id), card_id: Number(r.card_id), name: String(r.name) }));
  const rows = rs.rows.map((r) => ({
    id: Number(r.id),
    card_id: Number(r.card_id),
    description: String(r.description),
    amount: Number(r.amount),
    credit: Number(r.is_card_credit) === 1,
    benefit_id: r.benefit_id == null ? null : Number(r.benefit_id),
    byHand: String(r.card_credit_source ?? "auto") === "user",
  }));

  // Descriptions that are credits on a card: detected, or marked by hand.
  const creditKeys = new Set<string>();
  // The benefit each description was attributed to, so reversals follow it.
  const benefitByKey = new Map<string, number>();
  for (const r of rows) {
    const key = `${r.card_id}|${creditKey(r.description)}`;
    const isCredit = r.byHand ? r.credit : r.credit || (r.amount < 0 && looksLikeBenefitCredit(r.description));
    if (isCredit && r.amount < 0) creditKeys.add(key);
    if (isCredit && r.benefit_id != null && !benefitByKey.has(key)) benefitByKey.set(key, r.benefit_id);
  }

  const updates: { id: number; benefit_id: number | null }[] = [];
  for (const r of rows) {
    if (r.byHand) continue;
    const key = `${r.card_id}|${creditKey(r.description)}`;
    const isCredit =
      r.credit ||
      (r.amount < 0
        ? looksLikeBenefitCredit(r.description)
        : // A positive row: only as the reversal of a credit seen on this card.
          creditKeys.has(key));
    if (!isCredit) continue;
    const benefit =
      r.benefit_id ?? benefitByKey.get(key) ?? matchBenefit(r.description, r.card_id, benefits);
    if (r.credit && benefit === r.benefit_id) continue;
    updates.push({ id: r.id, benefit_id: benefit });
  }
  return updates;
}
