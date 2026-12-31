// Smoothed net worth: the same money, counted when it's earned or used
// rather than when it moves. Pure functions, no database access.
//
// Cash is the jagged part. Bank balances are entered by hand, so everything
// since the last update lands on one day, and pay, rent and card bills move
// in lumps. So for the cash side (bank + CDs) this computes, on each day a
// bank balance was updated, an accrual position:
//
//   bank + CDs
//   + pay earned since the last paycheck, not yet received
//   + the unused part of this month's rent and other logged bills
//   − card charges not yet paid off (each statement paid in full on the
//     card's stored payment day), leaving out charges refunded in
//     full, and estimating each card's spending since its last import
//
// and draws straight lines between those days. After the last update it
// carries forward with known flows: pay earned, bills accrued daily, card
// charges on the day they're made. Brokerage and retirement are left as they
// are: their daily moves are real market changes.

const DAY = 86_400_000;
/** For a card with no payment day stored: paid this many days after closing. */
export const STATEMENT_PAY_DAYS = 25;

export type SmoothSnapshot = {
  date: string;
  brokerage: number;
  bank: number;
  cds: number;
  retirement: number;
};

export type SmoothInput = {
  snapshots: SmoothSnapshot[];
  /** Components shown on the dashboard. */
  include: { brokerage: boolean; bank: boolean; cds: boolean; retirement: boolean };
  /** Logged paychecks (take-home), any order. */
  paychecks: { date: string; amount: number }[];
  bills: { id: number; amount: number; start_month: string }[];
  billPayments: { bill_id: number; month: string; amount: number; paid_early_on: string | null }[];
  /** Every card transaction: charges positive, refunds and credits negative. */
  charges: { date: string; card_id: number; amount: number }[];
  /** due_day is the day of the month the card's statement is paid. */
  cards: { id: number; statement_day: number | null; due_day: number | null }[];
};

/** Days of a card's latest imports its spending pace is averaged over. */
const PACE_DAYS = 90;

/**
 * Estimated charges for the days after each card's last import, through
 * `through`: one a day at the card's average daily net spend over its last
 * PACE_DAYS of imports. Without them the weeks before a statement is
 * imported look like weeks of no spending, and the line climbs.
 */
export function estimatedCharges(
  charges: { date: string; card_id: number; amount: number }[],
  through: string
): { date: string; card_id: number; amount: number }[] {
  const end = dayNum(through);
  const byCard = new Map<number, { date: string; amount: number }[]>();
  for (const t of charges) byCard.set(t.card_id, [...(byCard.get(t.card_id) ?? []), t]);
  const out: { date: string; card_id: number; amount: number }[] = [];
  for (const [card_id, list] of [...byCard.entries()].sort((a, b) => a[0] - b[0])) {
    const days = list.map((t) => dayNum(t.date));
    const last = Math.max(...days);
    const first = Math.min(...days);
    const span = Math.min(PACE_DAYS, last - first + 1);
    if (span < 14 || last >= end) continue; // too little history, or up to date
    const recent = list.filter((t, i) => days[i] > last - span).reduce((s, t) => s + t.amount, 0);
    const perDay = recent / span;
    if (perDay <= 0) continue;
    for (let d = last + 1; d <= end; d++) out.push({ date: isoOf(d), card_id, amount: perDay });
  }
  return out;
}

export const dayNum = (iso: string) => Math.round(Date.parse(iso.slice(0, 10) + "T00:00:00Z") / DAY);
const isoOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m: 1-12

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Steady monthly take-home from paychecks: the median of the last three
 * paychecks (so a bonus doesn't set it) times the usual number of paychecks
 * in a month. Null with fewer than two paychecks.
 */
export function steadyMonthlyPay(paychecks: { date: string; amount: number }[], today: string): number | null {
  const p = [...paychecks].sort((a, b) => a.date.localeCompare(b.date));
  if (p.length < 2) return null;
  const typical = median(p.slice(-3).map((x) => x.amount));
  const counts = new Map<string, number>();
  for (const x of p) counts.set(x.date.slice(0, 7), (counts.get(x.date.slice(0, 7)) ?? 0) + 1);
  // Complete months only: not the current one.
  const months = [...counts.entries()].filter(([m]) => m < today.slice(0, 7)).map(([, n]) => n);
  const perMonth = months.length ? median(months) : 30.44 / median(p.slice(1).map((x, i) => dayNum(x.date) - dayNum(p[i].date)));
  return typical * perMonth;
}

/** How far apart a charge and its full refund can be and still cancel out. */
const REFUND_WINDOW_DAYS = 60;

/**
 * Card transactions without the charges that were refunded in full (same
 * card, same amount, within REFUND_WINDOW_DAYS) and those refunds. A rebooked
 * hotel or a returned order never changed what you're worth, but counted
 * one at a time it shows as a drop on the day of the charge and a matching
 * rise weeks later. Each refund cancels the nearest matching charge, earlier
 * ones first when two are equally near.
 */
export function withoutRefundedPairs<T extends { date: string; card_id: number; amount: number }>(list: T[]): T[] {
  const days = list.map((t) => dayNum(t.date));
  const dropped = new Set<number>();
  const refunds = list
    .map((t, i) => i)
    .filter((i) => list[i].amount < 0)
    .sort((a, b) => days[a] - days[b] || a - b);
  for (const r of refunds) {
    let best = -1;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (dropped.has(i) || t.amount <= 0 || t.card_id !== list[r].card_id) continue;
      if (Math.abs(t.amount + list[r].amount) >= 0.005) continue;
      const gap = Math.abs(days[i] - days[r]);
      if (gap > REFUND_WINDOW_DAYS) continue;
      if (best < 0) {
        best = i;
        continue;
      }
      const bestGap = Math.abs(days[best] - days[r]);
      if (gap < bestGap || (gap === bestGap && days[i] < days[best])) best = i;
    }
    if (best >= 0) {
      dropped.add(best);
      dropped.add(r);
    }
  }
  return list.filter((_, i) => !dropped.has(i));
}

