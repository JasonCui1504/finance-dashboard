// Reads the shared travel budget app (github.com/JasonCui1504/travel_budget):
// what the two of you spent, and which of your card charges it also lists.
// That app's data lives in its own Turso database, read here with
// TRAVEL_DATABASE_URL and TRAVEL_DATABASE_AUTH_TOKEN from .env.local. It's
// never written to, and nothing from the dashboard is sent there.
//
// Each sync replaces a local copy (travel_people, travel_expenses), so the
// dashboard never waits on the network. The travel app records an expense's
// month and amount, not its day, so charges are matched on those. A match with
// no real rival is flagged as relationship spending automatically; the
// rest wait for you to choose. The flag is all that changes on a transaction.

import { createClient } from "@libsql/client";
import { merchantKey } from "./categories";
import { getDb } from "./db";
import { isPaidWith, type PaidWith } from "./paidWith";

const PERSON_KEY = "travel_person_id";
const SYNCED_KEY = "travel_synced_at";
const TIMEOUT_MS = 15_000;
/** Days after the month a charge may still post. */
const POSTING_DAYS = 5;
/** Trips are often paid for long before the month they're logged under, or settled a bit after. */
const PAID_AHEAD_MONTHS = 12;
const PAID_LATER_MONTHS = 2;
/** A charge this near the logged amount is offered as a possible match, never flagged on its own. */
const CLOSE_SHARE = 0.03;
const CLOSE_MIN_AMOUNT = 20;
const CLOSE_MAX_SHOWN = 5;
/** A split charge or partial refund posts within about this many days. */
const PAIR_DAYS = 60;
const SUGGESTIONS_SHOWN = 20;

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
  /** How it was paid, when you've marked it as not a card charge. */
  paid_with: PaidWith | null;
};
export type Charge = { id: number; date: string; description: string; amount: number; card: string; category: string };
export type TravelMatch = {
  expense: TravelExpense;
  /** Same amount, in the expense's month or posted just after. */
  likely: Charge[];
  /** Same amount, but charged in another month: maybe paid ahead. */
  other: Charge[];
  /** Nearly the same amount: a fee, a small refund, or a rounded entry. */
  close: Charge[];
  /** Two transactions at one merchant that add up to it exactly: a split, or a charge less a refund. */
  pairs: { main: Charge; extra: Charge }[];
};
/** An expense with its card charge, and any refund or second charge added to it. */
export type TravelMatched = {
  expense: TravelExpense;
  main: Charge;
  extras: Charge[];
  /** What the transactions come to; this is what counts as spent. */
  total: number;
  /** Refunds and charges worth offering to add, best first. */
  suggestions: Charge[];
};
export type TravelStatus = {
  configured: boolean;
  /** When the travel budget was last read. */
  synced_at: string | null;
  people: TravelPerson[];
  person_id: number | null;
  matches: TravelMatch[];
  matched: TravelMatched[];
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

/** First word of the merchant, enough to tie a refund to its charge. */
const merchantOf = (c: Charge) => merchantKey(c.description).split(" ")[0];
const cents = (n: number) => Math.round(n * 100);
const daysApart = (a: Charge, b: Charge) => Math.abs(Date.parse(a.date) - Date.parse(b.date)) / 86_400_000;

/** `txs` are the free transactions, refunds (negative) included. */
export function matchCharges(expenses: TravelExpense[], txs: Charge[]): TravelMatch[] {
  const charges = txs.filter((c) => c.amount > 0);
  return expenses.map((expense) => {
    const [y, m] = expense.month.split("-").map(Number);
    const day = (month: number, d: number) => new Date(Date.UTC(y, month, d)).toISOString().slice(0, 10);
    const from = `${expense.month}-01`;
    const to = day(m, POSTING_DAYS);
    const first = day(m - 1 - PAID_AHEAD_MONTHS, 1);
    const last = day(m + PAID_LATER_MONTHS, 0);
    const near = charges.filter((c) => c.date >= first && c.date <= last);
    const off = (c: Charge) => Math.abs(c.amount - expense.amount);
    const same = near.filter((c) => off(c) < 0.005);
    const inMonth = (c: Charge) => c.date >= from && c.date <= to;
    return {
      expense,
      likely: same.filter(inMonth),
      other: same.filter((c) => !inMonth(c)),
      close:
        expense.amount < CLOSE_MIN_AMOUNT
          ? []
          : near
              .filter((c) => off(c) >= 0.005 && off(c) <= expense.amount * CLOSE_SHARE)
              .sort((a, b) => off(a) - off(b))
              .slice(0, CLOSE_MAX_SHOWN),
      pairs: same.length
        ? []
        : near
            .flatMap((main) =>
              txs
                .filter(
                  (extra) =>
                    extra.id !== main.id &&
                    // Two charges: list the pair once, larger first.
                    (extra.amount < main.amount || (extra.amount === main.amount && extra.id > main.id)) &&
                    cents(main.amount) + cents(extra.amount) === cents(expense.amount) &&
                    merchantOf(main) !== "" &&
                    merchantOf(extra) === merchantOf(main) &&
                    daysApart(main, extra) <= PAIR_DAYS
                )
                .map((extra) => ({ main, extra }))
            )
            .slice(0, CLOSE_MAX_SHOWN),
    };
  });
}

/**
 * Matches safe to flag without asking: the only charge of that exact amount in
 * the expense's month, or failing any there, the only one in the wider window;
 * and never one another expense could equally be.
 */
function sureMatches(matches: TravelMatch[]): { expense_id: number; transaction_id: number }[] {
  const count = (pick: (m: TravelMatch) => Charge[]) => {
    const n = new Map<number, number>();
    for (const m of matches) for (const c of pick(m)) n.set(c.id, (n.get(c.id) ?? 0) + 1);
    return n;
  };
  const inMonth = count((m) => m.likely);
  const anywhere = count((m) => [...m.likely, ...m.other]);
  return matches.flatMap((m) => {
    // Marked as a gift card, points or credit: you've already said it isn't one.
    // A pending payment is waiting for exactly this.
    if (m.expense.paid_with && m.expense.paid_with !== "pending") return [];
    const c =
      m.likely.length === 1 && inMonth.get(m.likely[0].id) === 1
        ? m.likely[0]
        : m.likely.length === 0 && m.other.length === 1 && anywhere.get(m.other[0].id) === 1
          ? m.other[0]
          : null;
    return c ? [{ expense_id: m.expense.id, transaction_id: c.id }] : [];
  });
}

/** Flags every charge that can only be one of your expenses. Returns how many. */
export async function flagSureMatches(): Promise<number> {
  const db = await getDb();
  const [{ matches }, removed] = await Promise.all([
    getTravelStatus(),
    db.execute("SELECT expense_id, transaction_id FROM travel_unlinks"),
  ]);
  const off = new Set(removed.rows.map((r) => `${r.expense_id}|${r.transaction_id}`));
  const links = sureMatches(matches).filter((l) => !off.has(`${l.expense_id}|${l.transaction_id}`));
  if (links.length) await linkCharges(links);
  return links.length;
}

export type RelationshipSpending = {
  /** Connected, or synced at some point. */
  connected: boolean;
  /** You've said which person you are, so charges can be matched. */
  person_set: boolean;
  /** Your expenses with a flagged card charge: its day and category, and what the transactions came to. */
  charges: { date: string; amount: number; category_id: number | null }[];
  /** Your other expenses there: gift cards, cash, anything with no flagged charge. */
  unmatched: { month: string; amount: number; paid_with: PaidWith | null }[];
  /** Your credits logged there (negative): vouchers, benefits. Often on no card statement. */
  credits: { month: string; amount: number }[];
};

/** Every expense of yours in the travel budget, on a card or not. */
export async function getRelationshipSpending(): Promise<RelationshipSpending> {
  const db = await getDb();
  const [together, rs] = await Promise.all([
    getTravelTogether(),
    db.execute(
      `SELECT t.date, e.person_id, t.category_id,
              t.amount + COALESCE((SELECT SUM(x.amount) FROM travel_extra_links xl
                                   JOIN transactions x ON x.id = xl.transaction_id
                                   WHERE xl.expense_id = l.expense_id), 0) AS amount
       FROM travel_links l
       JOIN travel_expenses e ON e.id = l.expense_id
       JOIN transactions t ON t.id = l.transaction_id
       WHERE t.is_card_credit = 0 ORDER BY t.date`
    ),
  ]);
  return {
    connected: together.configured || together.synced_at != null,
    person_set: together.person_id != null,
    charges: rs.rows.filter((r) => Number(r.person_id) === together.person_id).map((r) => ({
      date: String(r.date),
      amount: Number(r.amount),
      category_id: r.category_id == null ? null : Number(r.category_id),
    })),
    unmatched: together.expenses
      .filter((e) => e.person_id === together.person_id && e.amount > 0 && !e.matched)
      .map((e) => ({ month: e.month, amount: e.amount, paid_with: e.paid_with })),
    credits: together.expenses
      .filter((e) => e.person_id === together.person_id && e.amount < 0)
      .map((e) => ({ month: e.month, amount: e.amount })),
  };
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
                           WHERE l.expense_id = e.id) AS matched,
              (SELECT m.paid_with FROM travel_marks m WHERE m.expense_id = e.id) AS paid_with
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
      paid_with: isPaidWith(r.paid_with) ? r.paid_with : null,
    })),
  };
}

