import { requirePermission } from "@/lib/auth/require-permission";
import { getPackingListSummary } from "@/server/packing-list-summary";
import { PackingListSummaryClient } from "./summary-client";

const kl = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(d);

export default async function PackingListSummaryPage() {
  await requirePermission("purchase-order:read");
  const today = kl(new Date());
  const from = `${today.slice(0, 4)}-01-01`; // this year so far
  const data = await getPackingListSummary(from, today);
  return <PackingListSummaryClient initial={data} from={from} to={today} />;
}
