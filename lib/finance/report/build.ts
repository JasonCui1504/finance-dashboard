// Builds the report PDF: reads the database once, then renders each chosen
// section in the fixed order of SECTIONS. Every section always renders its
// heading and tables (with "Nothing in this period" when empty), and every
// list has a total order with a tiebreaker, so the same choices always give
// the same structure.

import { localDate } from "../brief";
import { merchantKey, merchantName } from "../categories";
import { summarizePaychecks } from "../paychecks";
import {
  CARD_CREDITS,
  cdCurrentValue,
  cdMaturityValue,
  getBenefitProgress,
  getCardSpendByMonth,
  getCategorySpendByMonth,
  getLatestPrices,
  getMonthlySpending,
  getSettings,
  getSnapshotHistory,
  getSpendingActivity,
  getTickerIndustries,
  listAccounts,
  listBillPayments,
  listBills,
  listCardBenefits,
  listCds,
  listCreditCards,
  listHoldings,
  listIncomeStreams,
  listMerchantRules,
  listTransactions,
  monthlyEquivalent,
  ordinal,
  type Account,
  type IncomeStream,
  type MonthlySpending,
  type Snapshot,
  type Transaction,
} from "../queries";
import { monthlyFactor, summarizeTax } from "../tax";
import { getTaxonomy, listSpendingBudgets } from "../taxonomy";
import { rgb } from "pdf-lib";
import { GREEN, RED, ReportDoc, SERIES, type Column, type Kpi, type Row, type TableSpec } from "./pdf";
import {
  PRESETS,
  SECTIONS,
  monthLabel,
  monthsBetween,
  periodLabel,
  resolvePeriod,
  type ReportOptions,
  type SectionKey,
} from "./sections";

// ─── Formatting ─────────────────────────────────────────────────────────────

const DASH = "–";

function usd(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const r = Number(v.toFixed(digits));
  const s = Math.abs(r).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${r < 0 ? "-" : ""}$${s}`;
}
const usd0 = (v: number | null | undefined) => usd(v, 0);
/** Whole dollars, blank-ish for zero: for dense month tables. */
const cell0 = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.5 ? DASH : usd0(v));
function signed(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  return `${v > 0 ? "+" : ""}${usd(v, digits)}`;
}
function pct(v: number | null | undefined, digits = 1, sign = false): string {
  if (v == null || !Number.isFinite(v)) return DASH;
  const r = Number(v.toFixed(digits)) || 0; // no "-0.00%"
  return `${sign && r > 0 ? "+" : ""}${r.toFixed(digits)}%`;
}
const share = (part: number, whole: number) => (whole > 0 ? pct((part / whole) * 100) : DASH);
const tone = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.005 ? undefined : v > 0 ? GREEN : RED);
function shortDate(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${m}/${d}/${y.slice(2)}`;
}
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

const TYPE_ORDER = ["bank", "brokerage", "retirement", "cd"] as const;
const TYPE_LABEL: Record<string, string> = { bank: "Bank", brokerage: "Brokerage", retirement: "Retirement", cd: "CD" };
const FREQ_LABEL: Record<string, string> = {
  paycheck: "Paycheck",
  one_off: "One-off",
  weekly: "Weekly",
  biweekly: "Biweekly",
  monthly: "Monthly",
  irregular: "Irregular",
};

/** Month tables get at most this many month columns; longer periods split. */
const MONTHS_PER_TABLE = 12;
function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out.length ? out : [[]];
}

// ─── Data ───────────────────────────────────────────────────────────────────

async function loadData() {
  const [
    snapshots, accounts, holdings, prices, industries, cds, income, cards, txs,
    benefits, monthly, catByMonth, taxonomy, budgets, bills, billPayments, rules,
    cardSpend, activity, settings,
  ] = await Promise.all([
    getSnapshotHistory(null),
    listAccounts(),
    listHoldings(),
    getLatestPrices(),
    getTickerIndustries(),
    listCds(),
    listIncomeStreams(),
    listCreditCards(),
    listTransactions(null),
    listCardBenefits(),
    getMonthlySpending(null),
    getCategorySpendByMonth("category"),
    getTaxonomy(),
    listSpendingBudgets(),
    listBills(),
    listBillPayments(),
    listMerchantRules(),
    getCardSpendByMonth(),
    getSpendingActivity(),
    getSettings(),
  ]);
  return {
    snapshots, accounts, holdings, prices, industries, cds, income, cards, txs,
    benefits, monthly, catByMonth, taxonomy, budgets, bills, billPayments, rules,
    cardSpend, activity, settings,
  };
}

type Data = Awaited<ReturnType<typeof loadData>>;

type Ctx = {
  d: Data;
  doc: ReportDoc;
  today: string;
  thisMonth: string;
  from: string;
  to: string;
  months: string[];
  inRange: (month: string) => boolean;
  txs: Transaction[];
  cardName: Map<number, string>;
  monthly: Map<string, MonthlySpending>;
  takeHome: (month: string) => number;
  /** Month-end snapshot per month (the last one recorded that month). */
  monthEnd: Map<string, Snapshot>;
  holdingRows: HoldingRow[];
  accountValue: (a: Account) => number | null;
  txGroup: ReportOptions["txGroup"];
  /** Benefit redemptions in the calendar year the period ends in. */
  benefitProgress: Awaited<ReturnType<typeof getBenefitProgress>>;
};

type HoldingRow = {
  id: number;
  ticker: string;
  account_id: number | null;
  broker: string | null;
  shares: number;
  price: number | null;
  manual: boolean;
  value: number | null;
  cost: number | null;
  dayPct: number | null;
  industry: string | null;
  purchase_date: string | null;
};

/**
 * Take-home in one month: paychecks and one-off/irregular income dated that
 * month, plus each recurring stream's monthly equivalent from the month it
 * starts (or every month when it has no date).
 */
function takeHomeFn(income: IncomeStream[]) {
  const dated = new Map<string, number>();
  const recurring: { from: string | null; perMonth: number }[] = [];
  for (const i of income) {
    if (monthlyFactor(i.frequency) != null) {
      recurring.push({ from: i.date_received?.slice(0, 7) ?? null, perMonth: monthlyEquivalent(i) ?? 0 });
    } else if (i.date_received) {
      const m = i.date_received.slice(0, 7);
      dated.set(m, (dated.get(m) ?? 0) + i.amount);
    }
  }
  return (month: string) =>
    (dated.get(month) ?? 0) + sum(recurring.filter((r) => r.from == null || r.from <= month).map((r) => r.perMonth));
}

function holdingRowsOf(d: Data): HoldingRow[] {
  return d.holdings.map((h) => {
    const q = d.prices.get(h.ticker.toUpperCase());
    const price = q?.price ?? h.manual_price ?? null;
    const value = price != null ? h.shares * price : null;
    return {
      id: h.id,
      ticker: h.ticker.toUpperCase(),
      account_id: h.account_id,
      broker: h.broker,
      shares: h.shares,
      price,
      manual: !q && h.manual_price != null,
      value,
      cost: h.cost_basis,
      dayPct: q && q.prev_close ? ((q.price - q.prev_close) / q.prev_close) * 100 : null,
      industry: d.industries.has(h.ticker.toUpperCase()) ? d.industries.get(h.ticker.toUpperCase())! : null,
      purchase_date: h.purchase_date,
    };
  });
}

const nwOf = (s: Snapshot) => s.total_brokerage + s.total_bank + s.total_cds + s.total_retirement;

/** Spending months in range that count toward averages: complete, not current. */
function completeMonths(c: Ctx): MonthlySpending[] {
  return c.months
    .map((m) => c.monthly.get(m))
    .filter((m): m is MonthlySpending => m != null && !m.partial && m.month < c.thisMonth);
}

// ─── Sections ───────────────────────────────────────────────────────────────

type Render = (c: Ctx, num: number, title: string) => void;

const summary: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const latest = d.snapshots.at(-1) ?? null;
  const inPeriod = d.snapshots.filter((s) => c.inRange(s.date.slice(0, 7)));
  const before = d.snapshots.filter((s) => s.date.slice(0, 7) < c.from).at(-1) ?? inPeriod[0] ?? null;
  const end = inPeriod.at(-1) ?? null;
  const nwChange = before && end ? nwOf(end) - nwOf(before) : null;

  const spendMonths = c.months.map((m) => c.monthly.get(m)).filter((m): m is MonthlySpending => m != null);
  const spend = sum(spendMonths.map((m) => m.total));
  const complete = completeMonths(c);
  const avg = complete.length ? sum(complete.map((m) => m.total)) / complete.length : null;
  const takeHome = sum(c.months.map(c.takeHome));
  const saved = takeHome - spend;
  const cash = sum(d.accounts.filter((a) => a.type === "bank").map((a) => a.last_balance ?? 0));
  const credits = -sum(c.txs.filter((t) => t.is_card_credit).map((t) => t.amount));
  const cardNet = sum(c.txs.map((t) => t.amount));

  const cats = new Map<string, number>();
  for (const p of d.catByMonth) {
    if (!c.inRange(p.month) || p.category === CARD_CREDITS || p.category === "Uncategorized") continue;
    cats.set(p.category, (cats.get(p.category) ?? 0) + p.total);
  }
  const top = [...cats.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const highest = [...complete].sort((a, b) => b.total - a.total || a.month.localeCompare(b.month))[0];

  const kpis: Kpi[] = [
    { label: "Net worth", value: usd0(latest ? nwOf(latest) : null), sub: latest ? `as of ${shortDate(latest.date)}` : "no snapshots yet" },
    { label: "Brokerage", value: usd0(latest?.total_brokerage), sub: latest ? share(latest.total_brokerage, nwOf(latest)) + " of net worth" : undefined },
    { label: "Bank", value: usd0(latest?.total_bank), sub: latest ? share(latest.total_bank, nwOf(latest)) + " of net worth" : undefined },
    { label: "CDs", value: usd0(latest?.total_cds), sub: latest ? share(latest.total_cds, nwOf(latest)) + " of net worth" : undefined },
    { label: "Retirement", value: usd0(latest?.total_retirement), sub: latest ? share(latest.total_retirement, nwOf(latest)) + " of net worth" : undefined },
    {
      label: "Net worth change in period",
      value: signed(nwChange, 0),
      color: tone(nwChange),
      sub: before && end && nwOf(before) ? `${pct(((nwOf(end) - nwOf(before)) / nwOf(before)) * 100, 1, true)} ${sinceLabel(c, before)}` : undefined,
    },
    { label: "Spending in period", value: usd0(spend), sub: `${spendMonths.length} month${spendMonths.length === 1 ? "" : "s"} with data` },
    { label: "Average month (complete)", value: usd0(avg), sub: `${complete.length} complete month${complete.length === 1 ? "" : "s"}` },
    { label: "Take-home in period", value: usd0(takeHome) },
    { label: "Saved in period", value: signed(saved, 0), color: tone(saved), sub: takeHome > 0 ? `${pct((saved / takeHome) * 100, 1)} of take-home` : undefined },
    { label: "Cash on hand (bank)", value: usd0(cash), sub: avg ? `${(cash / avg).toFixed(1)} months of spending` : undefined },
    { label: "Card transactions", value: String(c.txs.length), sub: `net ${usd0(cardNet)}` },
    { label: "Card credits used", value: usd0(credits) },
    { label: "Top category", value: top ? top[0] : DASH, sub: top ? `${usd0(top[1])} (${share(top[1], spend)} of spending)` : undefined },
    { label: "Highest complete month", value: highest ? monthLabel(highest.month, "long") : DASH, sub: highest ? usd0(highest.total) : undefined },
  ];
  doc.kpis(kpis, 5);
  doc.charts([netWorthLine(c), inOutColumns(c)], { height: 100, weights: [2, 3] });
  const hidden = d.settings.hidden_categories;
  const notes = [
    "Spending is card charges net of refunds and card credits, plus logged bills. Averages leave out the current month and months whose statements aren't all in.",
  ];
  if (hidden.length) notes.push(`The dashboard hides ${hidden.join(", ")} from net worth; this report includes every component.`);
  doc.note(notes.join(" "));
};

