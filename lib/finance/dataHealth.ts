import { getDb } from "./db";
import { expectedPaydays } from "./paydays";
import { statementCloses } from "./queries";

/**
 * What's stale, missing or unexplained in the data the dashboard reads. Each
 * check says what's off and where to fix it; a passing check says so too, so
 * the panel shows what was looked at.
 */
export type HealthCheck = {
  status: "fix" | "note" | "ok";
  title: string;
  detail: string;
  /** Where to fix it, e.g. "Manage → Spending". */
  where?: string;
};

const DAY = 86_400_000;
const toTime = (d: string) => Date.parse(d.slice(0, 10) + "T00:00:00Z");
const daysAgo = (d: string, today: string) => Math.round((toTime(today) - toTime(d)) / DAY);
const fmtDay = (d: string) =>
  new Date(toTime(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthName = (m: string) =>
  new Date(m + "-01T00:00:00Z").toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
const usd = (v: number) =>
  `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

export async function getDataHealth({ today }: { today: string }): Promise<HealthCheck[]> {
  const db = await getDb();
  const lastMonth = prevMonth(today.slice(0, 7));
  const [cards, cardSpan, ticks, bills, billPaid, accounts, snap, uncategorized, untagged, benefits, paychecks, cds, dupes] =
    await Promise.all([
      db.execute("SELECT id, name, statement_day, due_day, anniversary FROM credit_cards ORDER BY name"),
      db.execute("SELECT card_id, MIN(date) AS first, MAX(date) AS last FROM transactions GROUP BY card_id"),
      db.execute("SELECT ref_id, MAX(month) AS month FROM checklist_marks WHERE kind = 'card' GROUP BY ref_id"),
      db.execute("SELECT id, name, start_month, due_day FROM bills ORDER BY name"),
      // Logged or ticked for that month itself: a later month's tick says
      // nothing about this one.
      db.execute({
        sql: `SELECT bill_id FROM bill_payments WHERE month = ?
              UNION SELECT ref_id FROM checklist_marks WHERE kind = 'bill' AND month = ?`,
        args: [lastMonth, lastMonth],
      }),
      db.execute("SELECT name, type, last_balance, balance_updated_at FROM accounts WHERE type = 'bank'"),
      db.execute("SELECT MAX(date) AS d FROM daily_snapshots"),
      db.execute(
        `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM transactions
         WHERE category_id IS NULL AND is_card_credit = 0`
      ),
      db.execute({
        sql: `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM transactions
              WHERE is_card_credit = 1 AND benefit_id IS NULL AND substr(date, 1, 4) = ?`,
        args: [today.slice(0, 4)],
      }),
      db.execute("SELECT b.name, b.card_id, b.period, b.resets FROM card_benefits b"),
      db.execute("SELECT date_received AS date, amount FROM income_streams WHERE frequency = 'paycheck' AND date_received IS NOT NULL"),
      db.execute("SELECT bank_name, maturity_date FROM cds ORDER BY maturity_date"),
      db.execute(
        `SELECT COUNT(*) AS n FROM (
           SELECT 1 FROM transactions GROUP BY card_id, date, amount, description HAVING COUNT(*) > 1
         )`
      ),
    ]);
  const out: HealthCheck[] = [];
  const tick = new Map(ticks.rows.map((r) => [Number(r.ref_id), String(r.month)]));
  const span = new Map(cardSpan.rows.map((r) => [Number(r.card_id), { first: String(r.first), last: String(r.last) }]));

  // 1. Last month's card statements.
  const waiting: string[] = [];
  const missingStatements: string[] = [];
  for (const c of cards.rows) {
    const id = Number(c.id);
    const s = span.get(id);
    if (!s || s.first.slice(0, 7) > lastMonth) continue; // not in use yet
    if (s.last.slice(0, 7) > lastMonth || (tick.get(id) ?? "") >= lastMonth) continue; // done
    const day = c.statement_day == null ? null : Number(c.statement_day);
    // The statement that finishes last month closes this month; until it's out
    // there's nothing to import.
    const closes = day != null ? statementCloses(day, today) : null;
    const closeThisMonth = closes ? (closes.last.slice(0, 7) === today.slice(0, 7) ? closes.last : closes.next) : null;
    if (closeThisMonth && toTime(today) < toTime(closeThisMonth) + 3 * DAY) {
      waiting.push(`${c.name} (closes ${fmtDay(closeThisMonth)})`);
    } else {
      missingStatements.push(`${c.name} (latest charge ${fmtDay(s.last)})`);
    }
  }
  if (missingStatements.length) {
    out.push({
      status: "fix",
      title: `${monthName(lastMonth)} card statements not all in`,
      detail: `${missingStatements.join(", ")}. Import the statement that covers the end of ${monthName(lastMonth)}, or tick the card on the month-end checklist if nothing more is coming. Until then ${monthName(lastMonth)} stays out of every average.`,
      where: "Manage → Spending",
    });
  } else {
    out.push({
      status: "ok",
      title: `${monthName(lastMonth)} card statements`,
      detail: waiting.length
        ? `Waiting on statements that haven't closed yet: ${waiting.join(", ")}.`
        : `Every card is complete through ${monthName(lastMonth)}.`,
    });
  }

  // 2. Last month's bills.
  const paid = new Set(billPaid.rows.map((r) => Number(r.bill_id)));
  const unlogged = bills.rows.filter(
    (b) => String(b.start_month) <= lastMonth && !paid.has(Number(b.id))
  );
  out.push(
    unlogged.length
      ? {
          status: "fix",
          title: `${monthName(lastMonth)} bills not logged`,
          detail: `${unlogged.map((b) => String(b.name)).join(", ")}. Spending for ${monthName(lastMonth)} is short until they are.`,
          where: "Manage → Spending → Bills",
        }
      : { status: "ok", title: `${monthName(lastMonth)} bills`, detail: bills.rows.length ? "All logged." : "No bills set up." }
  );

  // 3. Bank balances.
  const stale = accounts.rows
    .filter((a) => a.balance_updated_at != null && daysAgo(String(a.balance_updated_at), today) > 14)
    .map((a) => ({ name: String(a.name), balance: Number(a.last_balance ?? 0), at: String(a.balance_updated_at) }));
  const bigStale = stale.filter((a) => Math.abs(a.balance) >= 250);
  const smallStale = stale.filter((a) => Math.abs(a.balance) < 250);
  if (bigStale.length) {
    out.push({
      status: "fix",
      title: `${plural(bigStale.length, "bank balance")} over two weeks old`,
      detail: bigStale.map((a) => `${a.name} (${usd(a.balance)}, ${fmtDay(a.at)})`).join(", ") + ".",
      where: "Manage → Accounts",
    });
  } else {
    out.push({ status: "ok", title: "Bank balances", detail: "Every account with real money in it was updated in the last two weeks." });
  }
  if (smallStale.length) {
    out.push({
      status: "note",
      title: `${plural(smallStale.length, "small account")} not updated in a while`,
      detail: `${smallStale.map((a) => `${a.name} (${usd(a.balance)}, ${fmtDay(a.at)})`).join(", ")}. Fine if they're dormant.`,
      where: "Manage → Accounts",
    });
  }

  // 4. Daily refresh.
  const lastSnap = snap.rows[0]?.d == null ? null : String(snap.rows[0].d);
  if (lastSnap && daysAgo(lastSnap, today) > 1) {
    out.push({
      status: "fix",
      title: "Daily refresh hasn't run",
      detail: `The last snapshot is from ${fmtDay(lastSnap)}, so prices and net worth are stale. Run a refresh from Manage, or check the background job.`,
      where: "Manage → Run refresh now",
    });
  } else if (lastSnap) {
    out.push({ status: "ok", title: "Daily refresh", detail: `Prices and net worth updated ${lastSnap === today ? "today" : "yesterday"}.` });
  }

  // 5. Paychecks.
  const pays = paychecks.rows.map((r) => ({ date: String(r.date), amount: Number(r.amount) }));
  const lastPay = pays.map((p) => p.date).sort().pop();
  const overdue = lastPay ? expectedPaydays(pays, lastPay, new Date(toTime(today) - 3 * DAY).toISOString().slice(0, 10)) : [];
  if (overdue.length) {
    out.push({
      status: "fix",
      title: "Paycheck not logged",
      detail: `One was expected ${fmtDay(overdue[0].date)}; the last logged is ${fmtDay(lastPay!)}. Pay drives the savings rate and the smoothed line.`,
      where: "Manage → Income",
    });
  } else if (lastPay) {
    out.push({ status: "ok", title: "Paychecks", detail: `Up to date (last ${fmtDay(lastPay)}).` });
  }

  // 6. Sorting.
  const unc = uncategorized.rows[0];
  if (Number(unc?.n ?? 0) > 0) {
    out.push({
      status: "fix",
      title: `${plural(Number(unc.n), "charge")} without a category`,
      detail: `${usd(Number(unc.total))} counts as Uncategorized in every category view.`,
      where: "Manage → Spending (filter: Uncategorized)",
    });
  } else {
    out.push({ status: "ok", title: "Categories", detail: "Every charge has a category." });
  }
  const unt = untagged.rows[0];
  if (Number(unt?.n ?? 0) > 0) {
    out.push({
      status: "fix",
      title: `${plural(Number(unt.n), "card credit")} not assigned to a benefit`,
      detail: `${usd(-Number(unt.total))} this year that the credit meters can't count.`,
      where: "Manage → Spending (Type column)",
    });
  }
  const dupeCount = Number(dupes.rows[0]?.n ?? 0);
  if (dupeCount > 0) {
    out.push({
      status: "note",
      title: `${plural(dupeCount, "possible duplicate")}`,
      detail: "Charges on the same card, day and amount with the same description. Fine if you really bought twice; otherwise a statement was imported twice.",
      where: "Manage → Spending",
    });
  }

  // 7. Statement and credit setup.
  const setup: string[] = [];
  const noClose = cards.rows.filter((c) => c.statement_day == null).map((c) => String(c.name));
  if (noClose.length) setup.push(`statement closing day for ${noClose.join(", ")}`);
  const anniversaryOf = new Map(cards.rows.map((c) => [Number(c.id), c.anniversary == null ? null : String(c.anniversary)]));
  const noAnniv = [
    ...new Set(
      benefits.rows
        .filter((b) => String(b.period) === "annual" && String(b.resets) === "anniversary" && !anniversaryOf.get(Number(b.card_id)))
        .map((b) => String(cards.rows.find((c) => Number(c.id) === Number(b.card_id))?.name ?? "a card"))
    ),
  ];
  if (noAnniv.length) setup.push(`anniversary for ${noAnniv.join(", ")} (its credits reset then)`);
  out.push(
    setup.length
      ? {
          status: "fix",
          title: "Dates missing for statements and credits",
          detail: `Add the ${setup.join("; the ")}.`,
          where: "Manage → Spending",
        }
      : { status: "ok", title: "Card dates", detail: "Every card has its closing day, and anniversaries are set where credits need them." }
  );

  // 8. CDs past maturity.
  const matured = cds.rows.filter((c) => String(c.maturity_date) < today);
  const soon = cds.rows.filter((c) => String(c.maturity_date) >= today && daysAgo(today, String(c.maturity_date)) <= 30);
  if (matured.length) {
    out.push({
      status: "fix",
      title: `${plural(matured.length, "CD")} past maturity`,
      detail: `${matured.map((c) => `${c.bank_name} (${fmtDay(String(c.maturity_date))})`).join(", ")}. Record the renewal or remove it, or it keeps counting at its maturity value.`,
      where: "Manage → CDs",
    });
  } else if (soon.length) {
    out.push({
      status: "note",
      title: `${plural(soon.length, "CD")} maturing within 30 days`,
      detail: soon.map((c) => `${c.bank_name} on ${fmtDay(String(c.maturity_date))}`).join(", ") + ".",
      where: "Manage → CDs",
    });
  } else if (cds.rows.length) {
    out.push({ status: "ok", title: "CDs", detail: "None matured or due within a month." });
  }

  const rank = { fix: 0, note: 1, ok: 2 };
  return out.sort((a, b) => rank[a.status] - rank[b.status]);
}

