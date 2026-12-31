import { daysBetween, shortDay } from "../../../lib/finance/benefitWindow";
import { fmtUSD } from "./format";

type Card = { id: number; name: string; anniversary?: string | null };
type Benefit = {
  id: number;
  card_id: number;
  name: string;
  amount: number;
  period: "annual" | "monthly";
};
type Progress = {
  benefit_id: number;
  used: number;
  months_used: number;
  window_start: string;
  window_end: string;
  by_anniversary: boolean;
  available: number;
  months_counted: number;
  expired: number;
  upcoming: number;
  deadline: string;
  tracked_from: string | null;
};

// Meter states. The fill carries severity and every state also ships a word,
// so the reading never depends on colour alone.
const DONE = "#199e70";
const OPEN = "#4a7c59";
const AT_RISK = "#c98500";
const LATE = "#e66767";
const TRACK = "#243028";
const MUTED = "#8aa498";
const PIE = 60;

const dayBefore = (iso: string) => new Date(Date.parse(iso + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);

/** A small filled pie: the used share as a wedge from 12 o'clock over a track. */
function CreditPie({ pct, fill, label }: { pct: number; fill: string; label: string }) {
  const c = PIE / 2;
  const r = c - 2;
  const a = -Math.PI / 2 + pct * Math.PI * 2;
  const x = c + r * Math.cos(a);
  const y = c + r * Math.sin(a);
  return (
    <svg viewBox={`0 0 ${PIE} ${PIE}`} className="h-[60px] w-[60px]" role="img" aria-label={label}>
      <circle cx={c} cy={c} r={r} fill={TRACK} />
      {pct >= 0.999 ? (
        <circle cx={c} cy={c} r={r} fill={fill} />
      ) : pct > 0 ? (
        <path
          d={`M${c},${c}L${c},${c - r}A${r},${r} 0 ${pct > 0.5 ? 1 : 0} 1 ${x.toFixed(2)},${y.toFixed(2)}Z`}
          fill={fill}
        />
      ) : null}
      <text
        x={c}
        y={c + 4}
        textAnchor="middle"
        fontSize="12"
        fill="#deeade"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {Math.round(pct * 100)}%
      </text>
    </svg>
  );
}

export default function CardCreditMeters({
  cards,
  benefits,
  progress,
  year,
  untagged,
  today,
}: {
  cards: Card[];
  benefits: Benefit[];
  progress: Progress[];
  year: string;
  untagged: { total: number; count: number };
  /** YYYY-MM-DD, local. */
  today: string;
}) {
  const monthsElapsed = Number(today.slice(5, 7));
  const by = new Map(progress.map((p) => [p.benefit_id, p]));
  const yearEnd = `${Number(today.slice(0, 4)) + 1}-01-01`;

  // An annual benefit's allowance is its full amount; a monthly one accrues,
  // so by October you could have redeemed ten of twelve (fewer when the
  // card's statements only start partway through the year). A twice-a-year
  // one counts a single half in the year tracking began, if that was after June.
  const rows = benefits.map((b) => {
    const p = by.get(b.id);
    const used = p?.used ?? 0;
    const allowance = p?.available ?? (b.period === "monthly" ? b.amount * monthsElapsed : b.amount);
    const pct = allowance > 0 ? Math.min(1, used / allowance) : 0;
    // A finished half's unused part is gone, so it isn't left to use.
    const expired = p?.expired ?? 0;
    const left = Math.max(0, allowance - used - expired);
    const complete = left < 0.01;
    // When what's left is lost: Jan 1, the card's anniversary, or Jul 1 for
    // the first half of a twice-a-year credit.
    const resetOn = p?.deadline ?? yearEnd;
    const daysLeft = Math.max(0, daysBetween(today, resetOn));
    // Unused money matters more as the window closes.
    const urgency = !complete && daysLeft <= 60 ? (daysLeft <= 30 ? "late" : "soon") : "open";
    return { b, used, allowance, pct, left, expired, complete, urgency, p, resetOn, daysLeft };
  });
  // The soonest reset that still has money on the table.
  const nextReset = rows
    .filter((r) => !r.complete)
    .sort((a, b) => a.daysLeft - b.daysLeft)[0];
  const anyAnniversary = rows.some((r) => r.p?.by_anniversary);
  // Only in the year tracking began; every later year counts in full.
  const trackedFrom = progress[0]?.tracked_from ?? null;
  const partialYear = trackedFrom != null && trackedFrom.startsWith(today.slice(0, 4)) && trackedFrom >= `${today.slice(0, 4)}-02-01`;

  const totalAllowance = rows.reduce((s, r) => s + r.allowance, 0);
  const totalUsed = rows.reduce((s, r) => s + r.used, 0);
  const totalLeft = Math.max(0, totalAllowance - totalUsed - rows.reduce((s, r) => s + r.expired, 0));

  if (benefits.length === 0) {
    return (
      <p className="text-xs text-faint">
        No card benefits defined yet. Add them under Manage → Spending to track
        how much of each credit you&apos;ve used.
      </p>
    );
  }

  const byCard = cards
    .map((c) => ({ card: c, rows: rows.filter((r) => r.b.card_id === c.id) }))
    .filter((g) => g.rows.length > 0);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <p className="text-xs text-faint">{anyAnniversary ? "This benefit year" : `Used in ${year}`}</p>
        <p className="text-xl font-medium text-accent">{fmtUSD(totalUsed)}</p>
        <p className="text-xs text-faint">
          of {fmtUSD(totalAllowance)} ·{" "}
          {totalLeft > 0.01 ? (
            <span className={nextReset && nextReset.daysLeft <= 60 ? "text-[#c98500]" : undefined}>
              {fmtUSD(totalLeft)} still unused
            </span>
          ) : (
            "all credits used"
          )}
          {nextReset &&
            (anyAnniversary || nextReset.resetOn !== yearEnd
              ? ` · next reset ${shortDay(nextReset.resetOn)}, ${nextReset.daysLeft} day${nextReset.daysLeft === 1 ? "" : "s"} away`
              : ` · ${nextReset.daysLeft} days left in the year`)}
        </p>
        {partialYear && (
          <p className="w-full text-[11px] text-faint">
            Counted from your first recorded net worth ({shortDay(trackedFrom)}): credits split by half-year or month
            leave out the ones that ended before then, except hand-logged ones, which start in September. Full amounts
            from Jan 1.
          </p>
        )}
      </div>

      {byCard.map(({ card, rows: cardRows }) => {
        const used = cardRows.reduce((s, r) => s + r.used, 0);
        const allowance = cardRows.reduce((s, r) => s + r.allowance, 0);
        return (
          <div key={card.id} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <p className="text-sm text-subtle">{card.name}</p>
              <p className="text-xs text-faint tabular-nums">
                {fmtUSD(used, 0)} of {fmtUSD(allowance, 0)} used
                {card.anniversary ? ` · anniversary ${shortDay(`2000-${card.anniversary}`)}` : ""}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 lg:grid-cols-6">
              {cardRows.map((r) => {
                const fill = r.complete && r.expired < 0.01
                  ? DONE
                  : r.urgency === "late"
                    ? LATE
                    : r.urgency === "soon"
                      ? AT_RISK
                      : OPEN;
                // Nothing left, but some of it lapsed rather than got used.
                const lapsed = r.complete && r.expired >= 0.01;
                const status = lapsed
                  ? `${fmtUSD(r.expired, 0)} expired`
                  : r.complete
                    ? "✓ used"
                    : r.b.period === "monthly"
                      ? `${r.p?.months_used ?? 0} of ${r.p?.months_counted ?? monthsElapsed} mo`
                      : `${fmtUSD(r.left, 0)} left${r.urgency !== "open" ? " ⚠" : ""}`;
                return (
                  <div key={r.b.id} className="flex flex-col items-center gap-1.5 text-center">
                    <CreditPie
                      pct={r.pct}
                      fill={fill}
                      label={`${r.b.name}: ${fmtUSD(r.used)} of ${fmtUSD(r.allowance)} used (${Math.round(r.pct * 100)}%), ${status}`}
                    />
                    <p className="text-xs leading-snug text-prose">{r.b.name}</p>
                    <p className="text-xs text-faint tabular-nums">
                      {fmtUSD(r.used, 0)} / {fmtUSD(r.allowance, 0)}
                      {r.b.period === "monthly" ? " so far" : ""}
                    </p>
                    <p className="text-xs" style={{ color: r.complete && !lapsed ? DONE : MUTED }}>
                      {status}
                    </p>
                    {r.b.period === "annual" && (
                      <p className="text-[11px] text-faint" title={r.p?.by_anniversary ? "Resets on the card anniversary" : "Resets Jan 1"}>
                        {r.p && r.p.deadline < r.p.window_end
                          ? `${fmtUSD(r.left - r.p.upcoming, 0)} expires ${shortDay(dayBefore(r.resetOn))}`
                          : r.p && r.p.upcoming > 0
                            ? `${fmtUSD(r.p.upcoming, 0)} opens Jul 1`
                            : `resets ${shortDay(r.resetOn)}`}
                        {!r.complete && r.daysLeft <= 60 ? ` · ${r.daysLeft}d` : ""}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {untagged.count > 0 && (
        <p className="text-xs text-faint">
          {fmtUSD(untagged.total)} of credits ({untagged.count}) aren&apos;t
          assigned to a benefit yet — tag them under Manage → Spending to count
          them here.
        </p>
      )}
    </div>
  );
}