// Chart colours: each thing keeps its colour through the whole report.
const EVERYDAY = SERIES[0];
const LUMPY = SERIES[1];
const TAKE_HOME = SERIES[2];
const NET_WORTH = SERIES[6];
const OTHER_GRAY = rgb(0.72, 0.74, 0.73);
/** Net worth components, in stacking order. */
const COMPONENTS: { label: string; color: ReturnType<typeof rgb>; of: (s: Snapshot) => number }[] = [
  { label: "Brokerage", color: SERIES[0], of: (s) => s.total_brokerage },
  { label: "Bank", color: SERIES[1], of: (s) => s.total_bank },
  { label: "CDs", color: SERIES[2], of: (s) => s.total_cds },
  { label: "Retirement", color: SERIES[3], of: (s) => s.total_retirement },
];
/** Each card's colour, by its place in name order (the same in every chart). */
function cardColors(c: Ctx): Map<number, ReturnType<typeof rgb>> {
  const sorted = [...c.d.cards].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  return new Map(sorted.map((card, i) => [card.id, i < SERIES.length - 1 ? SERIES[i] : OTHER_GRAY]));
}
const monthShort = (m: string) => monthLabel(m).split(" ")[0];

/** A time axis across whole months: position of a date, and a tick per month. */
function monthAxis(months: string[]) {
  const from = Date.parse(`${months[0]}-01T00:00:00Z`);
  const [ly, lm] = months[months.length - 1].split("-").map(Number);
  const to = Date.UTC(ly, lm, 1);
  const t = (iso: string) => (Date.parse(iso.slice(0, 10) + "T00:00:00Z") - from) / (to - from);
  // With many months, label every few so the names don't collide.
  const every = Math.ceil(months.length / 12);
  const ticks = months
    .map((m, i) => ({ m, i }))
    .filter(({ i }) => i % every === 0)
    .map(({ m }) => ({ t: t(`${m}-01`) + 0.5 / months.length, label: months.length > 12 ? monthLabel(m) : monthShort(m) }));
  return { t, ticks };
}

/** Net worth through the period, one point per snapshot. */
function netWorthLine(c: Ctx, title = "Net worth") {
  const axis = monthAxis(c.months);
  return {
    kind: "line" as const,
    title,
    points: c.d.snapshots.filter((s) => c.inRange(s.date.slice(0, 7))).map((s) => ({ t: axis.t(s.date), v: nwOf(s) })),
    ticks: axis.ticks,
    color: NET_WORTH,
    format: kUsd,
  };
}

/** Take-home against spending (everyday and lumpy) for each month of the period. */
function inOutColumns(c: Ctx, title = "Take-home and spending by month") {
  const lumpyOf = (m: string) => sum(c.txs.filter((t) => t.lumpy && t.date.startsWith(m)).map((t) => t.amount));
  const spendOf = (m: string) => c.monthly.get(m)?.total ?? 0;
  const anyLumpy = c.months.some((m) => Math.abs(lumpyOf(m)) > 0.5);
  return {
    kind: "columns" as const,
    title,
    labels: c.months.map((m) => (c.months.length > 12 ? monthLabel(m) : monthShort(m))),
    series: [
      { label: "Take-home", color: TAKE_HOME, values: c.months.map(c.takeHome), stack: "in" },
      { label: anyLumpy ? "Everyday" : "Spending", color: EVERYDAY, values: c.months.map((m) => spendOf(m) - lumpyOf(m)), stack: "out" },
      ...(anyLumpy ? [{ label: "Lumpy", color: LUMPY, values: c.months.map(lumpyOf), stack: "out" }] : []),
    ],
    format: kUsd,
    faded: c.months.map((m) => !!c.monthly.get(m)?.partial || m === c.thisMonth),
  };
}

