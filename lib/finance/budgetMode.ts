/**
 * How a spending group is budgeted. Free of server imports so the dashboard's
 * client components can share it.
 *
 * - "monthly": its limits are compared with a month's spending.
 * - "off": no budget. Saved limits are kept for when it's turned back on.
 */
export type BudgetMode = "monthly" | "off";

export const isBudgetMode = (v: string): v is BudgetMode => v === "monthly" || v === "off";
