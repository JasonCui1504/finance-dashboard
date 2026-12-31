import Link from "next/link";

const PAGES = [
  { key: "dashboard", label: "Dashboard", href: "/dashboard" },
  { key: "manage", label: "Manage", href: "/dashboard/manage" },
] as const;

/** Buttons for the two main pages, side by side; the one you're on is filled. */
export default function PageNav({ current }: { current: (typeof PAGES)[number]["key"] }) {
  return (
    <nav aria-label="Pages" className="flex gap-2">
      {PAGES.map((p) => (
        <Link
          key={p.key}
          href={p.href}
          aria-current={p.key === current ? "page" : undefined}
          className={`rounded-lg border-2 border-accent px-5 py-2 text-sm font-semibold transition-colors ${
            p.key === current ? "bg-accent text-canvas" : "bg-accent-dim/40 text-prose hover:bg-accent-dim"
          }`}
        >
          {p.label}
        </Link>
      ))}
    </nav>
  );
}
