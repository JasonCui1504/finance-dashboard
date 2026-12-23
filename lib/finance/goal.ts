// The savings goal shown on the net worth chart, kept in the settings table.

import { getDb } from "./db";

export type Goal =
  | { type: "networth"; amount: number }
  /** Bank cash covering this many months of average spending. */
  | { type: "emergency"; months: number };

const KEY = "net_worth_goal";

/** A valid goal from untrusted input, or null. */
export function parseGoal(raw: unknown): Goal | null {
  if (!raw || typeof raw !== "object") return null;
  const g = raw as Record<string, unknown>;
  if (g.type === "networth") {
    const amount = Number(g.amount);
    return Number.isFinite(amount) && amount > 0 && amount < 1e12 ? { type: "networth", amount } : null;
  }
  if (g.type === "emergency") {
    const months = Number(g.months);
    return Number.isFinite(months) && months > 0 && months <= 120 ? { type: "emergency", months } : null;
  }
  return null;
}

export async function getGoal(): Promise<Goal | null> {
  const db = await getDb();
  const rs = await db.execute({ sql: "SELECT value FROM settings WHERE key = ?", args: [KEY] });
  if (!rs.rows.length) return null;
  try {
    return parseGoal(JSON.parse(String(rs.rows[0].value)));
  } catch {
    return null;
  }
}

export async function setGoal(goal: Goal | null): Promise<void> {
  const db = await getDb();
  if (!goal) {
    await db.execute({ sql: "DELETE FROM settings WHERE key = ?", args: [KEY] });
    return;
  }
  await db.execute({
    sql: `INSERT INTO settings (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    args: [KEY, JSON.stringify(goal)],
  });
}
