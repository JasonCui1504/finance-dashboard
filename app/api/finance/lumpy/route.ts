import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { listLumpyReview, setLumpyThreshold } from "../../../../lib/finance/lumpy";

/** The lumpy threshold and every row to review against it. */
export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  return Response.json(await listLumpyReview());
}

/** { threshold: dollars } sets it; { threshold: null } turns it off. */
export async function PUT(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json().catch(() => null);
  if (!b || !("threshold" in b)) return badRequest("threshold is required");
  if (b.threshold == null || b.threshold === "") {
    await setLumpyThreshold(null);
  } else {
    const n = Number(b.threshold);
    if (!Number.isFinite(n) || n <= 0) return badRequest("threshold must be a dollar amount above 0");
    await setLumpyThreshold(Math.round(n * 100) / 100);
  }
  return Response.json(await listLumpyReview());
}