/**
 * The cash-side flows, by day number: pay earned, bills used, card charges.
 * Shared by the smoothed line and the "what moved it" breakdown.
 */
export function accrualModel(
  input: Pick<SmoothInput, "paychecks" | "bills" | "billPayments" | "charges" | "cards">,
  /** Fill each card's days since its last import through this date (YYYY-MM-DD). */
  through?: string
) {
  // ── Pay ──
  const pay = [...input.paychecks].sort((a, b) => a.date.localeCompare(b.date)).map((p) => ({ day: dayNum(p.date), amount: p.amount }));
  const gaps = pay.slice(1).map((p, i) => p.day - pay[i].day);
  const interval = gaps.length ? median(gaps) : 15;
  const typical = pay.length ? median(pay.slice(-3).map((p) => p.amount)) : 0;
  /** Pay earned by the end of day `d` that hasn't been received yet. */
  const unpaidPay = (d: number) => {
    let k = -1;
    for (let i = 0; i < pay.length; i++) if (pay[i].day <= d) k = i;
    if (k < 0) return 0; // before the first logged paycheck: unknown
    const prev = pay[k].day;
    const next = pay[k + 1];
    if (next) return next.amount * Math.min(1, Math.max(0, (d - prev) / (next.day - prev)));
    // Past the last logged paycheck: keep earning at the usual size and pace.
    return typical * Math.max(0, (d - prev) / interval);
  };
  const paidPay = (a: number, d: number) => pay.filter((p) => p.day > a && p.day <= d).reduce((s, p) => s + p.amount, 0);

  // ── Bills: paid on the 1st (or earlier, if logged ahead), used up evenly over the month ──
  const logged = new Map<string, number>();
  for (const p of input.billPayments) logged.set(p.month, (logged.get(p.month) ?? 0) + p.amount);
  const monthOf = (d: number) => isoOf(d).slice(0, 7);
  const dim = (month: string) => daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)));
  const billsPaid = input.billPayments.map((p) => {
    const first = dayNum(`${p.month}-01`);
    return { first, paid: p.paid_early_on ? Math.min(first, dayNum(p.paid_early_on)) : first, days: dim(p.month), amount: p.amount };
  });
  /** What's been paid for bills but not used up yet by the end of day `d`. */
  const prepaid = (d: number) =>
    billsPaid.reduce((s, b) => {
      if (d < b.paid || d >= b.first + b.days) return s;
      return s + b.amount * (d < b.first ? 1 : 1 - (d - b.first + 1) / b.days);
    }, 0);
  /** What bills cost per day in a month: as logged, else their usual amounts. */
  const billMonth = (month: string) =>
    logged.get(month) ?? input.bills.filter((b) => b.start_month <= month).reduce((s, b) => s + b.amount, 0);
  const billsAccrued = (a: number, d: number) => {
    let total = 0;
    for (let x = a + 1; x <= d; x++) total += billMonth(monthOf(x)) / dim(monthOf(x));
    return total;
  };

  // ── Cards: a charge is owed from the day it's made until its statement is paid ──
  const closeDay = new Map(input.cards.map((c) => [c.id, c.statement_day]));
  const payDay = new Map(input.cards.map((c) => [c.id, c.due_day]));
  /** The card's first payment day after a statement closing on `close`. */
  const paidOn = (cardId: number, close: number) => {
    const want = payDay.get(cardId);
    if (want == null) return close + STATEMENT_PAY_DAYS;
    const [y, m] = isoOf(close).split("-").map(Number);
    const inMonth = (yy: number, mm: number) => Date.UTC(yy, mm - 1, Math.min(want, daysInMonth(yy, mm))) / DAY;
    const same = inMonth(y, m);
    return same > close ? same : m === 12 ? inMonth(y + 1, 1) : inMonth(y, m + 1);
  };
  const actual = withoutRefundedPairs(input.charges);
  const all = through ? [...actual, ...estimatedCharges(actual, through)] : actual;
  const charges = all.map((t) => {
    const iso = t.date.slice(0, 10);
    let y = Number(iso.slice(0, 4));
    let m = Number(iso.slice(5, 7));
    const want = closeDay.get(t.card_id) ?? 31;
    // The statement this charge lands on closes this month or next.
    if (Number(iso.slice(8, 10)) > Math.min(want, daysInMonth(y, m))) {
      m += 1;
      if (m > 12) [y, m] = [y + 1, 1];
    }
    const close = Date.UTC(y, m - 1, Math.min(want, daysInMonth(y, m))) / DAY;
    return { day: dayNum(iso), paid: paidOn(t.card_id, close), amount: t.amount };
  });
  const unpaidCards = (d: number) => charges.reduce((s, c) => (c.day <= d && c.paid > d ? s + c.amount : s), 0);
  const charged = (a: number, d: number) => charges.reduce((s, c) => (c.day > a && c.day <= d ? s + c.amount : s), 0);

  return { unpaidPay, paidPay, prepaid, billsAccrued, unpaidCards, charged };
}

