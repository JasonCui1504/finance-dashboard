// What a report can contain, and the presets. Shared by the Report page and
// the PDF route, so it must stay free of server-only imports.
//
// The order of SECTIONS is the order they always appear in the PDF, whatever
// order they were ticked in: the same choices always give the same layout.

export const SECTIONS = [
  // Overview
  { key: "insights", group: "Overview", label: "Key insights", detail: "One page: headline figures, four charts and what stands out" },
  { key: "summary", group: "Overview", label: "Summary", detail: "Headline figures: net worth, spending, take-home, savings rate" },
  { key: "year_review", group: "Overview", label: "Year in review", detail: "The year the period ends in: charts, month by month, card totals, top transactions, highlights" },
  // Net worth & investments
  { key: "networth", group: "Net worth & investments", label: "Net worth history", detail: "Month-end net worth and each component" },
  { key: "accounts", group: "Net worth & investments", label: "Accounts", detail: "Every account with balance, APY and last update" },
  { key: "holdings", group: "Net worth & investments", label: "Holdings", detail: "Every position: shares, price, value, cost, gain" },
  { key: "allocation", group: "Net worth & investments", label: "Allocation", detail: "By account type, industry and largest positions" },
  { key: "cds", group: "Net worth & investments", label: "CDs", detail: "Principal, rate, dates and value today / at maturity" },
  // Spending
  { key: "spending_monthly", group: "Spending", label: "Monthly spending", detail: "Cards and bills per month against the average" },
  { key: "spending_categories", group: "Spending", label: "Spending by category", detail: "Category × month table with group subtotals" },
  { key: "budgets", group: "Spending", label: "Budgets", detail: "Each budget's limit against every month's actual" },
  { key: "merchants", group: "Spending", label: "Top merchants", detail: "Where the money went, by merchant" },
  { key: "bills", group: "Spending", label: "Bills", detail: "Each bill and what it came to every month" },
  // Credit cards
  { key: "cards", group: "Credit cards", label: "Card summary", detail: "Per card: charges, refunds, credits, and spend by month" },
  { key: "card_benefits", group: "Credit cards", label: "Card benefits", detail: "Each benefit's value and how much is used this year" },
  { key: "transactions", group: "Credit cards", label: "Card transactions", detail: "Every transaction, line by line" },
  // Income & savings
  { key: "income", group: "Income & savings", label: "Income", detail: "Every paycheck and income entry, with tax withheld" },
  { key: "savings", group: "Income & savings", label: "Savings & cash flow", detail: "Take-home against spending, month by month" },
  // Appendix
  { key: "rules", group: "Appendix", label: "Categorization rules", detail: "Every merchant rule and the category it assigns" },
  { key: "snapshots", group: "Appendix", label: "Daily snapshots", detail: "Every recorded day of net worth" },
] as const;

export type SectionKey = (typeof SECTIONS)[number]["key"];
export const SECTION_KEYS: SectionKey[] = SECTIONS.map((s) => s.key);
export const SECTION_GROUPS = [...new Set(SECTIONS.map((s) => s.group))];

export const PERIODS = [
  { key: "this_month", label: "This month" },
  { key: "last_month", label: "Last month" },
  { key: "last_3", label: "Last 3 months" },
  { key: "ytd", label: "Year to date" },
  { key: "last_year", label: "Last year" },
  { key: "last_12", label: "Last 12 months" },
  { key: "all", label: "All time" },
  { key: "custom", label: "Custom" },
] as const;

export type PeriodKey = (typeof PERIODS)[number]["key"];

export type TxGrouping = "card" | "month";

export type ReportOptions = {
  sections: SectionKey[];
  period: PeriodKey;
  /** YYYY-MM, only for a custom period. */
  from?: string;
  to?: string;
  /** How the transaction list is laid out. */
  txGroup: TxGrouping;
};

export type Preset = {
  key: string;
  label: string;
  detail: string;
  sections: SectionKey[];
  period: PeriodKey;
  txGroup: TxGrouping;
};