/** Spending by category over the period, largest first (card credits left out). */
function categoryTotals(c: Ctx): [string, number][] {
  const cats = new Map<string, number>();
  for (const p of c.d.catByMonth) {
    if (!c.inRange(p.month) || p.category === CARD_CREDITS) continue;
    cats.set(p.category, (cats.get(p.category) ?? 0) + p.total);
  }
  return [...cats.entries()].filter(([, v]) => v > 0.5).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Each benefit's standing in the benefit year containing the period's end. */
function benefitStanding(c: Ctx) {
  const year = c.to.slice(0, 4);
  const monthsElapsed = year === c.thisMonth.slice(0, 4) ? Number(c.thisMonth.slice(5, 7)) : 12;
  const progress = new Map(c.benefitProgress.map((p) => [p.benefit_id, p]));
  return [...c.d.benefits]
    .sort(
      (a, b) =>
        (c.cardName.get(a.card_id) ?? "").localeCompare(c.cardName.get(b.card_id) ?? "") ||
        (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id
    )
    .map((b) => {
      const p = progress.get(b.id);
      const allowance = b.period === "monthly" ? b.amount * monthsElapsed : b.amount;
      const used = p?.used ?? 0;
      return {
        id: b.id,
        name: b.name,
        card: c.cardName.get(b.card_id) ?? DASH,
        monthly: b.period === "monthly",
        allowance,
        used,
        left: Math.max(0, allowance - used),
        resets: b.period === "monthly" ? "monthly" : p ? resetLabel(p.window_end) : "Jan 1",
      };
    });
}

/** "since 10/16/26", or "since tracking began 10/16/26" for the very first snapshot. */
function sinceLabel(c: Ctx, s: Snapshot): string {
  return c.d.snapshots[0]?.date === s.date ? `since tracking began ${shortDate(s.date)}` : `since ${shortDate(s.date)}`;
}

/** Compact money for chart axes: $8.5k, $12k, -$2k. */
function kUsd(v: number): string {
  const a = Math.abs(v);
  const k = a / 1000;
  const s =
    a >= 1_000_000
      ? `$${(a / 1_000_000).toFixed(1)}m`
      : a >= 1000
        ? `$${Math.abs(k - Math.round(k)) < 0.05 ? Math.round(k) : k.toFixed(1)}k`
        : `$${Math.round(a)}`;
  return v < 0 ? `-${s}` : s;
}

const MUTED_TEXT = rgb(0.42, 0.47, 0.44);

/** Looks like a card's yearly fee (not a monthly subscription). */
const ANNUAL_FEE = /annual (membership )?fee|renewal membership fee|membership fee/i;

const yearReview: Render = (c, num, title) => {
  const { doc, d } = c;
  const year = c.to.slice(0, 4);
  const yearStart = `${year}-01-01`;
  const lastMonth = `${year}-12` < c.thisMonth ? `${year}-12` : c.thisMonth;
  // From the first month of the year with any data, so a year that began
  // partway (the first year of records) isn't padded with empty months.
  const firstData = [
    ...d.txs.map((t) => t.date.slice(0, 7)),
    ...d.snapshots.map((s) => s.date.slice(0, 7)),
    ...d.monthly.map((m) => m.month),
    ...d.income.flatMap((i) => (i.date_received ? [i.date_received.slice(0, 7)] : [])),
  ]
    .filter((m) => m.startsWith(year))
    .sort()[0];
  const months = firstData ? monthsBetween(firstData, lastMonth) : [];
  const through = lastMonth === c.thisMonth ? `through ${shortDate(c.today)}` : "full year";
  doc.section(num, title, `${year} · ${months.length ? `${monthLabel(months[0], "long").split(" ")[0]} – ${through}` : "no data"}`);
  if (!months.length) {
    doc.note(`Nothing recorded in ${year}.`);
    return;
  }
  const inYear = (m: string) => m >= months[0] && m <= lastMonth;
  const txs = d.txs.filter((t) => inYear(t.date.slice(0, 7)));
  const snaps = d.snapshots.filter((s) => s.date.startsWith(year));
  const start = d.snapshots.filter((s) => s.date < yearStart).at(-1) ?? snaps[0] ?? null;
  const end = snaps.at(-1) ?? null;
  const nwChange = start && end ? nwOf(end) - nwOf(start) : null;
  const invest = (s: Snapshot) => s.total_brokerage + s.total_retirement;
  // The snapshot a month's change is measured from: the latest month-end
  // before it, else the year's starting snapshot (records began mid-year).
  const before = (i: number): Snapshot | null => {
    for (let k = i - 1; k >= 0; k--) {
      const s = c.monthEnd.get(months[k]);
      if (s) return s;
    }
    // Records that began partway through this month count from their first day.
    return start && start.date.slice(0, 7) <= months[i] ? start : null;
  };

  const spendOf = (m: string) => c.monthly.get(m)?.total ?? 0;
  const lumpyOf = (m: string) => sum(txs.filter((t) => t.lumpy && t.date.startsWith(m)).map((t) => t.amount));
  const takeHome = sum(months.map(c.takeHome));
  const spend = sum(months.map(spendOf));
  const lumpy = sum(months.map(lumpyOf));
  const saved = takeHome - spend;
  const complete = months.map((m) => c.monthly.get(m)).filter((m): m is MonthlySpending => m != null && !m.partial && m.month < c.thisMonth);
  const avg = complete.length ? sum(complete.map((m) => m.total)) / complete.length : null;
  const credits = -sum(txs.filter((t) => t.is_card_credit).map((t) => t.amount));
  const fees = sum(txs.filter((t) => t.amount > 0 && !t.is_card_credit && ANNUAL_FEE.test(t.description)).map((t) => t.amount));
  const yearEnd = new Date(Date.UTC(Number(year) + 1, 0, 1));
  const asOf = new Date(Math.min(yearEnd.getTime(), Date.parse(c.today + "T00:00:00Z")));
  const interest = sum(
    d.cds
      .filter((cd) => cd.open_date < asOf.toISOString().slice(0, 10) && cd.maturity_date >= yearStart)
      .map((cd) => cdCurrentValue(cd, asOf) - cdCurrentValue(cd, new Date(Math.max(Date.parse(yearStart + "T00:00:00Z"), Date.parse(cd.open_date + "T00:00:00Z")))))
  );
  const paychecks = d.income.filter((i) => i.frequency === "paycheck" && i.date_received?.startsWith(year));

  doc.kpis(
    [
      {
        label: "Net worth",
        value: usd0(end ? nwOf(end) : null),
        sub: start ? `from ${usd0(nwOf(start))} on ${shortDate(start.date)}` : undefined,
      },
      {
        label: "Net worth change",
        value: signed(nwChange, 0),
        color: tone(nwChange),
        sub: start && end && nwOf(start) ? pct(((nwOf(end) - nwOf(start)) / nwOf(start)) * 100, 1, true) : undefined,
      },
      { label: "Take-home", value: usd0(takeHome), sub: `${paychecks.length} paycheck${paychecks.length === 1 ? "" : "s"} logged` },
      { label: "Spent", value: usd0(spend), sub: avg != null ? `${usd0(avg)} an average complete month` : undefined },
      { label: "Saved", value: signed(saved, 0), color: tone(saved), sub: takeHome > 0 ? `${pct((saved / takeHome) * 100, 1)} of take-home` : undefined },
      {
        label: "Investments",
        value: start && end ? signed(invest(end) - invest(start), 0) : DASH,
        color: start && end ? tone(invest(end) - invest(start)) : undefined,
        sub: "brokerage + retirement",
      },
      { label: "CD interest", value: usd0(interest), sub: `${d.cds.length} CD${d.cds.length === 1 ? "" : "s"}` },
      {
        label: "Everyday / lumpy",
        value: lumpy ? `${usd0(spend - lumpy)} / ${usd0(lumpy)}` : usd0(spend),
        sub: lumpy ? `${share(lumpy, spend)} of spending was lumpy` : "nothing marked lumpy",
      },
      { label: "Card credits used", value: usd0(credits), sub: `${usd0(fees)} in annual fees` },
      { label: "Card transactions", value: String(txs.length), sub: `across ${new Set(txs.map((t) => t.card_id)).size} cards` },
    ],
    5
  );

  // The two pictures of the year: money in against money out each month,
  // and net worth through it.
  const short = (m: string) => monthLabel(m).split(" ")[0];
  const nwPoints = (() => {
    const from = Date.parse(`${months[0]}-01T00:00:00Z`);
    const [ly, lm] = lastMonth.split("-").map(Number);
    const to = Date.UTC(ly, lm, 1);
    return {
      points: d.snapshots
        .filter((s) => inYear(s.date.slice(0, 7)))
        .map((s) => ({ t: (Date.parse(s.date + "T00:00:00Z") - from) / (to - from), v: nwOf(s) })),
      ticks: months.map((m) => ({ t: (Date.parse(`${m}-01T00:00:00Z`) - from) / (to - from) + 0.5 / months.length, label: short(m) })),
    };
  })();
  doc.charts(
    [
      {
        kind: "columns",
        title: "Take-home and spending by month",
        labels: months.map(short),
        series: [
          { label: "Take-home", color: TAKE_HOME, values: months.map(c.takeHome), stack: "in" },
          { label: "Everyday", color: EVERYDAY, values: months.map((m) => spendOf(m) - lumpyOf(m)), stack: "out" },
          { label: "Lumpy", color: LUMPY, values: months.map(lumpyOf), stack: "out" },
        ],
        format: kUsd,
        faded: months.map((m) => !!c.monthly.get(m)?.partial || m === c.thisMonth),
      },
      { kind: "line", title: "Net worth", ...nwPoints, color: NET_WORTH, format: kUsd },
    ],
    { height: 112, weights: [3, 2] }
  );

  // Month by month.
  const rows: Row[] = months.map((m, i) => {
    const th = c.takeHome(m);
    const sp = spendOf(m);
    const lp = lumpyOf(m);
    const nw = c.monthEnd.get(m);
    const prev = before(i);
    const change = nw && prev ? nwOf(nw) - nwOf(prev) : null;
    const partial = c.monthly.get(m)?.partial || m === c.thisMonth;
    return {
      cells: [
        `${monthLabel(m)}${partial ? " *" : ""}`, usd0(th), usd0(sp), usd0(sp - lp), lp ? usd0(lp) : DASH,
        signed(th - sp, 0), th > 0 ? pct(((th - sp) / th) * 100, 0) : DASH, nw ? usd0(nwOf(nw)) : DASH, signed(change, 0),
      ],
      colors: [, , , , , tone(th - sp), , , tone(change)],
    };
  });
  rows.push({
    cells: [
      "Year", usd0(takeHome), usd0(spend), usd0(spend - lumpy), lumpy ? usd0(lumpy) : DASH, signed(saved, 0),
      takeHome > 0 ? pct((saved / takeHome) * 100, 0) : DASH, end ? usd0(nwOf(end)) : DASH, signed(nwChange, 0),
    ],
    style: "total",
    colors: [, , , , , tone(saved), , , tone(nwChange)],
  });
  doc.table({
    title: "Month by month",
    columns: [
      { label: "Month", w: 7 }, { label: "Take-home", w: 8, align: "right" }, { label: "Spent", w: 8, align: "right" },
      { label: "Everyday", w: 8, align: "right" }, { label: "Lumpy", w: 7, align: "right" }, { label: "Saved", w: 8, align: "right" },
      { label: "Rate", w: 5, align: "right" }, { label: "Net worth", w: 9, align: "right" }, { label: "Change", w: 8, align: "right" },
    ],
    rows,
  });

  // Where it went, and the year's notable moments.
  const cats = new Map<string, number>();
  for (const p of d.catByMonth) {
    if (!inYear(p.month) || p.category === CARD_CREDITS) continue;
    cats.set(p.category, (cats.get(p.category) ?? 0) + p.total);
  }
  const catList = [...cats.entries()].filter(([, v]) => v > 0.5).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const merch = new Map<string, { net: number; n: number }>();
  for (const t of txs) {
    if (t.is_card_credit) continue;
    const name = merchantName(merchantKey(t.description) || t.description.toLowerCase());
    const a = merch.get(name) ?? { net: 0, n: 0 };
    a.net += t.amount;
    if (t.amount > 0) a.n++;
    merch.set(name, a);
  }
  const frequent = [...merch.entries()].sort((a, b) => b[1].n - a[1].n || b[1].net - a[1].net)[0];
  // A charge refunded in full within 60 days (a rebooked hotel) isn't one.
  const dayOf = (iso: string) => Date.parse(iso + "T00:00:00Z") / 86_400_000;
  const refunded = new Set<number>();
  for (const r of txs) {
    if (r.amount >= 0) continue;
    const match = txs.find(
      (t) => t.amount > 0 && !refunded.has(t.id) && t.card_id === r.card_id &&
        Math.abs(t.amount + r.amount) < 0.005 && Math.abs(dayOf(t.date) - dayOf(r.date)) <= 60
    );
    if (match) refunded.add(match.id);
  }
  const biggestCharge = [...txs]
    .filter((t) => !t.is_card_credit && !refunded.has(t.id))
    .sort((a, b) => b.amount - a.amount || a.date.localeCompare(b.date))[0];
  const byTotal = [...complete].sort((a, b) => b.total - a.total || a.month.localeCompare(b.month));
  const nwMoves = months
    .map((m, i) => {
      const nw = c.monthEnd.get(m);
      const prev = before(i);
      return nw && prev ? { m, v: nwOf(nw) - nwOf(prev) } : null;
    })
    // Finished months only: one still under way hasn't had its say.
    .filter((x): x is { m: string; v: number } => x != null && x.m < c.thisMonth)
    .sort((a, b) => b.v - a.v);
  const highlights: [string, string][] = [
    ["Biggest spending month", byTotal[0] ? `${monthLabel(byTotal[0].month, "long")} · ${usd0(byTotal[0].total)}` : DASH],
    ["Lightest month", byTotal.length > 1 ? `${monthLabel(byTotal.at(-1)!.month, "long")} · ${usd0(byTotal.at(-1)!.total)}` : DASH],
    ["Best month for net worth", nwMoves[0] ? `${monthLabel(nwMoves[0].m, "long")} · ${signed(nwMoves[0].v, 0)}` : DASH],
    ["Toughest month", nwMoves.length > 1 ? `${monthLabel(nwMoves.at(-1)!.m, "long")} · ${signed(nwMoves.at(-1)!.v, 0)}` : DASH],
    [
      "Largest single charge",
      biggestCharge
        ? `${usd0(biggestCharge.amount)} · ${merchantName(merchantKey(biggestCharge.description) || biggestCharge.description.toLowerCase())} (${shortDate(biggestCharge.date)})`
        : DASH,
    ],
    ["Most visited", frequent ? `${frequent[0]} · ${frequent[1].n} times` : DASH],
    ["Top category", catList[0] ? `${catList[0][0]} · ${share(catList[0][1], spend)} of spending` : DASH],
  ];
  // Each card's year: charges, what came back, and what's left.
  const perCard = [...new Set(txs.map((t) => t.card_id))]
    .map((id) => {
      const mine = txs.filter((t) => t.card_id === id);
      const charges = sum(mine.filter((t) => t.amount > 0 && !t.is_card_credit).map((t) => t.amount));
      const refunds = sum(mine.filter((t) => t.amount < 0 && !t.is_card_credit).map((t) => t.amount));
      const cardCredits = sum(mine.filter((t) => t.is_card_credit).map((t) => t.amount));
      return { name: c.cardName.get(id) ?? "Card", charges, refunds, credits: cardCredits, net: charges + refunds + cardCredits, n: mine.length };
    })
    .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  const cardNet = sum(perCard.map((x) => x.net));

  doc.charts(
    [
      {
        kind: "hbars",
        title: "Where the money went",
        items: catList.slice(0, 8).map(([k, v]) => ({ label: k, value: v, note: share(v, spend) })),
        color: EVERYDAY,
        format: usd0,
      },
      {
        kind: "hbars",
        title: "Spending by card (net)",
        items: perCard.map((x) => ({ label: x.name, value: x.net, note: share(x.net, cardNet) })),
        color: NET_WORTH,
        format: usd0,
      },
    ],
    { height: 0 }
  );

  const cardRows: Row[] = perCard.map((x) => ({
    cells: [x.name, usd0(x.charges), usd0(x.refunds), usd0(x.credits), usd0(x.net), String(x.n)],
    colors: [, , x.refunds ? GREEN : undefined, x.credits ? GREEN : undefined],
  }));
  if (perCard.length > 1) {
    cardRows.push({
      cells: [
        "All cards", usd0(sum(perCard.map((x) => x.charges))), usd0(sum(perCard.map((x) => x.refunds))),
        usd0(sum(perCard.map((x) => x.credits))), usd0(cardNet), String(sum(perCard.map((x) => x.n))),
      ],
      style: "total",
    });
  }
  doc.sideBySide(
    [
      {
        title: "Card totals",
        columns: [
          { label: "Card", w: 13 }, { label: "Charges", w: 7, align: "right" }, { label: "Refunds", w: 7, align: "right" },
          { label: "Credits", w: 7, align: "right" }, { label: "Net", w: 7, align: "right" }, { label: "Txns", w: 4, align: "right" },
        ],
        rows: cardRows,
        empty: "No card transactions.",
      },
      {
        title: "Highlights",
        columns: [{ label: "", w: 10 }, { label: "", w: 16 }],
        rows: highlights.map(([k, v]) => ({ cells: [k, v] })),
      },
    ],
    [45, 40]
  );

  // The largest charges of the year, leaving out any refunded in full.
  const top = [...txs]
    .filter((t) => t.amount > 0 && !t.is_card_credit && !refunded.has(t.id))
    .sort((a, b) => b.amount - a.amount || a.date.localeCompare(b.date) || a.id - b.id)
    .slice(0, 20);
  doc.table({
    title: "Top transactions",
    columns: [
      { label: "Date", w: 5.5 }, { label: "Card", w: 8.5 }, { label: "Description", w: 19 },
      { label: "Category", w: 7.5 }, { label: "Amount", w: 6, align: "right" },
    ],
    rows: top.map((t, i) => ({
      cells: [
        shortDate(t.date),
        // Two words name a card well enough here: "Chase Sapphire", "AMEX Gold".
        (c.cardName.get(t.card_id) ?? DASH).split(/\s+/).slice(0, 2).join(" "),
        `${i + 1}. ${t.description}`,
        t.category,
        usd0(t.amount),
      ],
      colors: [, , , , t.lumpy ? LUMPY : undefined],
    })),
    flow: 2,
    empty: "No card charges this year.",
  });
  doc.note(
    `* months still in progress or whose card statements aren't all in; averages and highlights use complete months only, and those months are drawn faint. Lumpy is spending marked lumpy in Manage (trips, annual fees, one-offs). Investments change includes money you added, not just market growth. Top transactions leave out ${refunded.size} charge${refunded.size === 1 ? "" : "s"} refunded in full.`
  );
};

const networth: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, "Last snapshot of each month");
  const cols: Column[] = [
    { label: "Month", w: 9 }, { label: "As of", w: 9 }, { label: "Net worth", w: 11, align: "right" },
    { label: "Brokerage", w: 10, align: "right" }, { label: "Bank", w: 10, align: "right" }, { label: "CDs", w: 10, align: "right" },
    { label: "Retirement", w: 10, align: "right" }, { label: "Change", w: 10, align: "right" }, { label: "Change %", w: 7, align: "right" },
  ];
  const prevOf = (m: string) => {
    for (let k = d.snapshots.length - 1; k >= 0; k--) if (d.snapshots[k].date.slice(0, 7) < m) return d.snapshots[k];
    return null;
  };
  const rows: Row[] = [];
  for (const m of c.months) {
    const s = c.monthEnd.get(m);
    if (!s) {
      rows.push({ cells: [monthLabel(m), DASH, "no snapshot", "", "", "", "", "", ""], style: "note" });
      continue;
    }
    const p = prevOf(m);
    const ch = p ? nwOf(s) - nwOf(p) : null;
    rows.push({
      cells: [
        monthLabel(m), shortDate(s.date), usd0(nwOf(s)), usd0(s.total_brokerage), usd0(s.total_bank),
        usd0(s.total_cds), usd0(s.total_retirement), signed(ch, 0), p && nwOf(p) ? pct(((nwOf(s) - nwOf(p)) / nwOf(p)) * 100, 1, true) : DASH,
      ],
      colors: [, , , , , , , tone(ch), tone(ch)],
    });
  }
  const inPeriod = d.snapshots.filter((s) => c.inRange(s.date.slice(0, 7)));
  const start = prevOf(c.from) ?? inPeriod[0];
  const end = inPeriod.at(-1);
  if (start && end) {
    const dv = (f: (s: Snapshot) => number) => signed(f(end) - f(start), 0);
    rows.push({
      cells: [
        "Period change", sinceLabel(c, start).replace("tracking began ", ""), dv(nwOf), dv((s) => s.total_brokerage), dv((s) => s.total_bank),
        dv((s) => s.total_cds), dv((s) => s.total_retirement), "", nwOf(start) ? pct(((nwOf(end) - nwOf(start)) / nwOf(start)) * 100, 1, true) : DASH,
      ],
      style: "total",
    });
  }
  const ended = c.months.filter((m) => c.monthEnd.has(m));
  doc.charts(
    [
      netWorthLine(c, "Net worth, every snapshot"),
      {
        kind: "columns",
        title: "What it's made of, at each month-end",
        labels: ended.map(monthShort),
        series: COMPONENTS.map((k) => ({ label: k.label, color: k.color, values: ended.map((m) => k.of(c.monthEnd.get(m)!)), stack: "nw" })),
        format: kUsd,
      },
    ],
    { height: 110, weights: [1, 1] }
  );
  doc.table({ columns: cols, rows });
};

