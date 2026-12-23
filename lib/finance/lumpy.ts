import { getDb } from "./db";

/**
 * Lumpy spending: trips, annual fees and other big one-offs, kept apart from
 * the everyday run rate. A charge (or refund) of at least the threshold is
 * lumpy automatically; marking a row by hand (transactions.lumpy_set = 1)
 * pins it to whatever you chose, so the threshold never overrides you.
 * Card credits are never lumpy by size.
 */

const KEY = "lumpy_threshold";
export const DEFAULT_LUMPY_THRESHOLD = 250;

/** Dollars, or null when the threshold is off (only hand-marked rows count). */
export async function getLumpyThreshold(): Promise<number | null> {
  const db = await getDb();
  const rs = await db.execute({ sql: "SELECT value FROM settings WHERE key = ?", args: [KEY] });
  if (!rs.rows.length) return DEFAULT_LUMPY_THRESHOLD;
  const raw = String(rs.rows[0].value);
  if (raw === "off") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_LUMPY_THRESHOLD;
}

export async function setLumpyThreshold(value: number | null): Promise<void> {
  const db = await getDb();
  await db.execute({
    sql: `INSERT INTO settings (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    args: [KEY, value == null ? "off" : String(value)],
  });
}

/** True when a row is big enough to be lumpy by the threshold alone. */
export function overThresholdSql(threshold: number | null, t = "t"): string {
  if (threshold == null) return "0";
  // A plain number from settings, never user text inside the SQL.
  const n = Number(threshold);
  return `(${t}.is_card_credit = 0 AND ABS(${t}.amount) >= ${Number.isFinite(n) ? n : DEFAULT_LUMPY_THRESHOLD})`;
}

/** 1 when a row counts as lumpy: your mark if you set one, else the threshold. */
export function lumpySql(threshold: number | null, t = "t"): string {
  return `(CASE WHEN ${t}.lumpy_set = 1 THEN ${t}.lumpy WHEN ${overThresholdSql(threshold, t)} THEN 1 ELSE 0 END)`;
}

export type LumpyReviewItem = {
  id: number;
  card_id: number;
  date: string;
  description: string;
  amount: number;
  category: string;
  /** Counts as lumpy now. */
  lumpy: boolean;
  /** You set this row by hand (lumpy or everyday). */
  by_you: boolean;
  /** At or over the threshold. */
  over: boolean;
};

/**
 * Everything that is lumpy, plus the rows over the threshold that you set
 * back to everyday, newest first.
 */
export async function listLumpyReview(): Promise<{ threshold: number | null; items: LumpyReviewItem[] }> {
  const threshold = await getLumpyThreshold();
  const db = await getDb();
  const rs = await db.execute(
    `SELECT t.id, t.card_id, t.date, t.description, t.amount, t.lumpy_set,
            c.name AS category_name, t.is_card_credit,
            ${lumpySql(threshold)} AS is_lumpy, ${overThresholdSql(threshold)} AS is_over
     FROM transactions t
     LEFT JOIN spending_categories c ON c.id = t.category_id
     WHERE ${lumpySql(threshold)} = 1 OR (t.lumpy_set = 1 AND ${overThresholdSql(threshold)})
     ORDER BY t.date DESC, t.id DESC`
  );
  return {
    threshold,
    items: rs.rows.map((r) => ({
      id: Number(r.id),
      card_id: Number(r.card_id),
      date: String(r.date),
      description: String(r.description),
      amount: Number(r.amount),
      category: Number(r.is_card_credit) === 1 ? "Card credits" : r.category_name == null ? "Uncategorized" : String(r.category_name),
      lumpy: Number(r.is_lumpy) === 1,
      by_you: Number(r.lumpy_set) === 1,
      over: Number(r.is_over) === 1,
    })),
  };
}