export const PRESETS: Preset[] = [
  {
    key: "one_pager",
    label: "One-pager",
    detail: "Key insights on a single page",
    sections: ["insights"],
    period: "last_12",
    txGroup: "card",
  },
  {
    key: "simple",
    label: "Simple overview",
    detail: "One or two pages: where things stand",
    sections: ["summary", "networth", "accounts", "spending_monthly", "savings"],
    period: "last_12",
    txGroup: "card",
  },
  {
    key: "detailed",
    label: "Detailed overview",
    detail: "Everything summarized, no line items",
    sections: [
      "summary", "networth", "accounts", "holdings", "allocation", "cds",
      "spending_monthly", "spending_categories", "budgets", "merchants", "bills",
      "cards", "card_benefits", "income", "savings",
    ],
    period: "last_12",
    txGroup: "card",
  },
  {
    key: "savings_spending",
    label: "Savings & spending analysis",
    detail: "Where the money goes and what's left over",
    sections: [
      "summary", "spending_monthly", "spending_categories", "budgets", "merchants",
      "bills", "cards", "income", "savings",
    ],
    period: "last_12",
    txGroup: "card",
  },
  {
    key: "monthly_review",
    label: "Monthly review",
    detail: "Last month in full, every transaction included",
    sections: [
      "summary", "spending_monthly", "spending_categories", "budgets", "merchants",
      "cards", "transactions", "savings",
    ],
    period: "last_month",
    txGroup: "card",
  },
  {
    key: "year_in_review",
    label: "Year in review",
    detail: "The year at a glance, then where the money went",
    sections: ["year_review", "networth", "spending_categories", "cards", "card_benefits", "savings"],
    period: "ytd",
    txGroup: "card",
  },
  {
    key: "investments",
    label: "Investments",
    detail: "Net worth, accounts, positions and CDs",
    sections: ["summary", "networth", "accounts", "holdings", "allocation", "cds"],
    period: "last_12",
    txGroup: "card",
  },
  {
    key: "card_statements",
    label: "Card statements",
    detail: "Every card transaction, statement-style",
    sections: ["cards", "card_benefits", "transactions"],
    period: "last_3",
    txGroup: "card",
  },
  {
    key: "full",
    label: "Full export",
    detail: "Every section, all time: almost the whole database",
    sections: [...SECTION_KEYS],
    period: "all",
    txGroup: "card",
  },
];

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Parses and validates report options from URL search params. */
export function parseReportOptions(params: URLSearchParams): ReportOptions | string {
  const raw = (params.get("sections") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const known = new Set<string>(SECTION_KEYS);
  const unknown = raw.filter((s) => !known.has(s));
  if (unknown.length) return `Unknown section: ${unknown.join(", ")}`;
  // Canonical order, no duplicates: the layout never depends on tick order.
  const sections = SECTION_KEYS.filter((k) => raw.includes(k));
  if (!sections.length) return "Choose at least one section.";

  const period = (params.get("period") ?? "last_12") as PeriodKey;
  if (!PERIODS.some((p) => p.key === period)) return "Unknown period.";

  let from: string | undefined;
  let to: string | undefined;
  if (period === "custom") {
    from = params.get("from") ?? "";
    to = params.get("to") ?? "";
    if (!MONTH_RE.test(from) || !MONTH_RE.test(to)) return "Custom period needs from and to as YYYY-MM.";
    if (from > to) [from, to] = [to, from];
  }

  const txGroup: TxGrouping = params.get("txGroup") === "month" ? "month" : "card";
  return { sections, period, from, to, txGroup };
}

/** The query string the Report page sends; parseReportOptions reads it back. */
export function reportQuery(o: ReportOptions): string {
  const q = new URLSearchParams();
  q.set("sections", SECTION_KEYS.filter((k) => o.sections.includes(k)).join(","));
  q.set("period", o.period);
  if (o.period === "custom") {
    if (o.from) q.set("from", o.from);
    if (o.to) q.set("to", o.to);
  }
  q.set("txGroup", o.txGroup);
  return q.toString();
}

/** Adds `n` months to a YYYY-MM month. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * The inclusive month range a period covers, given the current month and the
 * earliest month with any data (for "All time").
 */
export function resolvePeriod(
  o: Pick<ReportOptions, "period" | "from" | "to">,
  thisMonth: string,
  firstMonth: string | null
): { from: string; to: string } {
  switch (o.period) {
    case "this_month":
      return { from: thisMonth, to: thisMonth };
    case "last_month": {
      const m = addMonths(thisMonth, -1);
      return { from: m, to: m };
    }
    case "last_3":
      return { from: addMonths(thisMonth, -2), to: thisMonth };
    case "ytd":
      return { from: `${thisMonth.slice(0, 4)}-01`, to: thisMonth };
    case "last_year": {
      const y = Number(thisMonth.slice(0, 4)) - 1;
      return { from: `${y}-01`, to: `${y}-12` };
    }
    case "last_12":
      return { from: addMonths(thisMonth, -11), to: thisMonth };
    case "all":
      return { from: firstMonth && firstMonth < thisMonth ? firstMonth : thisMonth, to: thisMonth };
    case "custom":
      return { from: o.from ?? thisMonth, to: o.to ?? thisMonth };
  }
}

/** Every month from `from` to `to`, inclusive. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length < 600; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function monthLabel(month: string, style: "short" | "long" = "short"): string {
  const [y, m] = month.split("-").map(Number);
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const long = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return style === "long" ? `${long[m - 1]} ${y}` : `${names[m - 1]} ${String(y).slice(2)}`;
}

export function periodLabel(from: string, to: string): string {
  return from === to ? monthLabel(from, "long") : `${monthLabel(from, "long")} – ${monthLabel(to, "long")}`;
}
