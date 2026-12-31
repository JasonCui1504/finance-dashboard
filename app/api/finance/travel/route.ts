import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { isPaidWith } from "../../../../lib/finance/paidWith";
import {
  addExtra,
  flagSureMatches,
  getTravelStatus,
  linkCharges,
  markPaidWith,
  setTravelPerson,
  syncTravel,
  unlinkCharge,
} from "../../../../lib/finance/travel";

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

// Sync with the travel budget app, flag the charges that can only be one of
// your expenses there, then list the expenses still without one.
export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  // The copy from the last check, without reading the travel budget again.
  if (request.nextUrl.searchParams.has("cached")) return Response.json(await getTravelStatus());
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

// Flag a charge as an expense ({ expense_id, transaction_id, extra_id? }), or
// add a refund or second charge to one ({ expense_id, extra_id }). Answers
// with the updated status, without another sync.
export async function POST(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const { expense_id, transaction_id, extra_id } = await request.json();
  if (!isId(expense_id)) return badRequest("expense_id is required");
  if (transaction_id == null && extra_id == null) return badRequest("Pick a transaction");
  if ((transaction_id != null && !isId(transaction_id)) || (extra_id != null && !isId(extra_id))) {
    return badRequest("Pick a transaction");
  }
  let error = transaction_id == null ? null : await linkCharges([{ expense_id, transaction_id }]);
  if (!error && extra_id != null) error = await addExtra(expense_id, extra_id);
  return error ? badRequest(error) : Response.json(await getTravelStatus());
}

// How an expense with no card charge was paid ({ expense_id, paid_with }; null clears it).
export async function PATCH(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const { expense_id, paid_with } = await request.json();
  if (!isId(expense_id)) return badRequest("expense_id is required");
  if (paid_with !== null && !isPaidWith(paid_with)) return badRequest("Pick how it was paid");
  await markPaidWith(expense_id, paid_with);
  return Response.json(await getTravelStatus());
}

// Take the flag off a charge ({ transaction_id }).
export async function DELETE(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const b = await request.json();
  if (!isId(b.transaction_id)) return badRequest("transaction_id is required");
  await unlinkCharge(b.transaction_id);
  return Response.json(await getTravelStatus());
}