/** Refunds and charges to offer for an expense that has its main charge. */
function suggestExtras(expense: TravelExpense, main: Charge, total: number, free: Charge[]): Charge[] {
  const gap = cents(expense.amount) - cents(total);
  const same = (c: Charge) => merchantOf(main) !== "" && merchantOf(c) === merchantOf(main);
  const rank = (c: Charge) => (cents(c.amount) === gap && gap !== 0 ? 0 : same(c) ? 1 : 2);
  const off = (c: Charge) => Math.abs(cents(c.amount) - gap);
  return free
    .filter((c) => daysApart(main, c) <= 365)
    // A refund can be from anywhere; a second charge has to be plausible.
    .filter((c) => c.amount < 0 || same(c) || cents(c.amount) === gap)
    .sort((a, b) => rank(a) - rank(b) || off(a) - off(b))
    .slice(0, SUGGESTIONS_SHOWN);
}

/** Your expenses: the ones with a card charge, and the rest with what each could be. */
export async function getTravelStatus(): Promise<TravelStatus> {
  const { configured, synced_at, people, person_id, expenses } = await getTravelTogether();
  const mine = expenses.filter((e) => e.person_id === person_id && e.amount > 0);
  const db = await getDb();
  const [txs, links, extraLinks] = await Promise.all([
    // Card benefit credits are left out: those are logged as credits there.
    db.execute(
      `SELECT t.id, t.date, t.description, t.amount, c.name AS card, COALESCE(sc.name, 'Uncategorized') AS category
       FROM transactions t JOIN credit_cards c ON c.id = t.card_id
       LEFT JOIN spending_categories sc ON sc.id = t.category_id
       WHERE t.amount != 0 AND t.is_card_credit = 0
       ORDER BY t.date, t.id`
    ),
    db.execute("SELECT l.expense_id, l.transaction_id FROM travel_links l JOIN travel_expenses e ON e.id = l.expense_id"),
    db.execute(
      `SELECT x.expense_id, x.transaction_id FROM travel_extra_links x
       JOIN travel_links l ON l.expense_id = x.expense_id JOIN travel_expenses e ON e.id = x.expense_id`
    ),
  ]);
  const all = new Map<number, Charge>(
    txs.rows.map((r) => [
      Number(r.id),
      {
        id: Number(r.id),
        date: String(r.date),
        description: String(r.description),
        amount: Number(r.amount),
        card: String(r.card),
        category: String(r.category),
      },
    ])
  );
  const mainOf = new Map(links.rows.map((r) => [Number(r.expense_id), Number(r.transaction_id)]));
  const extrasOf = new Map<number, number[]>();
  for (const r of extraLinks.rows) {
    const id = Number(r.expense_id);
    extrasOf.set(id, [...(extrasOf.get(id) ?? []), Number(r.transaction_id)]);
  }
  const used = new Set([...mainOf.values(), ...[...extrasOf.values()].flat()]);
  const free = [...all.values()].filter((c) => !used.has(c.id));
  const matched = mine.flatMap((expense): TravelMatched[] => {
    const main = all.get(mainOf.get(expense.id) ?? -1);
    if (!main) return [];
    const extras = (extrasOf.get(expense.id) ?? []).flatMap((id) => all.get(id) ?? []);
    const total = [main, ...extras].reduce((s, c) => s + cents(c.amount), 0) / 100;
    return [{ expense, main, extras, total, suggestions: suggestExtras(expense, main, total, free) }];
  });
  const done = new Set(matched.map((m) => m.expense.id));
  return {
    configured,
    synced_at,
    people,
    person_id,
    matches: matchCharges(mine.filter((e) => !done.has(e.id)), free),
    matched,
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

/** Flag charges as relationship spending; nothing else about them changes. Returns an error message, or null. */
export async function linkCharges(links: { expense_id: number; transaction_id: number }[]): Promise<string | null> {
  const db = await getDb();
  if (new Set(links.map((l) => l.transaction_id)).size !== links.length) return "One charge was picked for two expenses";
  await db.batch(
    links.flatMap((l) => [
      { sql: "DELETE FROM travel_links WHERE expense_id = ? OR transaction_id = ?", args: [l.expense_id, l.transaction_id] },
      {
        sql: `INSERT INTO travel_links (expense_id, transaction_id)
              SELECT e.id, t.id FROM travel_expenses e, transactions t
              WHERE e.id = ? AND t.id = ? AND t.is_card_credit = 0`,
        args: [l.expense_id, l.transaction_id],
      },
      // A new main charge starts clean, and a card charge isn't a gift card.
      { sql: "DELETE FROM travel_extra_links WHERE expense_id = ? OR transaction_id = ?", args: [l.expense_id, l.transaction_id] },
      { sql: "DELETE FROM travel_marks WHERE expense_id = ?", args: [l.expense_id] },
    ]),
    "write"
  );
  return null;
}

/** Add a refund or second charge to an expense that has its main charge. */
export async function addExtra(expenseId: number, transactionId: number): Promise<string | null> {
  const db = await getDb();
  const rs = await db.execute({
    sql: `INSERT OR IGNORE INTO travel_extra_links (transaction_id, expense_id)
          SELECT t.id, l.expense_id FROM transactions t, travel_links l
          WHERE t.id = ? AND l.expense_id = ? AND t.is_card_credit = 0
            AND t.id NOT IN (SELECT transaction_id FROM travel_links)`,
    args: [transactionId, expenseId],
  });
  return rs.rowsAffected ? null : "That transaction can't be added to this expense";
}

/** Say how an expense with no card charge was paid; null clears it. */
export async function markPaidWith(expenseId: number, paidWith: PaidWith | null): Promise<void> {
  const db = await getDb();
  await db.execute(
    paidWith
      ? {
          sql: `INSERT INTO travel_marks (expense_id, paid_with) VALUES (?, ?)
                ON CONFLICT(expense_id) DO UPDATE SET paid_with = excluded.paid_with`,
          args: [expenseId, paidWith],
        }
      : { sql: "DELETE FROM travel_marks WHERE expense_id = ?", args: [expenseId] }
  );
}

/** Take the flag off a charge (its extras go with it), and keep the automatic match from restoring it. */
export async function unlinkCharge(transactionId: number): Promise<void> {
  const db = await getDb();
  await db.batch(
    [
      {
        sql: `INSERT OR IGNORE INTO travel_unlinks (expense_id, transaction_id)
              SELECT expense_id, transaction_id FROM travel_links WHERE transaction_id = ?`,
        args: [transactionId],
      },
      {
        sql: `DELETE FROM travel_extra_links WHERE transaction_id = ?
              OR expense_id IN (SELECT expense_id FROM travel_links WHERE transaction_id = ?)`,
        args: [transactionId, transactionId],
      },
      { sql: "DELETE FROM travel_links WHERE transaction_id = ?", args: [transactionId] },
    ],
    "write"
  );
}