const accounts: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, `Balances as of ${shortDate(c.today)}`);
  const cols: Column[] = [
    { label: "Account", w: 20 }, { label: "Institution", w: 14 }, { label: "Balance", w: 11, align: "right" },
    { label: "Valued from", w: 13 }, { label: "APY", w: 6, align: "right" }, { label: "Updated", w: 8, align: "right" },
  ];
  const valued = new Set(c.holdingRows.filter((h) => h.account_id != null && h.value != null).map((h) => h.account_id));
  const rows: Row[] = [];
  let grand = 0;
  for (const type of TYPE_ORDER) {
    const list = d.accounts
      .filter((a) => a.type === type)
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
    // Holdings with no account count as brokerage, grouped by broker.
    const brokers =
      type === "brokerage"
        ? [...new Set(c.holdingRows.filter((h) => h.account_id == null).map((h) => h.broker?.trim() || "Brokerage"))].sort()
        : [];
    if (!list.length && !brokers.length) continue;
    const vals = list.map((a) => c.accountValue(a) ?? 0);
    const brokerVals = brokers.map((b) =>
      sum(c.holdingRows.filter((h) => h.account_id == null && (h.broker?.trim() || "Brokerage") === b).map((h) => h.value ?? 0))
    );
    const subtotal = sum(vals) + sum(brokerVals);
    grand += subtotal;
    rows.push({ cells: [TYPE_LABEL[type], "", usd(subtotal), "", "", ""], style: "group" });
    list.forEach((a, i) =>
      rows.push({
        cells: [
          a.name, a.institution || DASH, usd(vals[i]),
          valued.has(a.id) ? "Holdings" : a.last_balance == null ? "No balance" : "Manual balance",
          a.apy == null ? DASH : pct(a.apy, 2), shortDate(valued.has(a.id) ? c.today : a.balance_updated_at),
        ],
      })
    );
    brokers.forEach((b, i) => rows.push({ cells: [b, "Holdings without an account", usd(brokerVals[i]), "Holdings", DASH, shortDate(c.today)] }));
  }
  if (rows.length) rows.push({ cells: ["All accounts", "", usd(grand), "", "", ""], style: "total" });
  const balances = d.accounts
    .map((a) => ({ a, v: c.accountValue(a) ?? 0 }))
    .filter((x) => x.v > 0.5)
    .sort((x, y) => y.v - x.v || x.a.name.localeCompare(y.a.name) || x.a.id - y.a.id);
  const byType = TYPE_ORDER.map((type, i) => ({
    label: TYPE_LABEL[type],
    value: sum(balances.filter((x) => x.a.type === type).map((x) => x.v)),
    color: SERIES[[1, 0, 3, 2][i]],
  }));
  if (balances.length) {
    doc.charts(
      [
        {
          kind: "hbars",
          title: "Largest balances",
          items: balances.slice(0, 8).map((x) => ({ label: x.a.name, value: x.v, note: share(x.v, grand) })),
          color: SERIES[0],
          format: usd0,
        },
        { kind: "donut", title: "By account type", items: byType, format: usd0, center: { value: kUsd(grand), label: "in accounts" } },
      ],
      { height: 80, weights: [3, 2] }
    );
  }
  doc.table({ columns: cols, rows, empty: "No accounts." });
  if (d.cds.length) doc.note("CDs are listed in their own section and aren't included in the total above.");
};

const holdings: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, `Prices as of the latest refresh`);
  const cols: Column[] = [
    { label: "Ticker", w: 7 }, { label: "Shares", w: 8, align: "right" }, { label: "Price", w: 8, align: "right" },
    { label: "Value", w: 9, align: "right" }, { label: "Cost basis", w: 9, align: "right" }, { label: "Gain", w: 9, align: "right" },
    { label: "Gain %", w: 6, align: "right" }, { label: "Weight", w: 6, align: "right" }, { label: "Day %", w: 6, align: "right" },
    { label: "Industry", w: 15 }, { label: "Bought", w: 7, align: "right" },
  ];
  const total = sum(c.holdingRows.map((h) => h.value ?? 0));
  const groups: { label: string; rows: HoldingRow[] }[] = [];
  const accountsSorted = [...d.accounts].sort(
    (a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name) || a.id - b.id
  );
  for (const a of accountsSorted) {
    const rows = c.holdingRows.filter((h) => h.account_id === a.id);
    if (rows.length) groups.push({ label: `${a.name}${a.institution ? ` · ${a.institution}` : ""}`, rows });
  }
  const known = new Set(d.accounts.map((a) => a.id));
  const loose = c.holdingRows.filter((h) => h.account_id == null || !known.has(h.account_id));
  for (const b of [...new Set(loose.map((h) => h.broker?.trim() || "Brokerage"))].sort()) {
    groups.push({ label: `${b} (no account)`, rows: loose.filter((h) => (h.broker?.trim() || "Brokerage") === b) });
  }
  const rows: Row[] = [];
  let anyManual = false;
  for (const g of groups) {
    g.rows.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.ticker.localeCompare(b.ticker) || a.id - b.id);
    const gv = sum(g.rows.map((h) => h.value ?? 0));
    const gc = sum(g.rows.map((h) => h.cost ?? 0));
    const gGain = sum(g.rows.map((h) => (h.value != null && h.cost != null && h.ticker !== "CASH" ? h.value - h.cost : 0)));
    rows.push({
      cells: [g.label, "", "", usd(gv), gc ? usd(gc) : "", gc ? signed(gGain) : "", "", share(gv, total), "", "", ""],
      style: "group",
      colors: [, , , , , tone(gGain)],
    });
    for (const h of g.rows) {
      const gain = h.value != null && h.cost != null && h.ticker !== "CASH" ? h.value - h.cost : null;
      anyManual ||= h.manual;
      rows.push({
        cells: [
          h.ticker,
          h.shares.toLocaleString("en-US", { maximumFractionDigits: 4 }),
          h.price == null ? DASH : `${usd(h.price)}${h.manual ? "*" : ""}`,
          usd(h.value), usd(h.cost), signed(gain),
          gain != null && h.cost ? pct((gain / h.cost) * 100, 1, true) : DASH,
          h.value != null ? share(h.value, total) : DASH,
          pct(h.dayPct, 2, true),
          h.ticker === "CASH" ? "Cash" : h.industry == null ? "Not looked up" : h.industry || "Fund / ETF",
          shortDate(h.purchase_date),
        ],
        colors: [, , , , , tone(gain), tone(gain), , tone(h.dayPct)],
      });
    }
  }
  if (rows.length) {
    const cost = sum(c.holdingRows.map((h) => h.cost ?? 0));
    const gain = sum(c.holdingRows.map((h) => (h.value != null && h.cost != null && h.ticker !== "CASH" ? h.value - h.cost : 0)));
    rows.push({ cells: [`${c.holdingRows.length} positions`, "", "", usd(total), usd(cost), signed(gain), "", "100.0%", "", "", ""], style: "total" });
  }
  const byTicker = new Map<string, { ticker: string; value: number; cost: number; costed: number }>();
  for (const h of c.holdingRows) {
    if (h.value == null || h.value <= 0) continue;
    const a = byTicker.get(h.ticker) ?? { ticker: h.ticker, value: 0, cost: 0, costed: 0 };
    a.value += h.value;
    // Gain only counts positions with a cost basis.
    if (h.cost != null && h.cost > 0 && h.ticker !== "CASH") {
      a.cost += h.cost;
      a.costed += h.value;
    }
    byTicker.set(h.ticker, a);
  }
  const tickers = [...byTicker.values()];
  const gains = tickers
    .filter((t) => t.cost > 0)
    .map((t) => ({ t, g: t.costed - t.cost }))
    .sort((a, b) => Math.abs(b.g) - Math.abs(a.g) || a.t.ticker.localeCompare(b.t.ticker))
    .slice(0, 12)
    .sort((a, b) => b.g - a.g || a.t.ticker.localeCompare(b.t.ticker));
  const biggest = tickers.sort((a, b) => b.value - a.value || a.ticker.localeCompare(b.ticker)).slice(0, 12);
  if (biggest.length) {
    doc.charts(
      [
        {
          kind: "diverge",
          title: "Gain or loss on cost, largest moves (all accounts)",
          items: gains.map(({ t, g }) => ({ label: t.ticker, value: g, note: pct((g / t.cost) * 100, 1, true) })),
          format: (v) => signed(v, 0),
        },
        {
          kind: "hbars",
          title: "Largest positions (all accounts)",
          items: biggest.map((t) => ({ label: t.ticker, value: t.value, note: share(t.value, total) })),
          color: SERIES[0],
          format: usd0,
        },
      ],
      { height: 0 }
    );
  }
  doc.table({ columns: cols, rows, empty: "No holdings." });
  if (anyManual) doc.note("* Manually entered price (no live quote). Gain leaves out positions with no cost basis and cash.");
};

const allocation: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, "Latest values");
  const latest = d.snapshots.at(-1);
  const comps: [string, number][] = latest
    ? [["Brokerage", latest.total_brokerage], ["Bank", latest.total_bank], ["CDs", latest.total_cds], ["Retirement", latest.total_retirement]]
    : [];
  const nw = latest ? nwOf(latest) : 0;
  const byType: TableSpec = {
    title: "By component",
    columns: [{ label: "Component", w: 10 }, { label: "Value", w: 9, align: "right" }, { label: "Share", w: 6, align: "right" }],
    rows: [
      ...comps.map(([k, v]) => ({ cells: [k, usd0(v), share(v, nw)] })),
      ...(comps.length ? [{ cells: ["Net worth", usd0(nw), "100.0%"], style: "total" as const }] : []),
    ],
    empty: "No snapshots yet.",
  };
  const priced = c.holdingRows.filter((h) => h.value != null && h.value > 0);
  const total = sum(priced.map((h) => h.value!));
  const top = (m: Map<string, number>, n: number): Row[] => {
    const sorted = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const shown = sorted.slice(0, n).map(([k, v]) => ({ cells: [k, usd0(v), share(v, total)] }));
    const rest = sorted.slice(n);
    if (rest.length) {
      const v = sum(rest.map((r) => r[1]));
      shown.push({ cells: [`${rest.length} others`, usd0(v), share(v, total)] });
    }
    return shown;
  };
  const ind = new Map<string, number>();
  const tick = new Map<string, number>();
  for (const h of priced) {
    const k = h.ticker === "CASH" ? "Cash" : h.industry == null ? "Not looked up" : h.industry || "Fund / ETF";
    ind.set(k, (ind.get(k) ?? 0) + h.value!);
    tick.set(h.ticker, (tick.get(h.ticker) ?? 0) + h.value!);
  }
  const totalRow: Row[] = priced.length ? [{ cells: ["All holdings", usd0(total), "100.0%"], style: "total" }] : [];
  const topSlices = (m: Map<string, number>, n: number) => {
    const sorted = [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const items = sorted.slice(0, n).map(([k, v], i) => ({ label: k, value: v, color: SERIES[i] }));
    const rest = sum(sorted.slice(n).map(([, v]) => v));
    if (rest > 0.5) items.push({ label: `${sorted.length - n} others`, value: rest, color: OTHER_GRAY });
    return items;
  };
  doc.charts(
    [
      {
        kind: "donut",
        title: "Net worth by component",
        items: comps.map(([k, v]) => ({ label: k, value: v, color: COMPONENTS.find((x) => x.label === k)!.color })),
        format: usd0,
        center: { value: kUsd(nw), label: "net worth" },
      },
      { kind: "donut", title: "Holdings by industry", items: topSlices(ind, 6), format: usd0, center: { value: kUsd(total), label: "invested" } },
    ],
    { height: 84 }
  );
  doc.sideBySide(
    [
      byType,
      {
        title: "Holdings by industry",
        columns: [{ label: "Industry", w: 14 }, { label: "Value", w: 8, align: "right" }, { label: "Share", w: 6, align: "right" }],
        rows: [...top(ind, 12), ...totalRow],
        empty: "No priced holdings.",
      },
      {
        title: "Largest positions",
        columns: [{ label: "Ticker", w: 8 }, { label: "Value", w: 8, align: "right" }, { label: "Share", w: 6, align: "right" }],
        rows: [...top(tick, 12), ...totalRow],
        empty: "No priced holdings.",
      },
    ],
    [25, 28, 22]
  );
};

