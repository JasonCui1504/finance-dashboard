import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { flagSureMatches, getTravelStatus, linkCharges, setTravelPerson, syncTravel, unlinkCharge } from "../../../../lib/finance/travel";

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

// Sync with the travel budget app, flag the charges that can only be one of
// your expenses there, then list the expenses still without one.
export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  try {
    await syncTravel();
  } catch (err) {
    console.error("Travel budget sync failed", err);
    return Response.json(
      { error: "Couldn't read the travel budget. Check your connection and the TRAVEL_DATABASE_ settings in .env.local." },
      { status: 502 }
    );
  }
  const flagged = await flagSureMatches();
  return Response.json({ ...(await getTravelStatus()), flagged });
}

// Which person in the travel budget you are ({ person_id }).
export async function PUT(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  if (!isId(b.person_id)) return badRequest("Pick a person");
  await setTravelPerson(b.person_id);
  return Response.json({ ok: true });
}

// Flag confirmed charges ({ links: [{ expense_id, transaction_id }] }).
export async function POST(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  const links: { expense_id: unknown; transaction_id: unknown }[] = Array.isArray(b.links) ? b.links : [];
  const valid = links.flatMap((l) =>
    isId(l?.expense_id) && isId(l?.transaction_id) ? [{ expense_id: l.expense_id, transaction_id: l.transaction_id }] : []
  );
  if (!valid.length || valid.length !== links.length || valid.length > 500) return badRequest("Pick at least one charge");
  const error = await linkCharges(valid);
  return error ? badRequest(error) : Response.json({ ok: true, changed: valid.length });
}

// Take the flag off a charge ({ transaction_id }).
export async function DELETE(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  if (!isId(b.transaction_id)) return badRequest("transaction_id is required");
  await unlinkCharge(b.transaction_id);
  return Response.json({ ok: true });
}
