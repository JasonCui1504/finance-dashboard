export const dynamic = "force-dynamic";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { FINANCE_COOKIE, verifySessionToken } from "../../../lib/finance/auth";
import { localDate } from "../../../lib/finance/brief";
import ReportClient from "./ReportClient";

export const metadata = { title: "Dashboard — Report" };

export default async function ReportPage() {
  const cookieStore = await cookies();
  if (!verifySessionToken(cookieStore.get(FINANCE_COOKIE)?.value)) {
    redirect("/dashboard/login");
  }
  // The server's month, so the period shown matches the one the PDF uses.
  return <ReportClient thisMonth={localDate().slice(0, 7)} />;
}
