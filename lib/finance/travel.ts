// Reads the shared travel budget app (github.com/JasonCui1504/travel_budget):
// what the two of you spent, and which of your card charges it also lists.
// That app's data lives in its own Turso database, read here with
// TRAVEL_DATABASE_URL and TRAVEL_DATABASE_AUTH_TOKEN from .env.local. It's
// never written to, and nothing from the dashboard is sent there.
//
// Each sync replaces a local copy (travel_people, travel_expenses), so the
// dashboard never waits on the network. The travel app records an expense's
// month and amount, not its day, so charges are matched on those and you
// confirm before one is flagged.

import { createClient } from "@libsql/client";
import { getDb } from "./db";

const PERSON_KEY = "travel_person_id";
const SYNCED_KEY = "travel_synced_at";
const TIMEOUT_MS = 15_000;
/** Days after the month a charge may still post. */
const POSTING_DAYS = 5;
/** Trips are often booked months before the month they're logged under. */
const BOOKED_AHEAD_MONTHS = 3;

export type TravelPerson = { id: number; name: string };
export type TravelExpense = {
  id: number;
  person_id: number;
  /** YYYY-MM. */
  month: string;
  category: string;
  kind: string;
  amount: number;
  notes: string;
  trip: string | null;
  /** One of your card charges is confirmed as this expense. */
  matched: boolean;
};
export type Charge = { id: number; date: string; description: string; amount: number; card: string; category: string };
export type TravelMatch = {
  expense: TravelExpense;
  /** Same amount, in the expense's month or posted just after. */
  likely: Charge[];
  /** Same amount, but charged earlier: maybe booked ahead. */
  earlier: Charge[];
};
export type TravelStatus = {
  configured: boolean;
  people: TravelPerson[];
  person_id: number | null;
  matches: TravelMatch[];
  matched: number;
};
export type TravelTogether = {
  configured: boolean;
  /** ISO time of the last sync; null before the first. */
  synced_at: string | null;
  people: TravelPerson[];
  person_id: number | null;
  expenses: TravelExpense[];
};

export const travelConfigured = () => Boolean(process.env.TRAVEL_DATABASE_URL);

export function matchCharges(expenses: TravelExpense[], charges: Charge[]): TravelMatch[] {
  return expenses.map((expense) => {
    const [y, m] = expense.month.split("-").map(Number);
    const day = (month: number, d: number) => new Date(Date.UTC(y, month, d)).toISOString().slice(0, 10);
    const from = `${expense.month}-01`;
    const to = day(m, POSTING_DAYS);
    const early = day(m - 1 - BOOKED_AHEAD_MONTHS, 1);
    const same = charges.filter((c) => Math.abs(c.amount - expense.amount) < 0.005);
    return {
      expense,
      likely: same.filter((c) => c.date >= from && c.date <= to),
      earlier: same.filter((c) => c.date >= early && c.date < from),
    };
  });
}

