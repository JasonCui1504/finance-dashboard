import { daysBetween, type BenefitMonth } from "../../../lib/finance/benefitWindow";
import { fmtUSD } from "./format";

type Card = { id: number; name: string };
type Benefit = { id: number; card_id: number; name: string; amount: number; period: "annual" | "monthly" };
type Progress = {
  benefit_id: number;
  used: number;
  available: number;
  months: BenefitMonth[] | null;
};

// Same palette as the credit meters; every state also carries a mark and a
// word, so nothing depends on colour alone.
const USED = "#199e70";
const PARTIAL = "#c98500";
const MISSED = "#e66767";
const TRACK = "#243028";

const MONTH_LETTER = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
const monthLong = (m: string) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });

function nextMonthStart(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

function MonthCell({ m, amount, today }: { m: BenefitMonth; amount: number; today: string }) {
  const name = monthLong(m.month);
  const letter = MONTH_LETTER[Number(m.month.slice(5, 7)) - 1];
  const pct = amount > 0 ? Math.min(1, m.used / amount) : 0;
  let mark: string;
  let fill: string | null = null;
  let label: string;
  switch (m.status) {
    case "used":
      mark = "✓";
      fill = USED;
      label = `${name}: used, ${fmtUSD(m.used)}`;
      break;
    case "partial":
      mark = "◐";
      fill = PARTIAL;
      label = `${name}: partly used, ${fmtUSD(m.used)} of ${fmtUSD(amount)}`;
      break;
    case "missed":
      mark = "✕";
      label = `${name}: missed, ${fmtUSD(amount)} unused`;
      break;
    case "current": {
      const days = daysBetween(today, nextMonthStart(m.month));
      mark = "•";
      fill = USED;
      label = `${name}: ${fmtUSD(amount - m.used)} left, ${days} day${days === 1 ? "" : "s"} to go`;
      break;
    }
    case "no_data":
      mark = "–";
      label = `${name}: no statement imported`;
      break;
    case "untracked":
      mark = "";
      label = `${name}: before tracking began`;
      break;
    default:
      mark = "";
      label = `${name}: not yet`;
  }
  const missed = m.status === "missed";
  const dim = m.status === "future" || m.status === "no_data" || m.status === "untracked";
  return (
    <div className="flex flex-col items-center gap-1" title={label}>
      <div
        role="img"
        aria-label={label}
        className={`relative flex h-7 w-full min-w-[22px] items-center justify-center overflow-hidden rounded text-[11px] ${
          m.status === "current" ? "ring-1 ring-accent" : ""
        }`}
        style={{
          background: dim ? "transparent" : TRACK,
          border: dim ? `1px dashed ${TRACK}` : missed ? `1px solid ${MISSED}` : undefined,
        }}
      >
        {fill && pct > 0 && (
          <span
            className="absolute inset-x-0 bottom-0"
            style={{ height: `${Math.max(pct * 100, 8)}%`, background: fill, opacity: m.status === "current" ? 0.55 : 1 }}
            aria-hidden
          />
        )}
        <span className="relative" style={{ color: missed ? MISSED : dim ? "#5d6f66" : "#deeade" }} aria-hidden>
          {mark}
        </span>
      </div>
      <span className="text-[10px] text-faint" aria-hidden>
        {letter}
      </span>
    </div>
  );
}

/**
 * Monthly credits month by month this calendar year: used, partly used or
 * missed; this month's balance and days left; and the year's running total.
 */
export default function MonthlyCredits({
  cards,
  benefits,
  progress,
  today,
}: {
  cards: Card[];
  benefits: Benefit[];
  progress: Progress[];
  /** YYYY-MM-DD, local. */
  today: string;
}) {
  const by = new Map(progress.map((p) => [p.benefit_id, p]));
  const cardName = new Map(cards.map((c) => [c.id, c.name]));
  const rows = benefits
    .filter((b) => b.period === "monthly")
    .map((b) => ({ b, p: by.get(b.id) }))
    .filter((r): r is { b: Benefit; p: Progress & { months: BenefitMonth[] } } => !!r.p?.months);
  if (rows.length === 0) return null;

  const daysLeft = daysBetween(today, nextMonthStart(today.slice(0, 7)));
  const leftThisMonth = rows.reduce((s, { b, p }) => {
    const cur = p.months.find((m) => m.month === today.slice(0, 7));
    return s + (cur && cur.status === "current" ? b.amount - cur.used : 0);
  }, 0);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <p className="text-xs text-faint">Monthly credits · {today.slice(0, 4)}</p>
        <p className="text-xs text-faint">
          {leftThisMonth > 0.005 ? (
            <>
              <span className={daysLeft <= 7 ? "text-[#c98500]" : "text-subtle"}>
                {fmtUSD(leftThisMonth)} left in {monthLong(today.slice(0, 7))}
              </span>{" "}
              · {daysLeft} day{daysLeft === 1 ? "" : "s"} to use it
            </>
          ) : (
            `all of ${monthLong(today.slice(0, 7))}'s credits used`
          )}
        </p>
      </div>

      <ul className="flex flex-col gap-4">
        {rows.map(({ b, p }) => {
          const cur = p.months.find((m) => m.month === today.slice(0, 7));
          const pct = p.available > 0 ? Math.min(1, p.used / p.available) : 0;
          const missedCount = p.months.filter((m) => m.status === "missed").length;
          return (
            <li key={b.id} className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <p className="text-sm text-prose">{b.name}</p>
                <p className="text-xs text-faint">
                  {cardName.get(b.card_id) ?? "Card"} · {fmtUSD(b.amount)}/mo
                </p>
                <p className="ml-auto text-xs text-subtle tabular-nums">
                  {fmtUSD(p.used)} of {fmtUSD(p.available)} used this year ({Math.round(pct * 100)}%)
                  {missedCount > 0 ? ` · ${missedCount} missed` : ""}
                </p>
              </div>
              <div className="grid grid-cols-12 gap-1">
                {p.months.map((m) => (
                  <MonthCell key={m.month} m={m} amount={b.amount} today={today} />
                ))}
              </div>
              {cur && (
                <p className="text-xs text-faint">
                  {cur.status === "used"
                    ? `✓ ${monthLong(cur.month)}'s ${fmtUSD(b.amount)} used`
                    : `${monthLong(cur.month)}: ${fmtUSD(b.amount - cur.used)} left${
                        cur.used > 0 ? ` (${fmtUSD(cur.used)} used)` : ""
                      } · ${daysLeft} day${daysLeft === 1 ? "" : "s"} remain`}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-[11px] text-faint">
        ✓ used · ◐ partly used · ✕ missed · • this month · – no statement imported
        for that month (not counted). Credits can post a few days after
        the purchase; ones added straight to another account count once you log
        them under Manage → Spending.
      </p>
    </div>
  );
}
