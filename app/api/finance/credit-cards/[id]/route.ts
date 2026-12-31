import { NextRequest } from "next/server";
import { badRequest, parseId, requireSession } from "../../../../../lib/finance/api";
import { getDb } from "../../../../../lib/finance/db";
import { parseStatementDay } from "../../../../../lib/finance/queries";
import { parseAnniversary } from "../../../../../lib/finance/benefitWindow";

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, ctx: Ctx) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const id = parseId((await ctx.params).id);
  if (!id) return badRequest("Invalid id");

  const b = await request.json();
  // statement_day: absent leaves it alone, null or "" clears it.
  const hasDay = "statement_day" in b;
  const statementDay = hasDay ? parseStatementDay(b.statement_day) : null;
  if (statementDay === undefined) return badRequest("statement_day must be a day of the month, 1-31");
  const hasDue = "due_day" in b;
  const dueDay = hasDue ? parseStatementDay(b.due_day) : null;
  if (dueDay === undefined) return badRequest("due_day must be a day of the month, 1-31");
  const hasAnniversary = "anniversary" in b;
  const anniversary = hasAnniversary ? parseAnniversary(b.anniversary) : null;
  if (anniversary === undefined) return badRequest("anniversary must be a month and day");

  const db = await getDb();
  await db.execute({
    sql: `UPDATE credit_cards SET
            name = COALESCE(?, name),
            issuer = COALESCE(?, issuer),
            statement_day = CASE WHEN ? THEN ? ELSE statement_day END,
            due_day = CASE WHEN ? THEN ? ELSE due_day END,
            anniversary = CASE WHEN ? THEN ? ELSE anniversary END
          WHERE id = ?`,
    args: [
      typeof b.name === "string" && b.name.trim() ? b.name.trim() : null,
      typeof b.issuer === "string" ? b.issuer.trim() : null,
      hasDay ? 1 : 0,
      statementDay,
      hasDue ? 1 : 0,
      dueDay,
      hasAnniversary ? 1 : 0,
      anniversary,
      id,
    ],
  });
  return Response.json({ ok: true });
}

export async function DELETE(request: NextRequest, ctx: Ctx) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const id = parseId((await ctx.params).id);
  if (!id) return badRequest("Invalid id");
  const db = await getDb();
  // card_payments cascade via FK, but delete explicitly in case FKs are off.
  await db.execute({ sql: "DELETE FROM card_payments WHERE card_id = ?", args: [id] });
  await db.execute({
    sql: "DELETE FROM benefit_uses WHERE benefit_id IN (SELECT id FROM card_benefits WHERE card_id = ?)",
    args: [id],
  });
  await db.execute({ sql: "DELETE FROM checklist_marks WHERE kind = 'card' AND ref_id = ?", args: [id] });
  await db.execute({ sql: "DELETE FROM credit_cards WHERE id = ?", args: [id] });
  return Response.json({ ok: true });
}
