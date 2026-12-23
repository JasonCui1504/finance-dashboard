import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../../lib/finance/api";
import { MAX_ITEM_CHARS, setBriefDismissed } from "../../../../../lib/finance/brief";

/** Ticks a brief item off for today, or back on. Body: { section, item, done }. */
export async function PUT(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const origin = request.headers.get("origin");
  if (origin && URL.parse(origin)?.host !== request.headers.get("host")) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  const b = await request.json().catch(() => null);
  if (b?.section !== "actions" && b?.section !== "warnings") {
    return badRequest("section must be actions or warnings");
  }
  if (typeof b.item !== "string" || !b.item || b.item.length > MAX_ITEM_CHARS) {
    return badRequest("item is required");
  }
  await setBriefDismissed(b.section, b.item, b.done !== false);
  return Response.json({ ok: true });
}