const cds: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, `Values as of ${shortDate(c.today)}`);
  const cols: Column[] = [
    { label: "Bank", w: 16 }, { label: "Principal", w: 10, align: "right" }, { label: "APY", w: 6, align: "right" },
    { label: "Opened", w: 8, align: "right" }, { label: "Matures", w: 8, align: "right" }, { label: "Term", w: 6, align: "right" },
    { label: "Value today", w: 10, align: "right" }, { label: "At maturity", w: 10, align: "right" },
    { label: "Interest", w: 9, align: "right" }, { label: "Status", w: 10, align: "right" },
  ];
  const now = new Date(c.today + "T12:00:00Z");
  const list = [...d.cds].sort((a, b) => a.maturity_date.localeCompare(b.maturity_date) || a.id - b.id);
  const rows: Row[] = list.map((cd) => {
    const today = cdCurrentValue(cd, now);
    const mat = cdMaturityValue(cd);
    const days = Math.round((Date.parse(cd.maturity_date + "T00:00:00Z") - Date.parse(c.today + "T00:00:00Z")) / 86_400_000);
    return {
      cells: [
        cd.bank_name, usd(cd.principal), pct(cd.apy, 2), shortDate(cd.open_date), shortDate(cd.maturity_date),
        cd.term_months ? `${cd.term_months} mo` : DASH, usd(today), usd(mat), usd(mat - cd.principal),
        days <= 0 ? "Matured" : `${days} days left`,
      ],
    };
  });
  if (rows.length) {
    rows.push({
      cells: [
        `${list.length} CDs`, usd(sum(list.map((x) => x.principal))), "", "", "", "",
        usd(sum(list.map((x) => cdCurrentValue(x, now)))), usd(sum(list.map(cdMaturityValue))),
        usd(sum(list.map((x) => cdMaturityValue(x) - x.principal))), "",
      ],
      style: "total",
    });
  }
  if (list.length) {
    const t0 = Math.min(...list.map((x) => Date.parse(x.open_date + "T00:00:00Z")));
    const t1 = Math.max(...list.map((x) => Date.parse(x.maturity_date + "T00:00:00Z")), Date.parse(c.today + "T00:00:00Z"));
    const at = (iso: string) => (Date.parse(iso + "T00:00:00Z") - t0) / (t1 - t0 || 1);
    // A tick each quarter (or each year, for a long ladder).
    const ticks: { t: number; label: string }[] = [];
    const step = t1 - t0 > 3 * 365 * 86_400_000 ? 12 : 3;
    const startD = new Date(t0);
    for (let k = 0; k < 40; k++) {
      const d = new Date(Date.UTC(startD.getUTCFullYear(), Math.floor(startD.getUTCMonth() / step) * step + (k + 1) * step, 1));
      if (d.getTime() > t1) break;
      const iso = d.toISOString().slice(0, 10);
      ticks.push({ t: at(iso), label: step === 12 ? iso.slice(0, 4) : monthLabel(iso.slice(0, 7)) });
    }
    doc.charts(
      [
        {
          kind: "timeline",
          title: "CD ladder: open to maturity",
          items: list.map((cd) => ({
            label: cd.bank_name,
            start: at(cd.open_date),
            end: at(cd.maturity_date),
            note: `${usd0(cdMaturityValue(cd))} · ${shortDate(cd.maturity_date)}`,
            color: cd.maturity_date <= c.today ? OTHER_GRAY : SERIES[2],
          })),
          ticks,
          marker: { t: at(c.today), label: "Today" },
        },
      ],
      { height: 0 }
    );
  }
  doc.table({ columns: cols, rows, empty: "No CDs." });
};

const spendingMonthly: Render = (c, num, title) => {
  const { doc } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const complete = completeMonths(c);
  const avg = complete.length ? sum(complete.map((m) => m.total)) / complete.length : null;
  const cols: Column[] = [
    { label: "Month", w: 12 }, { label: "Cards", w: 10, align: "right" }, { label: "Bills", w: 10, align: "right" },
    { label: "Total", w: 10, align: "right" }, { label: "vs average", w: 10, align: "right" }, { label: "Take-home", w: 10, align: "right" },
    { label: "Status", w: 16 },
  ];
  const rows: Row[] = c.months.map((month) => {
    const m = c.monthly.get(month);
    const status = !m ? "No spending recorded" : month === c.thisMonth ? "Current month" : m.partial ? "Partial: statements not all in" : "Complete";
    const vs = m && avg ? ((m.total - avg) / avg) * 100 : null;
    return {
      cells: [monthLabel(month, "long"), m ? usd(m.cards) : DASH, m ? usd(m.bills) : DASH, m ? usd(m.total) : DASH, pct(vs, 1, true), usd(c.takeHome(month)), status],
      colors: [, , , , vs == null ? undefined : vs > 0 ? RED : GREEN],
      style: m ? "normal" : "note",
    };
  });
  const ms = c.months.map((m) => c.monthly.get(m)).filter((m): m is MonthlySpending => m != null);
  rows.push({
    cells: ["Total", usd(sum(ms.map((m) => m.cards))), usd(sum(ms.map((m) => m.bills))), usd(sum(ms.map((m) => m.total))), "", usd(sum(c.months.map(c.takeHome))), ""],
    style: "total",
  });
  rows.push({
    cells: [
      `Average (${complete.length} complete)`,
      complete.length ? usd(sum(complete.map((m) => m.cards)) / complete.length) : DASH,
      complete.length ? usd(sum(complete.map((m) => m.bills)) / complete.length) : DASH,
      usd(avg), "", "", "",
    ],
    style: "subtotal",
  });
  doc.charts(
    [
      {
        kind: "columns",
        title: "Spending by month",
        labels: c.months.map(monthShort),
        series: [
          { label: "Cards", color: SERIES[0], values: c.months.map((m) => c.monthly.get(m)?.cards ?? 0), stack: "s" },
          { label: "Bills", color: SERIES[1], values: c.months.map((m) => c.monthly.get(m)?.bills ?? 0), stack: "s" },
        ],
        format: kUsd,
        faded: c.months.map((m) => !!c.monthly.get(m)?.partial || m === c.thisMonth),
        reference: avg != null ? { value: avg, label: "average" } : undefined,
      },
    ],
    { height: 100 }
  );
  doc.table({ columns: cols, rows });
};

/** Category label → spend per month in range, plus manual card totals. */
function categoryMatrix(c: Ctx) {
  const byCat = new Map<string, Map<string, number>>();
  for (const p of c.d.catByMonth) {
    if (!c.inRange(p.month)) continue;
    const m = byCat.get(p.category) ?? new Map<string, number>();
    m.set(p.month, (m.get(p.month) ?? 0) + p.total);
    byCat.set(p.category, m);
  }
  // Card totals entered by hand have no category.
  for (const x of c.d.activity.monthly) {
    if (x.card_id == null || !c.inRange(x.month)) continue;
    const label = "Card totals entered by hand";
    const m = byCat.get(label) ?? new Map<string, number>();
    m.set(x.month, (m.get(x.month) ?? 0) + x.amount);
    byCat.set(label, m);
  }
  return byCat;
}

const spendingCategories: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const byCat = categoryMatrix(c);
  const total = sum([...byCat.values()].flatMap((m) => [...m.values()]));
  const nMonths = c.months.length;
  const groups = d.taxonomy.groups.map((g) => ({
    name: g.name,
    cats: d.taxonomy.categories.filter((x) => x.group_id === g.id).map((x) => x.name),
  }));
  const known = new Set(groups.flatMap((g) => g.cats));
  const extra = ["Uncategorized", CARD_CREDITS, "Card totals entered by hand"];
  const other = [...byCat.keys()].filter((k) => !known.has(k) && !extra.includes(k)).sort();
  groups.push({ name: "Other", cats: [...extra.filter((k) => k !== "Card totals entered by hand" || byCat.has(k)), ...other] });

  // Heat map of the biggest categories over the latest 12 months, and the
  // groups' shares beside it.
  const heatMonths = c.months.slice(-MONTHS_PER_TABLE);
  const heatCats = [...byCat.entries()]
    .filter(([k]) => k !== CARD_CREDITS)
    .map(([k, m]) => [k, sum([...m.values()])] as const)
    .filter(([, v]) => v > 0.5)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 14)
    .map(([k]) => k);
  const groupTotals = groups
    .filter((g) => g.name !== "Other")
    .map((g) => ({ label: g.name, value: sum(g.cats.flatMap((k) => [...(byCat.get(k)?.values() ?? [])])) }))
    .filter((g) => g.value > 0.5)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  if (heatCats.length) {
    doc.charts(
      [
        {
          kind: "heat",
          title: "Category by month (darker = more)",
          rows: heatCats,
          cols: heatMonths.map(monthShort),
          values: heatCats.map((k) => heatMonths.map((m) => byCat.get(k)?.get(m) ?? null)),
          format: kUsd,
        },
        {
          kind: "hbars",
          title: "By group",
          items: groupTotals.map((g) => ({ label: g.label, value: g.value, note: share(g.value, total) })),
          color: SERIES[0],
          format: usd0,
        },
      ],
      { height: 0, weights: [3, 1.6] }
    );
  }
  const parts = chunks(c.months, MONTHS_PER_TABLE);
  parts.forEach((months, idx) => {
    const cols: Column[] = [
      { label: "Category", w: 15 },
      ...months.map((m) => ({ label: monthLabel(m), w: 6.2, align: "right" as const })),
      { label: "Total", w: 7.5, align: "right" }, { label: "Avg / mo", w: 6.6, align: "right" }, { label: "Share", w: 5, align: "right" },
    ];
    const rows: Row[] = [];
    const line = (label: string, cats: string[], style: Row["style"]) => {
      const per = months.map((m) => sum(cats.map((k) => byCat.get(k)?.get(m) ?? 0)));
      const t = sum(cats.flatMap((k) => [...(byCat.get(k)?.values() ?? [])]));
      rows.push({ cells: [label, ...per.map(cell0), cell0(t), cell0(t / nMonths), share(t, total)], style });
    };
    for (const g of groups) {
      if (!g.cats.length) continue;
      line(g.name, g.cats, "group");
      for (const k of g.cats) line(k, [k], "normal");
    }
    line("Total spending", [...byCat.keys()], "total");
    doc.table({
      columns: cols,
      rows,
      title: parts.length > 1 ? `${monthLabel(months[0], "long")} – ${monthLabel(months.at(-1)!, "long")}` : undefined,
    });
    if (idx < parts.length - 1) doc.spacer(2);
  });
  doc.note("Card credits reimburse spending in other categories, so they're kept apart (usually negative). Bills count under their own category.");
};

const budgets: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const byCat = categoryMatrix(c);
  const catName = new Map(d.taxonomy.categories.map((x) => [x.id, x.name]));
  const group = new Map(d.taxonomy.groups.map((g) => [g.id, g]));
  const list = d.budgets
    .map((b) => {
      const name = b.category_id != null ? catName.get(b.category_id) : group.get(b.group_id ?? -1)?.name;
      const cats =
        b.category_id != null
          ? [catName.get(b.category_id) ?? ""]
          : d.taxonomy.categories.filter((x) => x.group_id === b.group_id).map((x) => x.name);
      return name ? { name: b.category_id != null ? name : `${name} (group)`, limit: b.monthly_limit, cats, id: b.id } : null;
    })
    .filter((b): b is NonNullable<typeof b> => b != null)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  if (list.length) {
    const meter = list.map((b) => {
      const all = c.months.map((m) => sum(b.cats.map((k) => byCat.get(k)?.get(m) ?? 0)));
      const over = all.filter((v) => v > b.limit + 0.005).length;
      return { label: b.name, value: sum(all) / c.months.length, max: b.limit, note: over ? `over ${over} mo` : undefined };
    });
    const half = Math.ceil(meter.length / 2);
    doc.charts(
      meter.length > 6
        ? [
            { kind: "meters", title: "Average month against each budget", items: meter.slice(0, half), color: SERIES[0], format: usd0 },
            { kind: "meters", title: " ", items: meter.slice(half), color: SERIES[0], format: usd0 },
          ]
        : [{ kind: "meters", title: "Average month against each budget", items: meter, color: SERIES[0], format: usd0 }],
      { height: 0 }
    );
  }
  const parts = chunks(c.months, MONTHS_PER_TABLE);
  parts.forEach((months) => {
    const cols: Column[] = [
      { label: "Budget", w: 14 }, { label: "Limit", w: 7, align: "right" },
      ...months.map((m) => ({ label: monthLabel(m), w: 6.2, align: "right" as const })),
      { label: "Avg / mo", w: 6.6, align: "right" }, { label: "Over", w: 5, align: "right" },
    ];
    const rows: Row[] = list.map((b) => {
      const per = months.map((m) => sum(b.cats.map((k) => byCat.get(k)?.get(m) ?? 0)));
      const all = c.months.map((m) => sum(b.cats.map((k) => byCat.get(k)?.get(m) ?? 0)));
      const over = all.filter((v) => v > b.limit + 0.005).length;
      return {
        cells: [b.name, usd0(b.limit), ...per.map(cell0), cell0(sum(all) / c.months.length), `${over} mo`],
        colors: [, , ...per.map((v) => (v > b.limit + 0.005 ? RED : undefined)), , over ? RED : undefined],
      };
    });
    doc.table({ columns: cols, rows, empty: "No budgets set." });
  });
  if (list.length) doc.note("Red: over the monthly limit. Over counts the months in the period above the limit.");
};

