import { NextRequest } from "next/server";
import { requireSession } from "../../../../lib/finance/api";
import { generateDailyBrief } from "../../../../lib/finance/brief";

// Generating takes the local model up to a minute or two.
export const maxDuration = 300;

async function generate(): Promise<Response> {
  try {
    return Response.json(await generateDailyBrief(), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const offline = /fetch failed|ECONNREFUSED/i.test(message);
    return Response.json(
      {
        error: offline
          ? "The local model server isn't running. Re-run scripts/local/install.sh."
          : message,
      },
      { status: 503 }
    );
  }
}

// Daily run from scripts/local/refresh.sh, after the price refresh.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return generate();
}

// "Regenerate" on the dashboard.
export async function POST(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;
  const origin = request.headers.get("origin");
  if (origin && URL.parse(origin)?.host !== request.headers.get("host")) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  return generate();
}
