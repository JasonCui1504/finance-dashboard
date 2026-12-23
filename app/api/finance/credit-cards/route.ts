import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { getDb } from "../../../../lib/finance/db";
import { listCreditCards, parseStatementDay } from "../../../../lib/finance/queries";
import { parseAnniversary } from "../../../../lib/finance/benefitWindow";

export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  return Response.json(await listCreditCards());
}

export async function POST(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;

  const b = await request.json();
  if (typeof b.name !== "string" || !b.name.trim()) {
    return badRequest("name is required");
  }

  const statementDay = b.statement_day === undefined ? null : parseStatementDay(b.statement_day);
  if (statementDay === undefined) return badRequest("statement_day must be a day of the month, 1-31");
  const dueDay = b.due_day === undefined ? null : parseStatementDay(b.due_day);
  if (dueDay === undefined) return badRequest("due_day must be a day of the month, 1-31");
  const anniversary = parseAnniversary(b.anniversary);
  if (anniversary === undefined) return badRequest("anniversary must be a month and day");

  const db = await getDb();
  const rs = await db.execute({
    sql: `INSERT INTO credit_cards (name, issuer, statement_day, due_day, anniversary) VALUES (?, ?, ?, ?, ?) RETURNING id`,
    args: [b.name.trim(), typeof b.issuer === "string" ? b.issuer.trim() : "", statementDay, dueDay, anniversary],
  });
  return Response.json({ id: Number(rs.rows[0].id) }, { status: 201 });
}
