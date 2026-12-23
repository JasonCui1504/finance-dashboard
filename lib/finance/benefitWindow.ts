/**
 * When a card credit resets. Free of server imports so the dashboard's client
 * components can share it.
 *
 * - Annual credits reset either on Jan 1 ("calendar") or on the card's
 *   anniversary ("anniversary", the card's MM-DD; Jan 1 until one is set).
 * - Monthly credits accrue through the calendar year, one allowance a month.
 */

export type BenefitResets = "calendar" | "anniversary";

/** "MM-DD" from "MM-DD" or "YYYY-MM-DD"; null to clear; undefined if invalid. */
export function parseAnniversary(v: unknown): string | null | undefined {
  if (v === null || v === "" || v === undefined) return null;
  const s = String(v).trim();
  const m = /^(?:\d{4}-)?(\d{2})-(\d{2})$/.exec(s);
  if (!m) return undefined;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]) {
    return undefined;
  }
  return `${m[1]}-${m[2]}`;
}

/** The date of `mmdd` in `year`, clamped to the month's last day (Feb 29). */
function onYear(year: number, mmdd: string): string {
  const month = Number(mmdd.slice(0, 2));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Number(mmdd.slice(3, 5)), last);
  return `${year}-${mmdd.slice(0, 2)}-${String(day).padStart(2, "0")}`;
}

/**
 * The benefit year containing `asOf` (YYYY-MM-DD): `start` inclusive, `end`
 * exclusive (the next reset).
 */
export function benefitWindow(
  b: { period: "annual" | "monthly"; resets: BenefitResets },
  anniversary: string | null,
  asOf: string
): { start: string; end: string; byAnniversary: boolean } {
  const year = Number(asOf.slice(0, 4));
  if (b.period === "annual" && b.resets === "anniversary" && anniversary) {
    const thisYear = onYear(year, anniversary);
    const start = thisYear <= asOf ? thisYear : onYear(year - 1, anniversary);
    const end = onYear(Number(start.slice(0, 4)) + 1, anniversary);
    return { start, end, byAnniversary: true };
  }
  return { start: `${year}-01-01`, end: `${year + 1}-01-01`, byAnniversary: false };
}

/** Whole days from `from` to `to` (YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
}

/** "Mar 14" style label for a YYYY-MM-DD date. */
export function shortDay(iso: string): string {
  return new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** One calendar month of a monthly credit. */
export type BenefitMonth = {
  /** YYYY-MM. */
  month: string;
  /** Net credited that month (reversals subtract), never below zero. */
  used: number;
  /**
   * - used: the full allowance came through
   * - partial: some of it
   * - missed: a past month with nothing credited
   * - current: this month, still open
   * - no_data: a past month with no imported transactions on the card, so unknown
   * - future: later this year
   */
  status: "used" | "partial" | "missed" | "current" | "no_data" | "future";
};

/**
 * Month by month through `asOf`'s calendar year for a monthly credit of
 * `amount`. `imported` (YYYY-MM months with any transaction on the card)
 * keeps months with no statement from reading as missed; null (nothing
 * imported for the card at all) counts every month. `available` is the
 * allowance of the counted months through this one.
 */
export function monthlyLedger(
  amount: number,
  credits: { date: string; amount: number }[],
  asOf: string,
  imported: ReadonlySet<string> | null
): { months: BenefitMonth[]; available: number; counted: number } {
  const year = asOf.slice(0, 4);
  const current = asOf.slice(0, 7);
  const net = new Map<string, number>();
  for (const c of credits) {
    if (!c.date.startsWith(year)) continue;
    const m = c.date.slice(0, 7);
    net.set(m, (net.get(m) ?? 0) + c.amount);
  }
  const months: BenefitMonth[] = [];
  let counted = 0;
  for (let i = 1; i <= 12; i++) {
    const month = `${year}-${String(i).padStart(2, "0")}`;
    const used = Math.max(0, -(net.get(month) ?? 0));
    let status: BenefitMonth["status"];
    if (month > current) status = "future";
    else if (month < current && imported && !imported.has(month) && used === 0) status = "no_data";
    else if (used >= amount - 0.005) status = "used";
    else if (month === current) status = "current";
    else status = used > 0 ? "partial" : "missed";
    if (status !== "future" && status !== "no_data") counted += 1;
    months.push({ month, used, status });
  }
  return { months, available: amount * counted, counted };
}
