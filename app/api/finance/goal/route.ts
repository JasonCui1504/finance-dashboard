import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { getGoal, parseGoal, setGoal } from "../../../../lib/finance/goal";

// The net worth chart's goal.
// GET → { goal }   PUT { type: "networth", amount } | { type: "emergency", months }   DELETE clears it.

export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  return Response.json({ goal: await getGoal() });
}

export async function PUT(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const goal = parseGoal(await request.json().catch(() => null));
  if (!goal) return badRequest("Goal must be { type: 'networth', amount } or { type: 'emergency', months }.");
  await setGoal(goal);
  return Response.json({ goal });
}

export async function DELETE(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  await setGoal(null);
  return Response.json({ goal: null });
}
