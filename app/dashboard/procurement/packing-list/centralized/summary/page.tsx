import { requirePermission } from "@/lib/auth/require-permission";
import { getPackingListSummary } from "@/server/packing-list-summary";
import { PackingListSummaryClient } from "../../summary/summary-client";

const kl = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(d);

export default async function CentralizedPackingListSummaryPage() {
  await requirePermission("packing-list:read:centralized");
  const today = kl(new Date());
  const from = `${today.slice(0, 4)}-01-01`;
  return <PackingListSummaryClient initial={await getPackingListSummary(from, today, "centralized")} from={from} to={today} scope="centralized" />;
}
