import { NextRequest } from "next/server";
import { badRequest, parseId, requireSession } from "../../../../../lib/finance/api";
import { getDb } from "../../../../../lib/finance/db";
import { OCCASION_SLUGS, merchantKey } from "../../../../../lib/finance/categories";
import { applyBenefitCategories, creditKey, matchBenefit } from "../../../../../lib/finance/cardCredits";
import { categoryLabel, resolveCategoryId } from "../../../../../lib/finance/taxonomy";

type Ctx = { params: Promise<{ id: string }> };

// Recategorize a single transaction, or mark it as a card benefit credit.
export async function PUT(request: NextRequest, ctx: Ctx) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const id = parseId((await ctx.params).id);
  if (!id) return badRequest("Invalid id");

  const b = await request.json();
  const db = await getDb();

  if (typeof b.lumpy === "boolean") {
    // Marked by hand, so the lumpy threshold no longer decides this row.
    await db.execute({ sql: "UPDATE transactions SET lumpy = ?, lumpy_set = 1 WHERE id = ?", args: [b.lumpy ? 1 : 0, id] });
    return Response.json({ ok: true });
  }

  if (typeof b.is_card_credit === "boolean") {
    const rs = await db.execute({
      sql: "SELECT card_id, description, benefit_id FROM transactions WHERE id = ?",
      args: [id],
    });
    if (!rs.rows.length) return badRequest("Unknown transaction");
    const cardId = Number(rs.rows[0].card_id);
    const description = String(rs.rows[0].description);
    // With `matching`, every row of the same credit on this card follows:
    // the credit itself and the issuer's reversals of it.
    let ids = [id];
    if (b.matching === true) {
      const same = await db.execute({
        sql: "SELECT id, description FROM transactions WHERE card_id = ?",
        args: [cardId],
      });
      const key = creditKey(description);
      ids = same.rows.filter((r) => creditKey(String(r.description)) === key).map((r) => Number(r.id));
    }
    let benefit: number | null = null;
    if (b.is_card_credit) {
      const benefits = await db.execute("SELECT id, card_id, name FROM card_benefits WHERE off_statement = 0");
      benefit =
        (rs.rows[0].benefit_id == null ? null : Number(rs.rows[0].benefit_id)) ??
        matchBenefit(
          description,
          cardId,
          benefits.rows.map((r) => ({ id: Number(r.id), card_id: Number(r.card_id), name: String(r.name) }))
        );
    }
    // Marked by hand, so detection never flips it back. Unmarking a credit
    // drops its benefit attribution too — an ordinary refund has none.
    await db.batch(
      ids.map((rowId) => ({
        sql: b.is_card_credit
          ? "UPDATE transactions SET is_card_credit = 1, benefit_id = COALESCE(benefit_id, ?), card_credit_source = 'user' WHERE id = ?"
          : "UPDATE transactions SET is_card_credit = 0, benefit_id = NULL, card_credit_source = 'user' WHERE id = ?",
        args: b.is_card_credit ? [benefit, rowId] : [rowId],
      })),
      "write"
    );
    await applyBenefitCategories();
    return Response.json({ ok: true, changed: ids.length });
  }

  if ("benefit_id" in b) {
    const benefitId = b.benefit_id == null ? null : Number(b.benefit_id);
    if (benefitId != null && (!Number.isInteger(benefitId) || benefitId <= 0)) {
      return badRequest("Invalid benefit_id");
    }
    if (benefitId != null) {
      const exists = await db.execute({
        sql: "SELECT id FROM card_benefits WHERE id = ?",
        args: [benefitId],
      });
      if (!exists.rows.length) return badRequest("Unknown benefit");
    }
    await db.execute({
      sql: "UPDATE transactions SET benefit_id = ? WHERE id = ?",
      args: [benefitId, id],
    });
    await applyBenefitCategories();
    return Response.json({ ok: true });
  }

  if (!("category_id" in b)) return badRequest("Nothing to update");
  const categoryId = await resolveCategoryId(b.category_id);
  if (categoryId === "invalid") return badRequest("Unknown category");
  const label = await categoryLabel(categoryId);
  // Picked by hand, so no later re-sort moves it.
  await db.execute({
    sql: "UPDATE transactions SET category_id = ?, category = ?, category_source = 'user' WHERE id = ?",
    args: [categoryId, label, id],
  });

  // Recategorizing by hand teaches a rule, so the next import of the same
  // merchant lands correctly without being corrected again. Not for trip
  // food and the like: those say when, not who.
  if (categoryId != null) {
    const cat = await db.execute({ sql: "SELECT slug FROM spending_categories WHERE id = ?", args: [categoryId] });
    const slug = cat.rows[0]?.slug;
    if (slug != null && OCCASION_SLUGS.has(String(slug))) return Response.json({ ok: true, learned: null });
  }
  const row = await db.execute({
    sql: "SELECT description FROM transactions WHERE id = ?",
    args: [id],
  });
  const key = merchantKey(String(row.rows[0]?.description ?? ""));
  if (key.length >= 2) {
    await db.execute({
      sql: `INSERT INTO merchant_rules (match_key, category, category_id) VALUES (?, ?, ?)
            ON CONFLICT (match_key) DO UPDATE SET category = excluded.category, category_id = excluded.category_id`,
      args: [key, label, categoryId],
    });
  }
  return Response.json({ ok: true, learned: key || null });
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const id = parseId((await ctx.params).id);
  if (!id) return badRequest("Invalid id");
  const db = await getDb();
  await db.execute({ sql: "DELETE FROM transactions WHERE id = ?", args: [id] });
  return Response.json({ ok: true });
}
