// How a relationship expense with no card charge was paid. Free of server
// imports so the dashboard's client components can share it.

const stripes = (hex: string) => `repeating-linear-gradient(45deg, ${hex} 0 2px, ${hex}38 2px 5px)`;

/** Striped, unlike the solid spending groups: none of this is in card spending. */
export const PAID_WITH = [
  { key: "gift_card", label: "Gift card", fill: stripes("#a78bfa") },
  { key: "points", label: "Airline points", fill: stripes("#22b8cf") },
  { key: "credit", label: "Credit", fill: stripes("#e3c341") },
  // Still matched to its card charge once that posts, which clears the mark.
  { key: "pending", label: "Pending payment", fill: stripes("#ff8a80") },
] as const;

export type PaidWith = (typeof PAID_WITH)[number]["key"];

/** Not marked, and no card charge found. */
export const UNMARKED = { label: "No card match", fill: stripes("#8aa498") };

export const isPaidWith = (v: unknown): v is PaidWith => PAID_WITH.some((p) => p.key === v);