const merchants: Render = (c, num, title) => {
  const { doc } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const agg = new Map<string, { name: string; net: number; buys: number; cats: Map<string, number> }>();
  for (const t of c.txs) {
    if (t.is_card_credit) continue;
    const name = merchantName(merchantKey(t.description) || t.description.toLowerCase());
    const a = agg.get(name) ?? { name, net: 0, buys: 0, cats: new Map() };
    a.net += t.amount;
    if (t.amount > 0) a.buys++;
    a.cats.set(t.category, (a.cats.get(t.category) ?? 0) + 1);
    agg.set(name, a);
  }
  const all = [...agg.values()].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  const total = sum(all.map((a) => a.net));
  const LIMIT = 40;
  const rows: Row[] = all.slice(0, LIMIT).map((a, i) => ({
    cells: [
      `${i + 1}. ${a.name}`,
      [...a.cats.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? DASH,
      String(a.buys), usd(a.net), share(a.net, total),
    ],
    colors: [, , , a.net < 0 ? GREEN : undefined],
  }));
  if (all.length > LIMIT) {
    const rest = all.slice(LIMIT);
    const v = sum(rest.map((a) => a.net));
    rows.push({ cells: [`${rest.length} other merchants`, "", String(sum(rest.map((a) => a.buys))), usd(v), share(v, total)], style: "subtotal" });
  }
  if (all.length) rows.push({ cells: [`${all.length} merchants`, "", String(sum(all.map((a) => a.buys))), usd(total), "100.0%"], style: "total" });
  if (all.length) {
    const top10 = all.filter((a) => a.net > 0).slice(0, 10);
    const frequent = [...all].sort((a, b) => b.buys - a.buys || b.net - a.net || a.name.localeCompare(b.name)).slice(0, 10);
    doc.charts(
      [
        {
          kind: "hbars",
          title: "Most spent at",
          items: top10.map((a) => ({ label: a.name, value: a.net, note: share(a.net, total) })),
          color: SERIES[0],
          format: usd0,
        },
        {
          kind: "hbars",
          title: "Most visited",
          items: frequent.map((a) => ({ label: a.name, value: a.buys, note: usd0(a.net) })),
          color: SERIES[2],
          format: (v) => `${v} buys`,
        },
      ],
      { height: 0 }
    );
  }
  doc.table({
    columns: [{ label: "Merchant", w: 16 }, { label: "Category", w: 10 }, { label: "Buys", w: 4, align: "right" }, { label: "Net", w: 8, align: "right" }, { label: "Share", w: 5, align: "right" }],
    rows,
    flow: 2,
    empty: "No card transactions in this period.",
  });
  doc.note("Card transactions only (bills are in their own section), net of refunds; card credits left out.");
};

const bills: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const catName = new Map(d.taxonomy.categories.map((x) => [x.id, x.name]));
  const list = [...d.bills].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const paid = new Map<string, number>();
  for (const p of d.billPayments) paid.set(`${p.bill_id}|${p.month}`, (paid.get(`${p.bill_id}|${p.month}`) ?? 0) + p.amount);
  const parts = chunks(c.months, MONTHS_PER_TABLE);
  parts.forEach((months) => {
    const cols: Column[] = [
      { label: "Bill", w: 12 }, { label: "Category", w: 9 }, { label: "Usual", w: 6.5, align: "right" },
      ...months.map((m) => ({ label: monthLabel(m), w: 6, align: "right" as const })),
      { label: "Total", w: 7, align: "right" },
    ];
    const rows: Row[] = list.map((b) => ({
      cells: [
        b.name, b.category_id != null ? catName.get(b.category_id) ?? DASH : DASH, usd0(b.amount),
        ...months.map((m) => (paid.has(`${b.id}|${m}`) ? usd0(paid.get(`${b.id}|${m}`)) : m >= b.start_month && m <= c.thisMonth ? "not logged" : DASH)),
        usd0(sum(c.months.map((m) => paid.get(`${b.id}|${m}`) ?? 0))),
      ],
    }));
    if (list.length) {
      rows.push({
        cells: [
          "Total", "", usd0(sum(list.map((b) => b.amount))),
          ...months.map((m) => cell0(sum(list.map((b) => paid.get(`${b.id}|${m}`) ?? 0)))),
          usd0(sum(list.flatMap((b) => c.months.map((m) => paid.get(`${b.id}|${m}`) ?? 0)))),
        ],
        style: "total",
      });
    }
    doc.table({ columns: cols, rows, empty: "No bills." });
  });
};

const cards: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const list = [...d.cards].sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  const per = list.map((card) => {
    const tx = c.txs.filter((t) => t.card_id === card.id);
    return {
      card,
      n: tx.length,
      charges: sum(tx.filter((t) => !t.is_card_credit && t.amount > 0).map((t) => t.amount)),
      refunds: sum(tx.filter((t) => !t.is_card_credit && t.amount < 0).map((t) => t.amount)),
      credits: sum(tx.filter((t) => t.is_card_credit).map((t) => t.amount)),
      net: sum(tx.map((t) => t.amount)),
    };
  });
  const totalNet = sum(per.map((p) => p.net));
  const rows: Row[] = per.map((p) => ({
    cells: [
      p.card.name, p.card.issuer || DASH, p.card.statement_day ? ordinal(p.card.statement_day) : DASH, String(p.n),
      usd(p.charges), usd(p.refunds), usd(p.credits), usd(p.net), share(p.net, totalNet),
    ],
    colors: [, , , , , GREEN, GREEN],
  }));
  if (per.length) {
    rows.push({
      cells: [
        "All cards", "", "", String(sum(per.map((p) => p.n))), usd(sum(per.map((p) => p.charges))),
        usd(sum(per.map((p) => p.refunds))), usd(sum(per.map((p) => p.credits))), usd(totalNet), "100.0%",
      ],
      style: "total",
    });
  }
  const colors = cardColors(c);
  const cardSpendOf = new Map(d.cardSpend.map((x) => [`${x.card_id}|${x.month}`, x.total]));
  if (per.length) {
    doc.charts(
      [
        {
          kind: "columns",
          title: "Net spend by card, each month",
          labels: c.months.map(monthShort),
          series: list.map((card) => ({
            label: card.name,
            color: colors.get(card.id)!,
            values: c.months.map((m) => cardSpendOf.get(`${card.id}|${m}`) ?? 0),
            stack: "cards",
          })),
          format: kUsd,
          faded: c.months.map((m) => m === c.thisMonth),
        },
        {
          kind: "donut",
          title: "Share of net spend",
          items: per.filter((p) => p.net > 0).map((p) => ({ label: p.card.name, value: p.net, color: colors.get(p.card.id)! })),
          format: usd0,
          center: { value: kUsd(totalNet), label: "net" },
        },
      ],
      { height: 104, weights: [3, 2.4] }
    );
  }
  doc.table({
    columns: [
      { label: "Card", w: 16 }, { label: "Issuer", w: 10 }, { label: "Closes", w: 6, align: "right" }, { label: "Txns", w: 5, align: "right" },
      { label: "Charges", w: 10, align: "right" }, { label: "Refunds", w: 9, align: "right" }, { label: "Credits", w: 9, align: "right" },
      { label: "Net", w: 10, align: "right" }, { label: "Share", w: 6, align: "right" },
    ],
    rows,
    empty: "No credit cards.",
  });
  // Spend per card per month, manual monthly totals included.
  const spend = new Map(d.cardSpend.map((x) => [`${x.card_id}|${x.month}`, x.total]));
  for (const months of chunks(c.months, MONTHS_PER_TABLE)) {
    const cols: Column[] = [
      { label: "Card", w: 15 },
      ...months.map((m) => ({ label: monthLabel(m), w: 6.3, align: "right" as const })),
      { label: "Total", w: 7.5, align: "right" },
    ];
    const mrows: Row[] = list.map((card) => ({
      cells: [card.name, ...months.map((m) => cell0(spend.get(`${card.id}|${m}`))), usd0(sum(c.months.map((m) => spend.get(`${card.id}|${m}`) ?? 0)))],
    }));
    if (list.length) {
      mrows.push({
        cells: [
          "All cards",
          ...months.map((m) => cell0(sum(list.map((card) => spend.get(`${card.id}|${m}`) ?? 0)))),
          usd0(sum(list.flatMap((card) => c.months.map((m) => spend.get(`${card.id}|${m}`) ?? 0)))),
        ],
        style: "total",
      });
    }
    doc.table({ columns: cols, rows: mrows, title: "Net spend by month", empty: "No credit cards." });
  }
};

