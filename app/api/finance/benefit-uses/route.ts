import { NextRequest } from "next/server";
import { badRequest, parseId, requireSession } from "../../../../lib/finance/api";
import { HAND_LOG_START } from "../../../../lib/finance/benefitWindow";
import { getDb } from "../../../../lib/finance/db";
import { listBenefitUses } from "../../../../lib/finance/queries";

/** A real calendar day, YYYY-MM-DD. */
function isDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  return Response.json(await listBenefitUses());
}

/** Logs using a benefit that never posts to a statement. Body: { benefit_id, date, amount }. */
export async function POST(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;

  const b = await request.json();
  const benefitId = parseId(String(b.benefit_id ?? ""));
  if (!benefitId) return badRequest("benefit_id is required");
  const date = String(b.date ?? "");
  if (!isDay(date)) return badRequest("Pick the date it was used");
  if (date.slice(0, 7) < HAND_LOG_START) return badRequest("Uses can only be logged from September 2026 on");
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0) return badRequest("Amount must be positive");

  const db = await getDb();
  const benefit = await db.execute({ sql: "SELECT off_statement FROM card_benefits WHERE id = ?", args: [benefitId] });
  if (!benefit.rows.length) return badRequest("Unknown benefit");
  if (Number(benefit.rows[0].off_statement) !== 1) {
    return badRequest("This benefit is counted from the card's statements");
  }
  await db.execute({
    sql: "INSERT INTO benefit_uses (benefit_id, date, amount) VALUES (?, ?, ?)",
    args: [benefitId, date, amount],
  });
  return Response.json({ ok: true }, { status: 201 });
}
