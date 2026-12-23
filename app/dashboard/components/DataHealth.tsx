import type { HealthCheck } from "../../../lib/finance/dataHealth";

const TONE = {
  fix: { color: "#e66767", mark: "!", word: "Fix" },
  note: { color: "#c98500", mark: "i", word: "Note" },
  ok: { color: "#199e70", mark: "✓", word: "OK" },
} as const;

function Item({ c }: { c: HealthCheck }) {
  const t = TONE[c.status];
  return (
    <li className="flex gap-3 border-t border-line py-2.5 first:border-t-0">
      <span
        aria-label={t.word}
        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
        style={{ background: `${t.color}26`, color: t.color }}
      >
        {t.mark}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-prose">{c.title}</p>
        <p className="mt-0.5 text-xs text-faint">{c.detail}</p>
      </div>
      {c.where && c.status !== "ok" && (
        <a href="/dashboard/manage" className="shrink-0 self-start text-xs text-subtle hover:text-prose" title="Open Manage">
          {c.where} →
        </a>
      )}
    </li>
  );
}

/** What's stale, missing or unexplained, worst first; passing checks folded away. */
export default function DataHealth({ checks }: { checks: HealthCheck[] }) {
  const open = checks.filter((c) => c.status !== "ok");
  const ok = checks.filter((c) => c.status === "ok");
  const fixes = checks.filter((c) => c.status === "fix").length;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-faint">
        {fixes ? `${fixes} to fix` : "Nothing to fix"}
        {open.length - fixes ? ` · ${open.length - fixes} to note` : ""} · {ok.length} check{ok.length === 1 ? "" : "s"} passing.
        Every average, projection and goal date on this page is only as good as these.
      </p>
      {open.length > 0 && (
        <ul className="flex flex-col">
          {open.map((c) => (
            <Item key={c.title} c={c} />
          ))}
        </ul>
      )}
      {ok.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-xs text-subtle hover:text-prose">
            {ok.length} passing check{ok.length === 1 ? "" : "s"}
          </summary>
          <ul className="mt-1 flex flex-col">
            {ok.map((c) => (
              <Item key={c.title} c={c} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