/** "Mar 14" for a reset date (YYYY-MM-DD). */
const resetLabel = (iso: string) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const cardBenefits: Render = (c, num, title) => {
  const { doc, d } = c;
  const year = c.to.slice(0, 4);
  const anyAnniversary = c.benefitProgress.some((p) => p.by_anniversary);
  const asOfLabel = c.to >= c.thisMonth ? shortDate(c.today) : `the end of ${monthLabel(c.to, "long")}`;
  doc.section(num, title, anyAnniversary ? `Benefit years as of ${asOfLabel}` : `Calendar year ${year}`);
  const progress = new Map<number, { used: number; months_used: number; window_end: string }>();
  for (const p of c.benefitProgress) progress.set(p.benefit_id, p);
  const monthsElapsed = year === c.thisMonth.slice(0, 4) ? Number(c.thisMonth.slice(5, 7)) : 12;
  const cardName = c.cardName;
  const list = [...d.benefits].sort(
    (a, b) => (cardName.get(a.card_id) ?? "").localeCompare(cardName.get(b.card_id) ?? "") || (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id
  );
  const rows: Row[] = list.map((b) => {
    const p = progress.get(b.id);
    const used = p?.used ?? 0;
    const allowance = b.period === "monthly" ? b.amount * monthsElapsed : b.amount;
    const yearValue = b.period === "monthly" ? b.amount * 12 : b.amount;
    return {
      cells: [
        cardName.get(b.card_id) ?? DASH, b.name, usd(b.amount), b.period === "monthly" ? "Monthly" : "Annual",
        b.period === "monthly" ? "Monthly" : p ? resetLabel(p.window_end) : "Jan 1",
        usd(yearValue), usd(allowance), usd(used), usd(Math.max(0, allowance - used)),
        allowance > 0 ? pct(Math.min(100, (used / allowance) * 100), 0) : DASH,
        b.period === "monthly" ? `${p?.months_used ?? 0} of ${monthsElapsed}` : DASH,
      ],
      colors: [, , , , , , , , allowance - used > 0.01 ? RED : undefined],
    };
  });
  if (list.length) {
    const allow = sum(list.map((b) => (b.period === "monthly" ? b.amount * monthsElapsed : b.amount)));
    const used = sum(list.map((b) => progress.get(b.id)?.used ?? 0));
    rows.push({
      cells: [
        "All benefits", "", "", "", "", usd(sum(list.map((b) => (b.period === "monthly" ? b.amount * 12 : b.amount)))),
        usd(allow), usd(used), usd(Math.max(0, allow - used)), allow > 0 ? pct((used / allow) * 100, 0) : DASH, "",
      ],
      style: "total",
    });
  }
  const standing = benefitStanding(c);
  if (standing.length) {
    const meter = standing.map((b) => ({
      label: b.name,
      value: b.used,
      max: b.allowance,
      note: b.left > 0.01 ? `resets ${b.resets}` : "all used",
    }));
    const half = Math.ceil(meter.length / 2);
    doc.charts(
      meter.length > 6
        ? [
            { kind: "meters", title: "Used of what's available so far", items: meter.slice(0, half), color: SERIES[2], format: usd0 },
            { kind: "meters", title: " ", items: meter.slice(half), color: SERIES[2], format: usd0 },
          ]
        : [{ kind: "meters", title: "Used of what's available so far", items: meter, color: SERIES[2], format: usd0 }],
      { height: 0 }
    );
  }
  doc.table({
    columns: [
      { label: "Card", w: 13 }, { label: "Benefit", w: 15 }, { label: "Amount", w: 7, align: "right" }, { label: "Per", w: 6 },
      { label: "Resets", w: 6 },
      { label: "Year value", w: 8, align: "right" }, { label: "Available so far", w: 9, align: "right" }, { label: "Used", w: 7, align: "right" },
      { label: "Left", w: 7, align: "right" }, { label: "Used %", w: 5, align: "right" }, { label: "Months", w: 6, align: "right" },
    ],
    rows,
    empty: "No card benefits set up.",
  });
  const untagged = c.d.txs.filter((t) => t.is_card_credit && t.benefit_id == null && t.date.startsWith(year));
  if (untagged.length) {
    doc.note(`${untagged.length} card credit${untagged.length === 1 ? "" : "s"} in ${year} (${usd(-sum(untagged.map((t) => t.amount)))}) aren't attributed to a benefit.`);
  }
};

const transactions: Render = (c, num, title) => {
  const { doc } = c;
  const list = [...c.txs].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  doc.section(num, title, `${list.length} transactions · ${periodLabel(c.from, c.to)}`);
  const rows: Row[] = [];
  const catOf = (t: Transaction) => (t.is_card_credit ? "Card credit" : t.category);
  if (c.txGroup === "card") {
    const cardsSorted = [...c.cardName.entries()].sort((a, b) => a[1].localeCompare(b[1]) || a[0] - b[0]);
    for (const [id, name] of cardsSorted) {
      const tx = list.filter((t) => t.card_id === id);
      if (!tx.length) continue;
      rows.push({ cells: [`${name} · ${tx.length} · net ${usd(sum(tx.map((t) => t.amount)))}`], style: "group" });
      for (const t of tx) {
        rows.push({
          cells: [shortDate(t.date), t.description, catOf(t), usd(t.amount)],
          colors: [, , , t.amount < 0 ? GREEN : undefined],
        });
      }
    }
    if (rows.length) rows.push({ cells: ["Total", `${list.length} transactions`, "", usd(sum(list.map((t) => t.amount)))], style: "total" });
    doc.table({
      columns: [{ label: "Date", w: 6.2 }, { label: "Description", w: 22 }, { label: "Category", w: 10 }, { label: "Amount", w: 7.4, align: "right" }],
      rows,
      flow: 2,
      empty: "No card transactions in this period.",
    });
  } else {
    for (const m of c.months) {
      const tx = list.filter((t) => t.date.startsWith(m));
      if (!tx.length) continue;
      rows.push({ cells: [`${monthLabel(m, "long")} · ${tx.length} · net ${usd(sum(tx.map((t) => t.amount)))}`], style: "group" });
      for (const t of tx) {
        rows.push({
          cells: [shortDate(t.date), c.cardName.get(t.card_id) ?? DASH, t.description, catOf(t), usd(t.amount)],
          colors: [, , , , t.amount < 0 ? GREEN : undefined],
        });
      }
    }
    if (rows.length) rows.push({ cells: ["Total", "", `${list.length} transactions`, "", usd(sum(list.map((t) => t.amount)))], style: "total" });
    doc.table({
      columns: [{ label: "Date", w: 5.5 }, { label: "Card", w: 10 }, { label: "Description", w: 26 }, { label: "Category", w: 12 }, { label: "Amount", w: 7.5, align: "right" }],
      rows,
      empty: "No card transactions in this period.",
    });
  }
  doc.note("Negative amounts (green) are refunds and card credits. Every transaction is listed, including ones collapsed in Manage.");
};

const incomeSection: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const pay = summarizePaychecks(d.income, c.today);
  const tax = summarizeTax(d.income);
  doc.kpis(
    [
      { label: `Gross pay ${pay.year} to date`, value: usd0(pay.ytdGross), sub: `${pay.paychecks.length} paychecks` },
      { label: `Tax withheld ${pay.year}`, value: usd0(pay.ytdTax), sub: pay.effectiveRate != null ? `${pct(pay.effectiveRate * 100, 1)} effective` : undefined },
      { label: `Take-home ${pay.year} to date`, value: usd0(pay.ytdNet) },
      { label: "Year-end gross at this pace", value: usd0(pay.paceGross) },
      {
        label: "Typical month take-home",
        value: usd0(tax.monthlyNet > 0 ? tax.monthlyNet : pay.avgMonthlyNet),
        sub: tax.monthlyNet > 0 ? "recurring income" : "average complete month",
      },
    ],
    5
  );
  const entries = d.income
    .filter((i) => (i.date_received ? c.inRange(i.date_received.slice(0, 7)) : true))
    .sort((a, b) => (a.date_received ?? "").localeCompare(b.date_received ?? "") || a.source_name.localeCompare(b.source_name) || a.id - b.id);
  const dated = entries.filter((i) => i.date_received);
  if (dated.length) {
    const of = (m: string, f: (i: IncomeStream) => number) => sum(dated.filter((i) => i.date_received!.startsWith(m)).map(f));
    doc.charts(
      [
        {
          kind: "columns",
          title: "Gross pay by month: take-home and tax withheld",
          labels: c.months.map(monthShort),
          series: [
            { label: "Take-home", color: TAKE_HOME, values: c.months.map((m) => of(m, (i) => i.amount)), stack: "pay" },
            { label: "Tax withheld", color: SERIES[1], values: c.months.map((m) => of(m, (i) => i.tax_withheld ?? 0)), stack: "pay" },
          ],
          format: kUsd,
        },
      ],
      { height: 96 }
    );
  }
  const rows: Row[] = entries.map((i) => ({
    cells: [
      shortDate(i.date_received), i.source_name, FREQ_LABEL[i.frequency] ?? i.frequency, usd(i.amount),
      i.tax_withheld == null ? DASH : usd(i.tax_withheld), usd(i.amount + (i.tax_withheld ?? 0)),
      i.tax_withheld != null && i.amount + i.tax_withheld > 0 ? pct((i.tax_withheld / (i.amount + i.tax_withheld)) * 100, 1) : DASH,
      monthlyEquivalent(i) == null ? DASH : usd(monthlyEquivalent(i)),
    ],
  }));
  if (entries.length) {
    const net = sum(entries.map((i) => i.amount));
    const taxW = sum(entries.map((i) => i.tax_withheld ?? 0));
    rows.push({ cells: [`${entries.length} entries`, "", "", usd(net), usd(taxW), usd(net + taxW), net + taxW > 0 ? pct((taxW / (net + taxW)) * 100, 1) : DASH, ""], style: "total" });
  }
  doc.table({
    columns: [
      { label: "Date", w: 7 }, { label: "Source", w: 20 }, { label: "Frequency", w: 8 }, { label: "Take-home", w: 9, align: "right" },
      { label: "Tax withheld", w: 9, align: "right" }, { label: "Gross", w: 9, align: "right" }, { label: "Tax rate", w: 6, align: "right" },
      { label: "Per month", w: 8, align: "right" },
    ],
    rows,
    empty: "No income in this period.",
  });
};

const savings: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const complete = completeMonths(c);
  const avgSpend = complete.length ? sum(complete.map((m) => m.total)) / complete.length : null;
  const avgTake = complete.length ? sum(complete.map((m) => c.takeHome(m.month))) / complete.length : null;
  const rate = avgTake && avgSpend != null && avgTake > 0 ? ((avgTake - avgSpend) / avgTake) * 100 : null;
  const cash = sum(d.accounts.filter((a) => a.type === "bank").map((a) => a.last_balance ?? 0));
  doc.kpis(
    [
      { label: "Avg take-home (complete mo.)", value: usd0(avgTake) },
      { label: "Avg spending (complete mo.)", value: usd0(avgSpend) },
      { label: "Average saved per month", value: avgTake != null && avgSpend != null ? signed(avgTake - avgSpend, 0) : DASH, color: tone(avgTake != null && avgSpend != null ? avgTake - avgSpend : null) },
      { label: "Savings rate", value: pct(rate, 1), color: tone(rate) },
      { label: "Emergency runway", value: avgSpend ? `${(cash / avgSpend).toFixed(1)} months` : DASH, sub: `${usd0(cash)} in bank accounts` },
    ],
    5
  );
  const prevSnap = (m: string) => {
    for (let k = d.snapshots.length - 1; k >= 0; k--) if (d.snapshots[k].date.slice(0, 7) < m) return d.snapshots[k];
    return null;
  };
  let cum = 0;
  const rows: Row[] = c.months.map((m) => {
    const take = c.takeHome(m);
    const spend = c.monthly.get(m)?.total ?? 0;
    const saved = take - spend;
    cum += saved;
    const end = c.monthEnd.get(m);
    const p = prevSnap(m);
    const nwCh = end && p ? nwOf(end) - nwOf(p) : null;
    const mm = c.monthly.get(m);
    return {
      cells: [
        monthLabel(m, "long"), usd(take), usd(spend), signed(saved), take > 0 ? pct((saved / take) * 100, 1) : DASH,
        signed(cum), signed(nwCh, 0), m === c.thisMonth ? "Current month" : mm?.partial ? "Partial" : mm ? "" : "No spending recorded",
      ],
      colors: [, , , tone(saved), tone(saved), tone(cum), tone(nwCh)],
    };
  });
  const take = sum(c.months.map(c.takeHome));
  const spend = sum(c.months.map((m) => c.monthly.get(m)?.total ?? 0));
  rows.push({
    cells: ["Total", usd(take), usd(spend), signed(take - spend), take > 0 ? pct(((take - spend) / take) * 100, 1) : DASH, "", "", ""],
    style: "total",
  });
  const savedOf = (m: string) => c.takeHome(m) - (c.monthly.get(m)?.total ?? 0);
  let running = 0;
  const cumulative = c.months.map((m, i) => {
    running += savedOf(m);
    return { t: (i + 0.5) / c.months.length, v: running };
  });
  doc.charts(
    [
      {
        kind: "columns",
        title: "Saved each month",
        labels: c.months.map(monthShort),
        series: [
          { label: "Saved", color: TAKE_HOME, values: c.months.map((m) => Math.max(0, savedOf(m))), stack: "s" },
          { label: "Overspent", color: SERIES[7], values: c.months.map((m) => Math.min(0, savedOf(m))), stack: "s" },
        ],
        format: kUsd,
        faded: c.months.map((m) => !!c.monthly.get(m)?.partial || m === c.thisMonth),
        reference: avgTake != null && avgSpend != null ? { value: avgTake - avgSpend, label: "average" } : undefined,
      },
      {
        kind: "line",
        title: "Saved so far in the period",
        points: [{ t: 0, v: 0 }, ...cumulative],
        ticks: c.months.map((m, i) => ({ t: (i + 0.5) / c.months.length, label: monthShort(m) })),
        color: TAKE_HOME,
        format: kUsd,
        zero: true,
      },
    ],
    { height: 100, weights: [3, 2] }
  );
  doc.table({
    columns: [
      { label: "Month", w: 11 }, { label: "Take-home", w: 9, align: "right" }, { label: "Spending", w: 9, align: "right" },
      { label: "Saved", w: 9, align: "right" }, { label: "Rate", w: 6, align: "right" }, { label: "Cumulative", w: 9, align: "right" },
      { label: "Net worth change", w: 9, align: "right" }, { label: "Note", w: 10 },
    ],
    rows,
  });
  doc.note(
    "Saved = take-home minus spending. Net worth change also includes market moves and interest, so the two differ. Averages and the savings rate use complete months only, as on the dashboard."
  );
};

const rules: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, `${d.rules.length} rules`);
  const list = [...d.rules].sort((a, b) => a.match_key.localeCompare(b.match_key) || a.id - b.id);
  doc.table({
    columns: [{ label: "Merchant key", w: 3 }, { label: "Category", w: 2 }],
    rows: list.map((r) => ({ cells: [r.match_key, r.category] })),
    flow: 3,
    empty: "No merchant rules.",
  });
};

const snapshots: Render = (c, num, title) => {
  const { doc, d } = c;
  const list = d.snapshots.filter((s) => c.inRange(s.date.slice(0, 7)));
  doc.section(num, title, `${list.length} days · ${periodLabel(c.from, c.to)}`);
  doc.table({
    columns: [
      { label: "Date", w: 6.5 }, { label: "Net worth", w: 8, align: "right" }, { label: "Brokerage", w: 7.5, align: "right" },
      { label: "Bank", w: 7.5, align: "right" }, { label: "CDs", w: 7.5, align: "right" }, { label: "Retire.", w: 7.5, align: "right" },
      { label: "Day", w: 6.5, align: "right" },
    ],
    rows: list.map((s) => ({
      cells: [shortDate(s.date), usd0(nwOf(s)), usd0(s.total_brokerage), usd0(s.total_bank), usd0(s.total_cds), usd0(s.total_retirement), pct(s.day_change_pct, 2, true)],
      colors: [, , , , , , tone(s.day_change_pct)],
    })),
    flow: 2,
    empty: "No snapshots in this period.",
  });
};