export function smoothNetWorth(input: SmoothInput): { date: string; value: number }[] {
  const { include } = input;
  const snaps = [...input.snapshots].sort((a, b) => a.date.localeCompare(b.date));
  const actual = (s: SmoothSnapshot) =>
    (include.brokerage ? s.brokerage : 0) + (include.bank ? s.bank : 0) +
    (include.cds ? s.cds : 0) + (include.retirement ? s.retirement : 0);
  // Without bank balances there's nothing lumpy to smooth.
  if (!include.bank || snaps.length === 0) return snaps.map((s) => ({ date: s.date, value: actual(s) }));
  const { unpaidPay, paidPay, prepaid, billsAccrued, unpaidCards, charged } = accrualModel(input, snaps[snaps.length - 1].date);

  // ── Accrual position on the cash side ──
  const cdsOf = (s: SmoothSnapshot) => (include.cds ? s.cds : 0);
  const position = (s: SmoothSnapshot) => {
    const d = dayNum(s.date);
    return s.bank + cdsOf(s) + unpaidPay(d) + prepaid(d) - unpaidCards(d);
  };
  // Days the bank balance changed: the only days the bank figure is fresh.
  const anchors = snaps
    .map((s, i) => i)
    .filter((i) => i === 0 || Math.abs(snaps[i].bank - snaps[i - 1].bank) > 0.005);
  const pos = new Map(anchors.map((i) => [i, position(snaps[i])]));

  return snaps.map((s, i) => {
    const invest = (include.brokerage ? s.brokerage : 0) + (include.retirement ? s.retirement : 0);
    const d = dayNum(s.date);
    let a = anchors[0];
    for (const x of anchors) if (x <= i) a = x;
    const next = anchors.find((x) => x > i);
    let cash: number;
    if (a === i) {
      cash = pos.get(i)!;
    } else if (next != null) {
      const da = dayNum(snaps[a].date);
      const db = dayNum(snaps[next].date);
      cash = pos.get(a)! + (pos.get(next)! - pos.get(a)!) * ((d - da) / (db - da));
    } else {
      // After the last balance update: carry forward with known flows.
      const da = dayNum(snaps[a].date);
      cash =
        pos.get(a)! + (cdsOf(s) - cdsOf(snaps[a])) +
        paidPay(da, d) + unpaidPay(d) - unpaidPay(da) - billsAccrued(da, d) - charged(da, d);
    }
    return { date: s.date, value: invest + cash };
  });
}

/** Running totals since the first snapshot; subtract two days for a range. */
export type FlowPoint = { date: string; earned: number; spent: number; invested: number };

/**
 * What moved net worth, per snapshot day: pay earned, bills and card spending
 * (counted as on the smoothed line), and the change in what visible
 * investments are worth, which includes any money moved into them. Empty when
 * bank balances are hidden, since pay and spending aren't on the line then.
 */
export function netWorthFlows(input: SmoothInput): FlowPoint[] {
  const { include } = input;
  const snaps = [...input.snapshots].sort((a, b) => a.date.localeCompare(b.date));
  if (!include.bank || snaps.length === 0) return [];
  const { unpaidPay, paidPay, billsAccrued, charged } = accrualModel(input, snaps[snaps.length - 1].date);
  const invest = (s: SmoothSnapshot) =>
    (include.brokerage ? s.brokerage : 0) + (include.retirement ? s.retirement : 0);
  const start = dayNum(snaps[0].date);
  return snaps.map((s) => {
    const d = dayNum(s.date);
    return {
      date: s.date,
      earned: paidPay(start, d) + unpaidPay(d) - unpaidPay(start),
      spent: billsAccrued(start, d) + charged(start, d),
      invested: invest(s) - invest(snaps[0]),
    };
  });
}
