// When the next paychecks should land, from the pattern of the ones logged.

type Paycheck = { date: string; amount: number };

const DAY = 86_400_000;
const toTime = (d: string) => Date.parse(d + "T00:00:00Z");
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => iso(toTime(d) + n * DAY);
const lastDayOf = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m 1-12

/** `day` of month (y, m), clamped to the month's end. */
function dayIn(y: number, m: number, day: number): string {
  const yy = y + Math.floor((m - 1) / 12);
  const mm = ((((m - 1) % 12) + 12) % 12) + 1;
  return `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(day, lastDayOf(yy, mm))).padStart(2, "0")}`;
}

/** Each date `day` of the month falls on from `from` through `to`. */
function monthlyDates(day: number, from: string, to: string): string[] {
  const out: string[] = [];
  const y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7)) - 1; // start a month early to be safe
  for (let k = 0; k < 4; k++, m++) {
    const d = dayIn(y, m, day);
    if (d >= from && d <= to) out.push(d);
  }
  return out;
}

/** Pay landing on a weekend usually arrives the Friday before. */
function businessDayBefore(d: string): string {
  const wd = new Date(toTime(d)).getUTCDay();
  return wd === 6 ? addDays(d, -1) : wd === 0 ? addDays(d, -2) : d;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};

/** The most common value (the larger on a tie); null when empty. */
function mode(xs: number[]): number | null {
  const counts = new Map<number, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  let best: number | null = null;
  for (const [x, n] of counts) if (best == null || n > counts.get(best)! || (n === counts.get(best)! && x > best)) best = x;
  return best;
}

/**
 * Expected paydays after the last one logged, from the pattern so far:
 * every two weeks, twice a month on fixed days (the 15th and 30th), or
 * monthly. The amount is the median of the last three, so a bonus doesn't
 * set the expectation.
 */
export function expectedPaydays(paychecks: Paycheck[], from: string, to: string): Paycheck[] {
  const list = [...paychecks].sort((a, b) => a.date.localeCompare(b.date)).slice(-8);
  if (list.length < 2) return [];
  const amount = median(list.slice(-3).map((p) => p.amount));
  const gaps = list.slice(1).map((p, i) => (toTime(p.date) - toTime(list[i].date)) / DAY);
  const gap = median(gaps);
  const last = list[list.length - 1].date;
  const out: string[] = [];
  if (gap >= 12.5 && gap <= 14.5) {
    for (let d = addDays(last, 14); d <= to; d = addDays(d, 14)) out.push(d);
  } else if (gap > 14.5 && gap <= 17) {
    // Twice a month: the usual early and late days (a 14th that was a Friday
    // standing in for the 15th still reads as the 15th).
    const days = list.map((p) => Number(p.date.slice(8, 10)));
    const early = mode(days.filter((d) => d <= 20)) ?? 15;
    const late = mode(days.filter((d) => d > 20)) ?? 31;
    for (const day of [early, late]) {
      for (const d of monthlyDates(day, last, addDays(to, 3))) out.push(businessDayBefore(d));
    }
  } else if (gap >= 26 && gap <= 33) {
    for (const d of monthlyDates(Number(last.slice(8, 10)), last, addDays(to, 3))) out.push(businessDayBefore(d));
  } else if (gap >= 6 && gap <= 8) {
    for (let d = addDays(last, 7); d <= to; d = addDays(d, 7)) out.push(d);
  }
  return [...new Set(out)]
    .filter((d) => d > last && d >= from && d <= to)
    .sort()
    .map((date) => ({ date, amount }));
}