const insights: Render = (c, num, title) => {
  const { doc, d } = c;
  doc.section(num, title, periodLabel(c.from, c.to));
  const inPeriod = d.snapshots.filter((s) => c.inRange(s.date.slice(0, 7)));
  const start = d.snapshots.filter((s) => s.date.slice(0, 7) < c.from).at(-1) ?? inPeriod[0] ?? null;
  const end = inPeriod.at(-1) ?? null;
  const nwChange = start && end ? nwOf(end) - nwOf(start) : null;
  const takeHome = sum(c.months.map(c.takeHome));
  const spend = sum(c.months.map((m) => c.monthly.get(m)?.total ?? 0));
  const saved = takeHome - spend;
  const complete = completeMonths(c);
  const avg = complete.length ? sum(complete.map((m) => m.total)) / complete.length : null;
  const cash = sum(d.accounts.filter((a) => a.type === "bank").map((a) => a.last_balance ?? 0));
  const standing = benefitStanding(c);
  const creditsLeft = sum(standing.map((b) => b.left));

  doc.kpis(
    [
      {
        label: "Net worth",
        value: usd0(end ? nwOf(end) : null),
        sub: start && nwChange != null ? `${signed(nwChange, 0)} ${sinceLabel(c, start)}` : undefined,
      },
      { label: "Saved in period", value: signed(saved, 0), color: tone(saved), sub: takeHome > 0 ? `${pct((saved / takeHome) * 100, 0)} of ${usd0(takeHome)} take-home` : undefined },
      { label: "Typical month's spending", value: usd0(avg), sub: `average of ${complete.length} complete month${complete.length === 1 ? "" : "s"}` },
      { label: "Emergency runway", value: avg ? `${(cash / avg).toFixed(1)} months` : DASH, sub: `${usd0(cash)} in the bank` },
      { label: "Card credits left", value: usd0(creditsLeft), sub: standing.length ? `of ${usd0(sum(standing.map((b) => b.allowance)))} available so far` : "no benefits set up" },
    ],
    5
  );
  doc.charts([netWorthLine(c), inOutColumns(c)], { height: 140, weights: [2, 3] });
  const cats = categoryTotals(c);
  const latest = d.snapshots.at(-1);
  doc.charts(
    [
      {
        kind: "hbars",
        title: "Where the money went",
        items: cats.slice(0, 7).map(([k, v]) => ({ label: k, value: v, note: share(v, spend) })),
        color: EVERYDAY,
        format: usd0,
      },
      {
        kind: "donut",
        title: "What you own",
        items: latest ? COMPONENTS.map((k) => ({ label: k.label, value: k.of(latest), color: k.color })) : [],
        format: usd0,
        center: latest ? { value: kUsd(nwOf(latest)), label: "net worth" } : undefined,
      },
    ],
    { height: 76, weights: [3, 2] }
  );
  const colors = cardColors(c);
  const cardNets = c.d.cards
    .map((card) => ({ card, net: sum(c.txs.filter((t) => t.card_id === card.id).map((t) => t.amount)) }))
    .filter((x) => Math.abs(x.net) > 0.5)
    .sort((a, b) => b.net - a.net || a.card.name.localeCompare(b.card.name));
  const cardTotal = sum(cardNets.map((x) => x.net));
  const meter = standing
    .filter((b) => b.allowance > 0)
    .sort((a, b) => b.left - a.left || b.allowance - a.allowance || a.name.localeCompare(b.name))
    .slice(0, 6)
    .map((b) => ({ label: b.name, value: b.used, max: b.allowance, note: b.left > 0.01 ? `resets ${b.resets}` : "all used" }));
  doc.charts(
    [
      {
        kind: "donut",
        title: "Card spending by card (net)",
        items: cardNets.filter((x) => x.net > 0).map((x) => ({ label: x.card.name, value: x.net, color: colors.get(x.card.id)! })),
        format: usd0,
        center: { value: kUsd(cardTotal), label: "on cards" },
      },
      { kind: "meters", title: "Card credits with the most left", items: meter, color: SERIES[2], format: usd0 },
    ],
    { height: 62, weights: [2.2, 3] }
  );

  // ── What stands out ──
  const points: { lead: string; text: string; color?: ReturnType<typeof rgb> }[] = [];
  if (takeHome > 0) {
    points.push(
      saved >= 0
        ? { lead: "Saving.", text: `You kept ${pct((saved / takeHome) * 100, 0)} of take-home: ${usd0(saved)} of ${usd0(takeHome)} across ${c.months.length} month${c.months.length === 1 ? "" : "s"}.` }
        : { lead: "Saving.", text: `Spending ran ${usd0(-saved)} ahead of take-home over the period.`, color: RED }
    );
  }
  if (start && end && nwChange != null) {
    const parts = COMPONENTS.map((k) => ({ label: k.label, v: k.of(end) - k.of(start) }))
      .filter((x) => Math.abs(x.v) >= 50)
      .sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    points.push({
      lead: "Net worth.",
      text: `${nwChange >= 0 ? "Up" : "Down"} ${usd0(Math.abs(nwChange))} ${sinceLabel(c, start)}${parts.length ? `: ${parts.map((x) => `${x.label} ${signed(x.v, 0)}`).join(", ")}` : ""}.`,
    });
  }
  const last = complete.at(-1);
  const others = complete.slice(0, -1);
  if (last && others.length) {
    const base = sum(others.map((m) => m.total)) / others.length;
    const diff = base ? ((last.total - base) / base) * 100 : 0;
    const monthName = (m: string) => monthLabel(m, "long").split(" ")[0];
    // With one earlier month there's no "usual" yet, just that month.
    const against = others.length === 1 ? monthName(others[0].month) : "a usual month";
    points.push({
      lead: `${monthName(last.month)}.`,
      text: `${usd0(last.total)} spent, ${pct(Math.abs(diff), 0)} ${diff >= 0 ? "more" : "less"} than ${
        others.length === 1 ? `${against} (${usd0(base)})` : `your other complete months (${usd0(base)} on average)`
      }.`,
    });
    // The category that moved most that month against its usual level.
    const catMonth = (k: string, m: string) => sum(d.catByMonth.filter((p) => p.category === k && p.month === m).map((p) => p.total));
    const swings = cats
      .map(([k]) => ({ k, now: catMonth(k, last.month), usual: sum(others.map((m) => catMonth(k, m.month))) / others.length }))
      .filter((x) => Math.abs(x.now - x.usual) >= 100)
      .sort((a, b) => Math.abs(b.now - b.usual) - Math.abs(a.now - a.usual) || a.k.localeCompare(b.k));
    if (swings[0]) {
      const s0 = swings[0];
      points.push({ lead: "Biggest swing.", text: `${s0.k}: ${usd0(s0.now)} in ${monthName(last.month)} against ${usd0(s0.usual)} in ${against}.` });
    }
  }
  if (cats[0]) points.push({ lead: "Top category.", text: `${cats[0][0]} took ${share(cats[0][1], spend)} of spending (${usd0(cats[0][1])}).` });
  if (avg) {
    const months = cash / avg;
    points.push({ lead: "Cushion.", text: `Bank cash of ${usd0(cash)} would cover ${months.toFixed(1)} months of typical spending.`, color: months < 3 ? RED : undefined });
  }
  const unused = standing.filter((b) => b.left > 0.01).sort((a, b) => b.left - a.left || a.name.localeCompare(b.name));
  if (unused.length) {
    points.push({
      lead: "Card credits.",
      text: `${usd0(creditsLeft)} still unused; largest: ${unused
        .slice(0, 3)
        .map((b) => `${b.name} ${usd0(b.left)} (resets ${b.resets})`)
        .join(", ")}.`,
    });
  }
  const upcoming = [...d.cds].filter((x) => x.maturity_date >= c.today).sort((a, b) => a.maturity_date.localeCompare(b.maturity_date) || a.id - b.id)[0];
  const matured = d.cds.filter((x) => x.maturity_date < c.today);
  if (matured.length) {
    points.push({ lead: "CDs.", text: `${matured.length} past maturity (${matured.map((x) => x.bank_name).join(", ")}): renew them or record where the money went.`, color: RED });
  } else if (upcoming) {
    points.push({ lead: "Next CD.", text: `${upcoming.bank_name} matures ${shortDate(upcoming.maturity_date)} at ${usd0(cdMaturityValue(upcoming))}.` });
  }
  const lastTx = d.txs.reduce<string | null>((a, t) => (a == null || t.date > a ? t.date : a), null);
  if (lastTx && lastTx.slice(0, 7) < c.thisMonth) {
    points.push({ lead: "Not in yet.", text: `Card transactions are imported through ${shortDate(lastTx)}, so spending since then isn't counted.`, color: MUTED_TEXT });
  }
  doc.bullets(points, "What stands out");
};

const RENDER: Record<SectionKey, Render> = {
  insights,
  summary,
  year_review: yearReview,
  networth,
  accounts,
  holdings,
  allocation,
  cds,
  spending_monthly: spendingMonthly,
  spending_categories: spendingCategories,
  budgets,
  merchants,
  bills,
  cards,
  card_benefits: cardBenefits,
  transactions,
  income: incomeSection,
  savings,
  rules,
  snapshots,
};

// ─── Entry point ────────────────────────────────────────────────────────────

export async function buildReport(
  o: ReportOptions,
  presetKey: string | null,
  now = new Date()
): Promise<{ bytes: Uint8Array; pages: number; filename: string }> {
  const d = await loadData();
  const today = localDate(now);
  const thisMonth = today.slice(0, 7);
  const firstMonth =
    [
      ...d.txs.map((t) => t.date.slice(0, 7)),
      ...d.snapshots.map((s) => s.date.slice(0, 7)),
      ...d.billPayments.map((p) => p.month),
      ...d.income.flatMap((i) => (i.date_received ? [i.date_received.slice(0, 7)] : [])),
      ...d.activity.monthly.map((m) => m.month),
    ].sort()[0] ?? null;
  // Months before any records only add empty rows, so a period starts at the
  // first month with data.
  const resolved = resolvePeriod(o, thisMonth, firstMonth);
  const from = firstMonth && firstMonth > resolved.from && firstMonth <= resolved.to ? firstMonth : resolved.from;
  const to = resolved.to;
  const months = monthsBetween(from, to);
  const inRange = (m: string) => m >= from && m <= to;

  // The benefit years containing the period's last day (today, if it's now).
  const periodEnd =
    to >= thisMonth ? today : new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const benefitProgress =
    o.sections.includes("card_benefits") || o.sections.includes("insights") ? await getBenefitProgress(periodEnd) : [];

  const holdingRows = holdingRowsOf(d);
  const valueByAccount = new Map<number, number>();
  for (const h of holdingRows) {
    if (h.account_id == null || h.value == null) continue;
    valueByAccount.set(h.account_id, (valueByAccount.get(h.account_id) ?? 0) + h.value);
  }
  const monthEnd = new Map<string, Snapshot>();
  for (const s of d.snapshots) monthEnd.set(s.date.slice(0, 7), s); // oldest first: last wins

  const preset = PRESETS.find((p) => p.key === presetKey);
  const name = preset?.label ?? "Custom report";
  const doc = await ReportDoc.create({ title: `Financial report · ${name}`, subject: periodLabel(from, to), created: now });

  const ctx: Ctx = {
    d,
    doc,
    today,
    thisMonth,
    from,
    to,
    months,
    inRange,
    txs: d.txs.filter((t) => inRange(t.date.slice(0, 7))),
    cardName: new Map(d.cards.map((c) => [c.id, c.name])),
    monthly: new Map(d.monthly.map((m) => [m.month, m])),
    takeHome: takeHomeFn(d.income),
    monthEnd,
    holdingRows,
    accountValue: (a) => valueByAccount.get(a.id) ?? a.last_balance,
    txGroup: o.txGroup,
    benefitProgress,
  };

  const chosen = SECTIONS.filter((s) => o.sections.includes(s.key));
  const generated = now.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  const lastTx = d.txs.length ? d.txs.reduce((a, t) => (t.date > a ? t.date : a), d.txs[0].date) : null;
  const latestSnap = d.snapshots.at(-1)?.date ?? null;
  doc.titleBlock(
    "Financial report",
    [
      `${name} · ${periodLabel(from, to)}`,
      `Generated ${generated} · card transactions through ${lastTx ? shortDate(lastTx) : DASH} · latest snapshot ${latestSnap ? shortDate(latestSnap) : DASH}`,
    ],
    chosen.length
  );
  chosen.forEach((s, i) => RENDER[s.key](ctx, i + 1, s.label));

  const bytes = await doc.finish(`Financial report · ${name} · ${periodLabel(from, to)} · generated ${generated}`);
  return {
    bytes,
    pages: doc.pageCount,
    filename: `financial-report-${(preset?.key ?? "custom").replace(/_/g, "-")}-${from}${from === to ? "" : `-to-${to}`}.pdf`,
  };
}