/** Copies the travel app's people and visible expenses here. No-op until connected. */
export async function syncTravel(): Promise<void> {
  if (!travelConfigured()) return;
  const client = createClient({
    url: process.env.TRAVEL_DATABASE_URL!,
    authToken: process.env.TRAVEL_DATABASE_AUTH_TOKEN,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const [people, expenses] = await Promise.race([
      Promise.all([
        client.execute("SELECT id, name FROM people ORDER BY sort, id"),
        // Expenses on trips hidden in the travel app stay hidden here too.
        client.execute(
          `SELECT e.id, e.person_id, e.month, e.category, e.kind, e.amount, e.notes, t.name AS trip
           FROM expenses e LEFT JOIN trips t ON t.id = e.trip_id
           WHERE COALESCE(t.hidden, 0) = 0 ORDER BY e.id`
        ),
      ]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS);
      }),
    ]);
    const db = await getDb();
    await db.batch(
      [
        "DELETE FROM travel_expenses",
        "DELETE FROM travel_people",
        ...people.rows.map((r, i) => ({
          sql: "INSERT INTO travel_people (id, name, sort) VALUES (?, ?, ?)",
          args: [Number(r.id), String(r.name).slice(0, 80), i],
        })),
        ...expenses.rows.map((r) => ({
          sql: `INSERT INTO travel_expenses (id, person_id, month, category, kind, amount, notes, trip)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [
            Number(r.id), Number(r.person_id), String(r.month), String(r.category || "Other").slice(0, 80), String(r.kind),
            Number(r.amount), String(r.notes ?? "").slice(0, 200), r.trip == null ? null : String(r.trip).slice(0, 120),
          ],
        })),
        {
          sql: `INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          args: [SYNCED_KEY, new Date().toISOString()],
        },
      ],
      "write"
    );
  } finally {
    clearTimeout(timer);
    client.close();
  }
}

/** The local copy, as of the last sync. */
export async function getTravelTogether(): Promise<TravelTogether> {
  const db = await getDb();
  const [people, expenses, settings] = await Promise.all([
    db.execute("SELECT id, name FROM travel_people ORDER BY sort"),
    // A link to a charge since deleted doesn't count.
    db.execute(
      `SELECT e.*, EXISTS (SELECT 1 FROM travel_links l JOIN transactions t ON t.id = l.transaction_id
                           WHERE l.expense_id = e.id) AS matched
       FROM travel_expenses e ORDER BY e.month DESC, e.id DESC`
    ),
    db.execute({ sql: "SELECT key, value FROM settings WHERE key IN (?, ?)", args: [PERSON_KEY, SYNCED_KEY] }),
  ]);
  const setting = new Map(settings.rows.map((r) => [String(r.key), String(r.value)]));
  const list = people.rows.map((r) => ({ id: Number(r.id), name: String(r.name) }));
  const me = Number(setting.get(PERSON_KEY));
  return {
    configured: travelConfigured(),
    synced_at: setting.get(SYNCED_KEY) ?? null,
    people: list,
    person_id: list.some((p) => p.id === me) ? me : null,
    expenses: expenses.rows.map((r) => ({
      id: Number(r.id),
      person_id: Number(r.person_id),
      month: String(r.month),
      category: String(r.category),
      kind: String(r.kind),
      amount: Number(r.amount),
      notes: String(r.notes),
      trip: r.trip == null ? null : String(r.trip),
      matched: Number(r.matched) === 1,
    })),
  };
}

/** Your unmatched expenses with the charges each could be. */
export async function getTravelStatus(): Promise<TravelStatus> {
  const { configured, people, person_id, expenses } = await getTravelTogether();
  const mine = expenses.filter((e) => e.person_id === person_id && e.amount > 0);
  const db = await getDb();
  const txs = await db.execute(
    `SELECT t.id, t.date, t.description, t.amount, c.name AS card, COALESCE(sc.name, 'Uncategorized') AS category
     FROM transactions t JOIN credit_cards c ON c.id = t.card_id
     LEFT JOIN spending_categories sc ON sc.id = t.category_id
     WHERE t.amount > 0 AND t.is_card_credit = 0
       AND t.id NOT IN (SELECT l.transaction_id FROM travel_links l JOIN travel_expenses e ON e.id = l.expense_id)
     ORDER BY t.date, t.id`
  );
  const charges = txs.rows.map((r) => ({
    id: Number(r.id),
    date: String(r.date),
    description: String(r.description),
    amount: Number(r.amount),
    card: String(r.card),
    category: String(r.category),
  }));
  return {
    configured,
    people,
    person_id,
    matches: matchCharges(mine.filter((e) => !e.matched), charges),
    matched: mine.filter((e) => e.matched).length,
  };
}

export async function setTravelPerson(id: number): Promise<void> {
  const db = await getDb();
  await db.execute({
    sql: `INSERT INTO settings (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    args: [PERSON_KEY, String(id)],
  });
}

/**
 * Flag the confirmed charges as also in the travel budget. The ones logged
 * there as "Dates" are filed under the Dates category too, as if picked by
 * hand, but teach no merchant rule: a date says when, not where. Every other
 * charge keeps its category. Returns an error message, or null.
 */
export async function linkCharges(links: { expense_id: number; transaction_id: number }[]): Promise<string | null> {
  const db = await getDb();
  if (new Set(links.map((l) => l.transaction_id)).size !== links.length) return "One charge was picked for two expenses";
  const [cat, dates] = await Promise.all([
    db.execute("SELECT id, name FROM spending_categories WHERE name = 'Dates' COLLATE NOCASE"),
    db.execute("SELECT id FROM travel_expenses WHERE category = 'Dates' COLLATE NOCASE"),
  ]);
  const dateIds = new Set(dates.rows.map((r) => Number(r.id)));
  if (!cat.rows.length && links.some((l) => dateIds.has(l.expense_id))) return 'Add a category called "Dates" first';
  await db.batch(
    links.flatMap((l) => [
      { sql: "DELETE FROM travel_links WHERE expense_id = ? OR transaction_id = ?", args: [l.expense_id, l.transaction_id] },
      {
        sql: `INSERT INTO travel_links (expense_id, transaction_id)
              SELECT e.id, t.id FROM travel_expenses e, transactions t
              WHERE e.id = ? AND t.id = ? AND t.is_card_credit = 0`,
        args: [l.expense_id, l.transaction_id],
      },
      ...(dateIds.has(l.expense_id)
        ? [
            {
              sql: `UPDATE transactions SET category_id = ?, category = ?, category_source = 'user'
                    WHERE id = ? AND is_card_credit = 0`,
              args: [Number(cat.rows[0].id), String(cat.rows[0].name), l.transaction_id],
            },
          ]
        : []),
    ]),
    "write"
  );
  return null;
}

/** Take the flag off a charge; its category stays as it is. */
export async function unlinkCharge(transactionId: number): Promise<void> {
  const db = await getDb();
  await db.execute({ sql: "DELETE FROM travel_links WHERE transaction_id = ?", args: [transactionId] });
}
