import { createClient, type Client } from "@libsql/client";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_GROUPS,
  categorizeSlug,
  legacySlug,
} from "./categories";
import { mkdirSync } from "fs";
import { dirname, resolve } from "path";

// Local dev uses a SQLite file (gitignored). Production points FINANCE_DATABASE_URL
// at a Turso/libSQL database, since Vercel's filesystem doesn't persist.
const DEFAULT_URL = "file:.data/finance.db";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('brokerage','bank','cd','retirement')),
    institution TEXT NOT NULL DEFAULT '',
    last_balance REAL,
    balance_updated_at TEXT,
    apy REAL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS holdings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER,
    ticker TEXT NOT NULL,
    shares REAL NOT NULL,
    cost_basis REAL,
    purchase_date TEXT,
    manual_price REAL,
    broker TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS cds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_name TEXT NOT NULL,
    principal REAL NOT NULL,
    apy REAL NOT NULL,
    open_date TEXT NOT NULL,
    maturity_date TEXT NOT NULL,
    term_months INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS income_streams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_name TEXT NOT NULL,
    amount REAL NOT NULL,
    frequency TEXT NOT NULL CHECK (frequency IN ('paycheck','one_off','weekly','biweekly','monthly','irregular')),
    date_received TEXT,
    tax_withheld REAL
  )`,
  `CREATE TABLE IF NOT EXISTS daily_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL UNIQUE,
    total_net_worth REAL NOT NULL,
    total_brokerage REAL NOT NULL,
    total_bank REAL NOT NULL,
    total_cds REAL NOT NULL,
    total_retirement REAL NOT NULL DEFAULT 0,
    day_change_pct REAL,
    allocation_breakdown TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS snapshot_holdings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_id INTEGER NOT NULL REFERENCES daily_snapshots(id) ON DELETE CASCADE,
    holding_id INTEGER NOT NULL,
    ticker TEXT NOT NULL,
    price REAL NOT NULL,
    value REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS latest_prices (
    ticker TEXT PRIMARY KEY,
    price REAL NOT NULL,
    prev_close REAL,
    fetched_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ticker_profiles (
    ticker TEXT PRIMARY KEY,
    industry TEXT NOT NULL DEFAULT '',
    fetched_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS credit_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    issuer TEXT NOT NULL DEFAULT '',
    statement_day INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS bills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    amount REAL NOT NULL,
    start_month TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS card_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id INTEGER NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    amount REAL NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (card_id, month)
  )`,
  `CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id INTEGER NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    category TEXT NOT NULL DEFAULT 'Other',
    is_card_credit INTEGER NOT NULL DEFAULT 0,
    benefit_id INTEGER,
    hidden INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS card_benefits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id INTEGER NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    amount REAL NOT NULL,
    period TEXT NOT NULL DEFAULT 'annual' CHECK (period IN ('annual','monthly')),
    sort_order INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Uses logged by hand, for benefits that never post to a card statement.
  `CREATE TABLE IF NOT EXISTS benefit_uses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    benefit_id INTEGER NOT NULL REFERENCES card_benefits(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    amount REAL NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_card_date
     ON transactions (card_id, date)`,
  `CREATE TABLE IF NOT EXISTS merchant_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_key TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL UNIQUE,
    monthly_limit REAL NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  // Notes pinned to the top of the dashboard until dismissed (e.g. "cost basis
  // unknown for ORCL"), added by scripts/local/import-positions.mjs. Dismissed
  // rows are kept so re-importing the same file doesn't bring them back.
  `CREATE TABLE IF NOT EXISTS dashboard_warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    dismissed_at TEXT
  )`,
  // Spending groups (Fixed, Essentials, …) and the categories inside them.
  // Names are yours to edit; slug ties a built-in one to the keyword rules.
  `CREATE TABLE IF NOT EXISTS spending_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS spending_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL REFERENCES spending_groups(id),
    slug TEXT UNIQUE,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0
  )`,
  // A monthly limit on a whole group or on one category (exactly one is set).
  `CREATE TABLE IF NOT EXISTS spending_budgets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER REFERENCES spending_groups(id) ON DELETE CASCADE,
    category_id INTEGER REFERENCES spending_categories(id) ON DELETE CASCADE,
    monthly_limit REAL NOT NULL,
    CHECK ((group_id IS NULL) != (category_id IS NULL))
  )`,
  // The last copy of the travel budget app's people and expenses, by their ids
  // there, and the card charge each expense turned out to be (lib/finance/travel.ts).
  `CREATE TABLE IF NOT EXISTS travel_people (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS travel_expenses (
    id INTEGER PRIMARY KEY,
    person_id INTEGER NOT NULL,
    month TEXT NOT NULL,
    category TEXT NOT NULL,
    kind TEXT NOT NULL,
    amount REAL NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    trip TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS travel_links (
    expense_id INTEGER PRIMARY KEY,
    transaction_id INTEGER NOT NULL UNIQUE
  )`,
  // More transactions belonging to an expense's charge: a partial refund, a
  // second charge. They only count while the expense has its main charge.
  `CREATE TABLE IF NOT EXISTS travel_extra_links (
    transaction_id INTEGER PRIMARY KEY,
    expense_id INTEGER NOT NULL
  )`,
  // How an expense with no card charge was paid (lib/finance/paidWith.ts).
  `CREATE TABLE IF NOT EXISTS travel_marks (
    expense_id INTEGER PRIMARY KEY,
    paid_with TEXT NOT NULL
  )`,
  // Flags you took off, so the automatic match doesn't put them back.
  `CREATE TABLE IF NOT EXISTS travel_unlinks (
    expense_id INTEGER NOT NULL,
    transaction_id INTEGER NOT NULL,
    PRIMARY KEY (expense_id, transaction_id)
  )`,
  // What each bill actually came to in a given month (one entry per bill per month).
  `CREATE TABLE IF NOT EXISTS bill_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bill_id INTEGER NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
    month TEXT NOT NULL,
    amount REAL NOT NULL,
    UNIQUE (bill_id, month)
  )`,
  // Month-end checklist: card statements / bills ticked off by hand as
  // recorded for a month (kind 'card' -> credit_cards.id, 'bill' -> bills.id).
  // Logged bills and imported transactions count on their own; this is for
  // the ones that can't be detected, like a card with nothing on it.
  `CREATE TABLE IF NOT EXISTS checklist_marks (
    kind TEXT NOT NULL CHECK (kind IN ('card','bill')),
    ref_id INTEGER NOT NULL,
    month TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (kind, ref_id, month)
  )`,
  // Months started on the month-end checklist before they begin, so they show
  // as tabs next to months still in progress.
  `CREATE TABLE IF NOT EXISTS checklist_months (
    month TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // The local model's daily brief (lib/finance/brief.ts), one per local date.
  `CREATE TABLE IF NOT EXISTS ai_briefs (
    date TEXT PRIMARY KEY,
    brief TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // Brief action items / warnings ticked off on the dashboard, per local date.
  // Matched by text, so they stay hidden for the rest of that day only.
  `CREATE TABLE IF NOT EXISTS brief_dismissals (
    date TEXT NOT NULL,
    section TEXT NOT NULL CHECK (section IN ('actions','warnings')),
    item TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (date, section, item)
  )`,
];

type GlobalWithDb = typeof globalThis & {
  __financeDb?: { client: Client; migrated: Promise<void> };
};

function init(): { client: Client; migrated: Promise<void> } {
  const g = globalThis as GlobalWithDb;
  if (g.__financeDb) return g.__financeDb;

  const url = process.env.FINANCE_DATABASE_URL ?? DEFAULT_URL;
  if (url.startsWith("file:")) {
    mkdirSync(dirname(resolve(url.slice("file:".length))), { recursive: true });
  }
  const client = createClient({
    url,
    authToken: process.env.FINANCE_DATABASE_AUTH_TOKEN,
  });
  const migrated = client
    .batch(SCHEMA, "write")
    .then(() => migrate(client))
    .then(() => undefined);
  g.__financeDb = { client, migrated };
  return g.__financeDb;
}

/** Upgrades databases created before newer columns/types existed. */
async function migrate(client: Client): Promise<void> {
  const master = await client.execute(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('accounts', 'daily_snapshots', 'transactions', 'income_streams')"
  );
  const tableSql = new Map(
    master.rows.map((r) => [String(r.name), String(r.sql ?? "")])
  );

  const accountsSql = tableSql.get("accounts") ?? "";
  // Rebuild the accounts table to drop the legacy Plaid columns / source
  // (and, for very old databases, to widen the type CHECK and add apy).
  if (
    accountsSql &&
    (accountsSql.includes("plaid_item_id") || !accountsSql.includes("'retirement'"))
  ) {
    const hasApy = /\bapy\b/.test(accountsSql);
    await client.batch(
      [
        `CREATE TABLE accounts_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          type TEXT NOT NULL CHECK (type IN ('brokerage','bank','cd','retirement')),
          institution TEXT NOT NULL DEFAULT '',
          last_balance REAL,
          balance_updated_at TEXT,
          apy REAL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`,
        `INSERT INTO accounts_new
           (id, name, type, institution, last_balance, balance_updated_at, apy, created_at)
         SELECT id, name, type, institution, last_balance, balance_updated_at, ${
           hasApy ? "apy" : "NULL"
         }, created_at
         FROM accounts`,
        "DROP TABLE accounts",
        "ALTER TABLE accounts_new RENAME TO accounts",
      ],
      "write"
    );
  } else if (accountsSql && !/\bapy\b/.test(accountsSql)) {
    await client.execute("ALTER TABLE accounts ADD COLUMN apy REAL");
  }

  // Legacy Plaid table, no longer used.
  await client.execute("DROP TABLE IF EXISTS plaid_items");

  // Manual price fallback for tickers with no live quote (e.g. OTC).
  const holdingsRow = await client.execute(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'holdings'"
  );
  const holdingsSql = String(holdingsRow.rows[0]?.sql ?? "");
  if (holdingsSql && !/\bmanual_price\b/.test(holdingsSql)) {
    await client.execute("ALTER TABLE holdings ADD COLUMN manual_price REAL");
  }
  if (holdingsSql && !/\bbroker\b/.test(holdingsSql)) {
    await client.execute("ALTER TABLE holdings ADD COLUMN broker TEXT");
  }

  // Marks a credit as a card benefit / points redemption rather than an
  // ordinary merchant refund, so redeemed credits can be totalled separately.
  const transactionsSql = tableSql.get("transactions") ?? "";
  if (transactionsSql && !/\bis_card_credit\b/.test(transactionsSql)) {
    await client.execute(
      "ALTER TABLE transactions ADD COLUMN is_card_credit INTEGER NOT NULL DEFAULT 0"
    );
  }
  // Which card benefit a redeemed credit counts against.
  if (transactionsSql && !/\bbenefit_id\b/.test(transactionsSql)) {
    await client.execute("ALTER TABLE transactions ADD COLUMN benefit_id INTEGER");
  }
  // Collapses a row out of the Manage list only; totals are unaffected.
  if (transactionsSql && !/\bhidden\b/.test(transactionsSql)) {
    await client.execute(
      "ALTER TABLE transactions ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0"
    );
  }

  // Tax withheld from each income stream, for the effective-rate section.
  const incomeSql = tableSql.get("income_streams") ?? "";
  if (incomeSql && !/\btax_withheld\b/.test(incomeSql)) {
    await client.execute("ALTER TABLE income_streams ADD COLUMN tax_withheld REAL");
  }
  // Rebuild to widen the frequency CHECK for logged paychecks.
  if (incomeSql && !incomeSql.includes("'paycheck'")) {
    await client.batch(
      [
        `CREATE TABLE income_streams_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_name TEXT NOT NULL,
          amount REAL NOT NULL,
          frequency TEXT NOT NULL CHECK (frequency IN ('paycheck','one_off','weekly','biweekly','monthly','irregular')),
          date_received TEXT,
          tax_withheld REAL
        )`,
        `INSERT INTO income_streams_new
           (id, source_name, amount, frequency, date_received, tax_withheld)
         SELECT id, source_name, amount, frequency, date_received, tax_withheld
         FROM income_streams`,
        "DROP TABLE income_streams",
        "ALTER TABLE income_streams_new RENAME TO income_streams",
      ],
      "write"
    );
  }

  const snapshotsSql = tableSql.get("daily_snapshots") ?? "";
  if (snapshotsSql && !snapshotsSql.includes("total_retirement")) {
    await client.execute(
      "ALTER TABLE daily_snapshots ADD COLUMN total_retirement REAL NOT NULL DEFAULT 0"
    );
  }

  await migrateSpendingCategories(client);
  await migrateSpendingCategoriesV3(client);
  await migrateSpendingCategoriesV4(client);
  await foldCategory(client, "personal_care", "health", "personal_care_removed");
  await foldCategory(client, "trip_food", "dining", "trip_food_merged");
  await fillBenefitCategories(client);

  // Bills used to repeat a fixed amount every month from their start month.
  // They're now logged month by month, so (once) turn that implied history
  // into logged entries, keeping past spending totals exactly as they were.
  const flag = await client.execute(
    "SELECT value FROM settings WHERE key = 'bill_payments_backfilled'"
  );
  if (!flag.rows.length) {
    const bills = await client.execute("SELECT id, amount, start_month FROM bills");
    const current = new Date().toISOString().slice(0, 7);
    const stmts: { sql: string; args: (string | number)[] }[] = [];
    for (const b of bills.rows) {
      let [y, m] = String(b.start_month).split("-").map(Number);
      for (let month = String(b.start_month); month <= current; ) {
        stmts.push({
          sql: "INSERT OR IGNORE INTO bill_payments (bill_id, month, amount) VALUES (?, ?, ?)",
          args: [Number(b.id), month, Number(b.amount)],
        });
        m += 1;
        if (m > 12) {
          m = 1;
          y += 1;
        }
        month = `${y}-${String(m).padStart(2, "0")}`;
      }
    }
    stmts.push({
      sql: "INSERT INTO settings (key, value) VALUES ('bill_payments_backfilled', '1')",
      args: [],
    });
    await client.batch(stmts, "write");
  }
}

async function hasColumn(client: Client, table: string, column: string): Promise<boolean> {
  const rs = await client.execute(`PRAGMA table_info(${table})`);
  return rs.rows.some((r) => String(r.name) === column);
}

/**
 * The move from six flat categories to groups + categories (once): seed the
 * built-in labels, add the id columns, and carry rules, budgets and bills
 * over. Existing transactions are NOT re-sorted here — that's previewed and
 * applied from Manage → Spending → Categories, so nothing moves unseen.
 */
async function migrateSpendingCategories(client: Client): Promise<void> {
  // Columns first, every start, so a half-finished run can't leave them out.
  const columns: [string, string, string][] = [
    ["transactions", "category_id", "INTEGER"],
    // 'user' once you pick a category by hand; re-sorts never override it.
    ["transactions", "category_source", "TEXT NOT NULL DEFAULT 'auto'"],
    // The issuer's own label from the statement, kept for later re-sorts.
    ["transactions", "issuer_category", "TEXT"],
    // 'user' once you mark or unmark a card credit by hand; detection then
    // leaves that row alone (lib/finance/cardCredits.ts).
    ["transactions", "card_credit_source", "TEXT NOT NULL DEFAULT 'auto'"],
    ["merchant_rules", "category_id", "INTEGER"],
    ["bills", "category_id", "INTEGER"],
    // Day of the month (1-31) each card's statement closes, for reminders
    // (lib/finance/brief.ts); later than a short month's end means its last day.
    ["credit_cards", "statement_day", "INTEGER"],
    // 1 = lumpy spending (trips, annual fees, big one-offs), kept apart from
    // the everyday run rate on the dashboard. Only read where lumpy_set = 1;
    // otherwise the threshold decides (lib/finance/lumpy.ts).
    ["transactions", "lumpy", "INTEGER NOT NULL DEFAULT 0"],
    // 1 once you mark a row lumpy or everyday by hand.
    ["transactions", "lumpy_set", "INTEGER NOT NULL DEFAULT 0"],
    // Day of the month a card's payment is due, and its anniversary (MM-DD),
    // when anniversary-year credits reset.
    ["credit_cards", "due_day", "INTEGER"],
    ["credit_cards", "anniversary", "TEXT"],
    // When an annual credit resets: 'calendar' (Jan 1), 'anniversary',
    // or 'half' (Jan 1, issued in two halves: Jan-Jun and Jul-Dec).
    ["card_benefits", "resets", "TEXT NOT NULL DEFAULT 'calendar'"],
    // The spending category a benefit pays back; its credits take it as they post.
    ["card_benefits", "category_id", "INTEGER"],
    // 1 = added straight to another account (Uber Cash), so it never posts to
    // the card's statement; its uses are logged by hand in benefit_uses.
    ["card_benefits", "off_statement", "INTEGER NOT NULL DEFAULT 0"],
    // 'monthly' or 'off' (lib/finance/budgetMode.ts).
    ["spending_groups", "budget_mode", "TEXT NOT NULL DEFAULT 'monthly'"],
    // Day of the month a bill is due, for the upcoming-cash calendar.
    ["bills", "due_day", "INTEGER"],
  ];
  // The day a bill was paid, when that's before its month starts (January's
  // rent on Dec 31); null means the 1st. Rows logged ahead before this column
  // existed take the last bank update, the balance they were first missing from.
  if (!(await hasColumn(client, "bill_payments", "paid_early_on"))) {
    await client.execute("ALTER TABLE bill_payments ADD COLUMN paid_early_on TEXT");
    await client.execute(
      `UPDATE bill_payments SET paid_early_on =
         (SELECT date(MAX(balance_updated_at)) FROM accounts WHERE type = 'bank')
       WHERE month || '-01' > (SELECT date(MAX(balance_updated_at)) FROM accounts WHERE type = 'bank')`
    );
  }
  for (const [table, column, type] of columns) {
    if (!(await hasColumn(client, table, column))) {
      await client.execute(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
  // Yearly budgets were dropped; their limits were already stored per month.
  await client.execute("UPDATE spending_groups SET budget_mode = 'monthly' WHERE budget_mode = 'yearly'");
  // Rows marked lumpy before the threshold existed were marked by hand.
  await client.execute("UPDATE transactions SET lumpy_set = 1 WHERE lumpy = 1 AND lumpy_set = 0");

  const done = await client.execute(
    "SELECT value FROM settings WHERE key = 'spending_categories_v2'"
  );
  if (done.rows.length) return;

  const stmts: { sql: string; args: (string | number | null)[] }[] = [];
  DEFAULT_GROUPS.forEach((g, i) =>
    stmts.push({
      sql: "INSERT OR IGNORE INTO spending_groups (slug, name, sort_order) VALUES (?, ?, ?)",
      args: [g.slug, g.name, i],
    })
  );
  DEFAULT_CATEGORIES.forEach((c, i) =>
    stmts.push({
      sql: `INSERT OR IGNORE INTO spending_categories (group_id, slug, name, sort_order)
            SELECT id, ?, ?, ? FROM spending_groups WHERE slug = ?`,
      args: [c.slug, c.name, i, c.group],
    })
  );
  await client.batch(stmts, "write");

  const cats = await client.execute("SELECT id, slug, name FROM spending_categories");
  const idBySlug = new Map(cats.rows.map((r) => [String(r.slug), Number(r.id)]));
  const nameById = new Map(cats.rows.map((r) => [Number(r.id), String(r.name)]));
  const groups = await client.execute("SELECT id, slug FROM spending_groups");
  const groupBySlug = new Map(groups.rows.map((r) => [String(r.slug), Number(r.id)]));
  const fixedSlugs = new Set(
    DEFAULT_CATEGORIES.filter((c) => c.group === "fixed").map((c) => c.slug as string)
  );
  const travelish = new Set(["flights", "trains_buses", "lodging", "car_rental", "trip_extras", "getting_around"]);

  const out: { sql: string; args: (string | number | null)[] }[] = [];

  // Rules you taught: keep their intent, refined where the old label was broad.
  const rules = await client.execute("SELECT id, match_key, category FROM merchant_rules");
  for (const r of rules.rows) {
    const old = String(r.category);
    const guess = categorizeSlug(String(r.match_key));
    let slug: string | null = legacySlug(old);
    if (old === "Transport") slug = guess && travelish.has(guess) ? guess : "getting_around";
    if (old === "Bills") slug = guess && fixedSlugs.has(guess) ? guess : "subscriptions";
    const id = slug ? (idBySlug.get(slug) ?? null) : null;
    out.push({
      sql: "UPDATE merchant_rules SET category_id = ?, category = ? WHERE id = ?",
      args: [id, id != null ? nameById.get(id)! : "Uncategorized", Number(r.id)],
    });
  }

  // Budgets: the four labels that map cleanly; Bills becomes the Fixed group.
  const budgets = await client.execute("SELECT category, monthly_limit FROM budgets");
  for (const b of budgets.rows) {
    const old = String(b.category);
    const limit = Number(b.monthly_limit);
    if (old === "Bills") {
      out.push({
        sql: "INSERT INTO spending_budgets (group_id, monthly_limit) VALUES (?, ?)",
        args: [groupBySlug.get("fixed")!, limit],
      });
      continue;
    }
    const slug = legacySlug(old);
    if (!slug) continue;
    out.push({
      sql: "INSERT INTO spending_budgets (category_id, monthly_limit) VALUES (?, ?)",
      args: [idBySlug.get(slug)!, limit],
    });
  }

  // Bills are fixed costs: guess Housing / Utilities / Insurance / Subscriptions
  // from the name, defaulting to Utilities & phone.
  const bills = await client.execute("SELECT id, name FROM bills");
  for (const b of bills.rows) {
    const guess = categorizeSlug(String(b.name));
    const slug = guess && fixedSlugs.has(guess) ? guess : "utilities";
    out.push({
      sql: "UPDATE bills SET category_id = ? WHERE id = ?",
      args: [idBySlug.get(slug)!, Number(b.id)],
    });
  }

  // Point the owner at the one-time re-sort of past transactions.
  const anyTx = await client.execute("SELECT 1 FROM transactions LIMIT 1");
  if (anyTx.rows.length) {
    out.push({
      sql: "INSERT OR IGNORE INTO dashboard_warnings (text) VALUES (?)",
      args: [
        "Spending now uses Fixed / Essentials / Travel / Lifestyle. Your past transactions " +
          "haven't been sorted yet: review and apply the re-sort under Manage → Categories.",
      ],
    });
  }
  out.push({
    sql: "INSERT INTO settings (key, value) VALUES ('spending_categories_v2', '1')",
    args: [],
  });
  await client.batch(out, "write");
}

/** Built-in category names before the v3 set, for renaming only untouched ones. */
const V2_NAMES: Record<string, string> = { household: "Household", fun: "Fun" };

/**
 * The fuller category set (once): a Fees & other group, and
 * Tours & activities, Gifts & donations, Education, Card & bank
 * fees and Taxes & government. Categories you renamed, made or deleted stay
 * as they are; a category you already made under one of the new names becomes
 * the built-in one. Transactions don't move here: the re-sort under Manage →
 * Categories previews that first.
 */
async function migrateSpendingCategoriesV3(client: Client): Promise<void> {
  const done = await client.execute("SELECT value FROM settings WHERE key = 'spending_categories_v3'");
  if (done.rows.length) return;
  const read = async () => {
    const [g, c] = await Promise.all([
      client.execute("SELECT id, slug, name FROM spending_groups ORDER BY sort_order, id"),
      client.execute("SELECT id, group_id, slug, name FROM spending_categories ORDER BY sort_order, id"),
    ]);
    return {
      groups: g.rows.map((r) => ({ id: Number(r.id), slug: r.slug == null ? null : String(r.slug), name: String(r.name) })),
      cats: c.rows.map((r) => ({
        id: Number(r.id),
        group_id: Number(r.group_id),
        slug: r.slug == null ? null : String(r.slug),
        name: String(r.name),
      })),
    };
  };

  // Groups: adopt one you made under the same name, else add it.
  let { groups, cats } = await read();
  for (const g of DEFAULT_GROUPS) {
    if (groups.some((x) => x.slug === g.slug)) continue;
    const same = groups.find((x) => x.slug == null && x.name.toLowerCase() === g.name.toLowerCase());
    await client.execute(
      same
        ? { sql: "UPDATE spending_groups SET slug = ? WHERE id = ?", args: [g.slug, same.id] }
        : { sql: "INSERT INTO spending_groups (slug, name, sort_order) VALUES (?, ?, 0)", args: [g.slug, g.name] }
    );
  }
  ({ groups, cats } = await read());
  const groupBySlug = new Map(groups.filter((g) => g.slug).map((g) => [g.slug!, g.id]));

  // Categories new in this set. Insurance and the rest of the old set are
  // left alone, so one you deleted stays deleted.
  const NEW = new Set(["activities", "gifts", "education", "fees", "taxes"]);
  const stmts: { sql: string; args: (string | number | null)[] }[] = [];
  for (const c of DEFAULT_CATEGORIES) {
    if (!NEW.has(c.slug) || cats.some((x) => x.slug === c.slug)) continue;
    const same = cats.find((x) => x.slug == null && x.name.toLowerCase() === c.name.toLowerCase());
    if (same) {
      stmts.push({ sql: "UPDATE spending_categories SET slug = ? WHERE id = ?", args: [c.slug, same.id] });
      continue;
    }
    const groupId = groupBySlug.get(c.group);
    if (groupId == null) continue;
    stmts.push({
      sql: "INSERT OR IGNORE INTO spending_categories (group_id, slug, name, sort_order) VALUES (?, ?, ?, 0)",
      args: [groupId, c.slug, c.name],
    });
  }

  // Clearer names, only where you kept the old one and the new one is free.
  for (const c of DEFAULT_CATEGORIES) {
    const old = V2_NAMES[c.slug];
    const cur = cats.find((x) => x.slug === c.slug);
    if (!old || !cur || cur.name !== old) continue;
    if (cats.some((x) => x.name.toLowerCase() === c.name.toLowerCase())) continue;
    stmts.push(
      { sql: "UPDATE spending_categories SET name = ? WHERE id = ?", args: [c.name, cur.id] },
      { sql: "UPDATE transactions SET category = ? WHERE category_id = ?", args: [c.name, cur.id] },
      { sql: "UPDATE merchant_rules SET category = ? WHERE category_id = ?", args: [c.name, cur.id] }
    );
  }
  await client.batch(stmts, "write");

  // Display order: groups and built-ins in the default order, each group's
  // own categories after its built-ins, as you had them.
  ({ groups, cats } = await read());
  const order: { sql: string; args: (string | number | null)[] }[] = [];
  const gRank = (slug: string | null) => {
    const i = DEFAULT_GROUPS.findIndex((g) => g.slug === slug);
    return i < 0 ? DEFAULT_GROUPS.length : i;
  };
  [...groups]
    .map((g, i) => ({ g, i }))
    .sort((a, z) => gRank(a.g.slug) - gRank(z.g.slug) || a.i - z.i)
    .forEach(({ g }, i) => order.push({ sql: "UPDATE spending_groups SET sort_order = ? WHERE id = ?", args: [i, g.id] }));
  const cRank = (slug: string | null) => {
    const i = DEFAULT_CATEGORIES.findIndex((c) => c.slug === slug);
    return i < 0 ? DEFAULT_CATEGORIES.length : i;
  };
  [...cats]
    .map((c, i) => ({ c, i }))
    .sort((a, z) => cRank(a.c.slug) - cRank(z.c.slug) || a.i - z.i)
    .forEach(({ c }, i) => order.push({ sql: "UPDATE spending_categories SET sort_order = ? WHERE id = ?", args: [i, c.id] }));

  // A taught rule the old set had nowhere better for.
  const extras = cats.find((c) => c.slug === "trip_extras");
  const utilities = cats.find((c) => c.slug === "utilities");
  if (extras && utilities) {
    order.push({
      sql: "UPDATE merchant_rules SET category_id = ?, category = ? WHERE match_key LIKE 'known traveler%' AND category_id = ?",
      args: [extras.id, extras.name, utilities.id],
    });
  }

  const anyTx = await client.execute("SELECT 1 FROM transactions LIMIT 1");
  if (anyTx.rows.length) {
    order.push({
      sql: "INSERT OR IGNORE INTO dashboard_warnings (text) VALUES (?)",
      args: [
        "New spending categories: Tours & activities, Gifts & donations, " +
          "Education, Card & bank fees and Taxes & government. Review and apply the re-sort under " +
          "Manage → Categories to move past transactions into them.",
      ],
    });
  }
  order.push({ sql: "INSERT INTO settings (key, value) VALUES ('spending_categories_v3', '1')", args: [] });
  await client.batch(order, "write");
}

/**
 * Trains & buses and Gas under Travel (once). Amtrak, Greyhound and the like
 * move out of Getting around and Trip extras, along with any rule that sent
 * them there. Gas starts empty: it's picked by hand for trips.
 */
async function migrateSpendingCategoriesV4(client: Client): Promise<void> {
  const done = await client.execute("SELECT value FROM settings WHERE key = 'spending_categories_v4'");
  if (done.rows.length) return;
  type Stmt = { sql: string; args: (string | number | null)[] };
  const stmts: Stmt[] = [];
  const cats = (await client.execute("SELECT id, slug, name FROM spending_categories")).rows;
  for (const [slug, after] of [["trains_buses", "flights"], ["trip_gas", "car_rental"]]) {
    if (cats.some((c) => c.slug === slug)) continue;
    const name = DEFAULT_CATEGORIES.find((c) => c.slug === slug)!.name;
    const same = cats.find((c) => c.slug == null && String(c.name).toLowerCase() === name.toLowerCase());
    if (same) {
      stmts.push({ sql: "UPDATE spending_categories SET slug = ? WHERE id = ?", args: [slug, Number(same.id)] });
      continue;
    }
    // Make room right after its neighbour; last if that one was deleted.
    stmts.push(
      {
        sql: `UPDATE spending_categories SET sort_order = sort_order + 1
              WHERE sort_order > (SELECT sort_order FROM spending_categories WHERE slug = ?)`,
        args: [after],
      },
      {
        sql: `INSERT OR IGNORE INTO spending_categories (group_id, slug, name, sort_order)
              SELECT id, ?, ?, COALESCE(
                (SELECT sort_order + 1 FROM spending_categories WHERE slug = ?),
                (SELECT MAX(sort_order) + 1 FROM spending_categories)
              ) FROM spending_groups WHERE slug = 'travel'`,
        args: [slug, name, after],
      }
    );
  }

  const from = "(SELECT id FROM spending_categories WHERE slug IN ('getting_around', 'trip_extras'))";
  for (const [table, text] of [["transactions", "description"], ["merchant_rules", "match_key"]]) {
    const rows = await client.execute(`SELECT id, ${text} AS text FROM ${table} WHERE category_id IN ${from}`);
    for (const r of rows.rows) {
      if (categorizeSlug(String(r.text)) !== "trains_buses") continue;
      stmts.push({
        sql: `UPDATE ${table} SET category_id = c.id, category = c.name
              FROM spending_categories c WHERE c.slug = 'trains_buses' AND ${table}.id = ?`,
        args: [Number(r.id)],
      });
    }
  }
  stmts.push({ sql: "INSERT INTO settings (key, value) VALUES ('spending_categories_v4', '1')", args: [] });
  await client.batch(stmts, "write");
}

/**
 * Built-in categories that have gone, each folded into another (once): its
 * transactions, rules, bills and benefits move there and its budget is dropped.
 */
async function foldCategory(client: Client, slug: string, into: string, flag: string): Promise<void> {
  const done = await client.execute({ sql: "SELECT value FROM settings WHERE key = ?", args: [flag] });
  if (done.rows.length) return;
  const old = "(SELECT id FROM spending_categories WHERE slug = ?)";
  const target = "(SELECT id FROM spending_categories WHERE slug = ?)";
  const label = "COALESCE((SELECT name FROM spending_categories WHERE slug = ?), 'Uncategorized')";
  await client.batch(
    [
      {
        sql: `UPDATE transactions SET category_id = ${target}, category = ${label} WHERE category_id = ${old}`,
        args: [into, into, slug],
      },
      {
        sql: `UPDATE merchant_rules SET category_id = ${target}, category = ${label} WHERE category_id = ${old}`,
        args: [into, into, slug],
      },
      { sql: `UPDATE bills SET category_id = ${target} WHERE category_id = ${old}`, args: [into, slug] },
      { sql: `UPDATE card_benefits SET category_id = ${target} WHERE category_id = ${old}`, args: [into, slug] },
      { sql: `DELETE FROM spending_budgets WHERE category_id = ${old}`, args: [slug] },
      { sql: "DELETE FROM spending_categories WHERE slug = ?", args: [slug] },
      { sql: "INSERT INTO settings (key, value) VALUES (?, '1')", args: [flag] },
    ],
    "write"
  );
}

/**
 * Benefits start with the category their newest credit already has (once);
 * a credit imported without one then takes its benefit's.
 */
async function fillBenefitCategories(client: Client): Promise<void> {
  const done = await client.execute("SELECT value FROM settings WHERE key = 'benefit_categories'");
  if (done.rows.length) return;
  await client.batch(
    [
      `UPDATE card_benefits SET category_id = (
         SELECT t.category_id FROM transactions t
         WHERE t.benefit_id = card_benefits.id AND t.is_card_credit = 1 AND t.category_id IS NOT NULL
         ORDER BY t.date DESC, t.id DESC LIMIT 1
       ) WHERE category_id IS NULL`,
      `UPDATE transactions SET category_id = c.id, category = c.name
       FROM card_benefits b JOIN spending_categories c ON c.id = b.category_id
       WHERE b.id = transactions.benefit_id AND transactions.is_card_credit = 1
         AND transactions.category_id IS NULL`,
      "INSERT INTO settings (key, value) VALUES ('benefit_categories', '1')",
    ],
    "write"
  );
}

/** Returns the shared libSQL client, with the schema guaranteed to exist. */
export async function getDb(): Promise<Client> {
  const { client, migrated } = init();
  await migrated;
  return client;
}
