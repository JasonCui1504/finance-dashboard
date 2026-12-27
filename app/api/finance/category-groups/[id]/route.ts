import { NextRequest } from "next/server";
import { badRequest, cleanLabel, parseId, requireSession } from "../../../../../lib/finance/api";
import { isBudgetMode } from "../../../../../lib/finance/budgetMode";
import { getDb } from "../../../../../lib/finance/db";

type Ctx = { params: Promise<{ id: string }> };

// Rename a group ({ name }), or turn its budget on or off ({ budget_mode }).
export async function PUT(request: NextRequest, ctx: Ctx) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const id = parseId((await ctx.params).id);
  if (!id) return badRequest("Invalid id");
  const b = await request.json();
  if (b.budget_mode !== undefined) {
    const mode = String(b.budget_mode);
    if (!isBudgetMode(mode)) return badRequest("budget_mode must be monthly or off");
    const db = await getDb();
    await db.execute({ sql: "UPDATE spending_groups SET budget_mode = ? WHERE id = ?", args: [mode, id] });
    return Response.json({ ok: true });
  }
  const name = cleanLabel(b.name);
  if (!name) return badRequest("Name must be 1–40 characters");
  const db = await getDb();
  try {
    await db.execute({ sql: "UPDATE spending_groups SET name = ? WHERE id = ?", args: [name, id] });
  } catch {
    return badRequest(`"${name}" is already used`);
  }
  return Response.json({ ok: true });
}

// Delete an empty group (move or delete its categories first).
export async function DELETE(request: NextRequest, ctx: Ctx) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const id = parseId((await ctx.params).id);
  if (!id) return badRequest("Invalid id");
  const db = await getDb();
  const inUse = await db.execute({ sql: "SELECT 1 FROM spending_categories WHERE group_id = ? LIMIT 1", args: [id] });
  if (inUse.rows.length) return badRequest("Move or delete its categories first");
  await db.batch(
    [
      { sql: "DELETE FROM spending_budgets WHERE group_id = ?", args: [id] },
      { sql: "DELETE FROM spending_groups WHERE id = ?", args: [id] },
    ],
    "write"
  );
  return Response.json({ ok: true });
}
