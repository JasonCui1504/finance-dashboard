import { NextRequest } from "next/server";
import { badRequest, requireSession } from "../../../../lib/finance/api";
import { buildReport } from "../../../../lib/finance/report/build";
import { parseReportOptions } from "../../../../lib/finance/report/sections";

// The PDF report. GET /api/finance/report?sections=summary,transactions
//   &period=last_12|…|custom[&from=YYYY-MM&to=YYYY-MM]&txGroup=card|month
//   [&preset=<key>][&download=1]
// download=1 saves it; otherwise it opens in the browser's PDF viewer.

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const unauthorized = requireSession(request);
  if (unauthorized) return unauthorized;

  const params = request.nextUrl.searchParams;
  const options = parseReportOptions(params);
  if (typeof options === "string") return badRequest(options);

  const { bytes, pages, filename } = await buildReport(options, params.get("preset"));
  const disposition = params.get("download") === "1" ? "attachment" : "inline";
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposition}; filename="${filename}"`,
      "Cache-Control": "no-store",
      "X-Report-Pages": String(pages),
    },
  });
}
