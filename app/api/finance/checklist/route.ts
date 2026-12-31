import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { getDb } from "../../../../lib/finance/db";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Everything the month-end checklist needs to tell, per month, which card
 * statements and bills have been recorded: imported transactions per card per
 * month, hand-entered monthly card totals, logged bills, and manual ticks.
 */
export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const db = await getDb();
  const [cards, bills, activity, cardTotals, billLogs, marks, months] = await Promise.all([
    db.execute("SELECT id, name FROM credit_cards ORDER BY id"),
    db.execute("SELECT id, name, start_month FROM bills ORDER BY id"),
    db.execute(
      `SELECT card_id, substr(date, 1, 7) AS month, COUNT(*) AS count, MAX(date) AS last_date
         FROM transactions GROUP BY card_id, month`
    ),
    db.execute("SELECT card_id, month FROM card_payments"),
    db.execute("SELECT bill_id, month FROM bill_payments"),
    db.execute("SELECT kind, ref_id, month FROM checklist_marks"),
    db.execute("SELECT month FROM checklist_months ORDER BY month"),
  ]);
  return Response.json({
    cards: cards.rows.map((r) => ({ id: Number(r.id), name: String(r.name) })),
    bills: bills.rows.map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      start_month: String(r.start_month),
    })),
    activity: activity.rows.map((r) => ({
      card_id: Number(r.card_id),
      month: String(r.month),
      count: Number(r.count),
      last_date: String(r.last_date),
    })),
    card_totals: cardTotals.rows.map((r) => ({ card_id: Number(r.card_id), month: String(r.month) })),
    bill_logs: billLogs.rows.map((r) => ({ bill_id: Number(r.bill_id), month: String(r.month) })),
    marks: marks.rows.map((r) => ({
      kind: String(r.kind) as "card" | "bill",
      ref_id: Number(r.ref_id),
      month: String(r.month),
    })),
    months: months.rows.map((r) => String(r.month)),
  });
}

/** Starts a month's checklist ahead of time. Body: { month }. */
export async function POST(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  if (!MONTH_RE.test(b.month ?? "")) return badRequest("month must be YYYY-MM");
  const db = await getDb();
  await db.execute({
    sql: "INSERT OR IGNORE INTO checklist_months (month) VALUES (?)",
    args: [b.month],
  });
  return Response.json({ ok: true });
}

/** Removes a month started ahead of time; its ticks and records are kept. Body: { month }. */
export async function DELETE(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  if (!MONTH_RE.test(b.month ?? "")) return badRequest("month must be YYYY-MM");
  const db = await getDb();
  await db.execute({ sql: "DELETE FROM checklist_months WHERE month = ?", args: [b.month] });
  return Response.json({ ok: true });
}

/** Ticks or unticks one item by hand. Body: { kind, ref_id, month, done }. */
export async function PUT(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  if (b.kind !== "card" && b.kind !== "bill") return badRequest("kind must be card or bill");
  const refId = Number(b.ref_id);
  if (!Number.isInteger(refId) || refId <= 0) return badRequest("ref_id is required");
  if (!MONTH_RE.test(b.month ?? "")) return badRequest("month must be YYYY-MM");

  const db = await getDb();
  const table = b.kind === "card" ? "credit_cards" : "bills";
  const exists = await db.execute({ sql: `SELECT 1 FROM ${table} WHERE id = ?`, args: [refId] });
  if (exists.rows.length === 0) return badRequest(`Unknown ${b.kind}`);

  await db.execute(
    b.done
      ? {
          sql: "INSERT OR IGNORE INTO checklist_marks (kind, ref_id, month) VALUES (?, ?, ?)",
          args: [b.kind, refId, b.month],
        }
      : {
          sql: "DELETE FROM checklist_marks WHERE kind = ? AND ref_id = ? AND month = ?",
          args: [b.kind, refId, b.month],
        }
  );
  return Response.json({ ok: true });
}
