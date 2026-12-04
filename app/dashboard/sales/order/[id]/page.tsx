import { requirePermission } from "@/lib/auth/require-permission";
import { getSoFulfilment, getSalesOrderDetail, getSalesOrderRecallPlan, getSalesOrderDeleteBlockers, getSalesOrderCancelBlocker } from "@/server/sales-order";
import { getQuotationBasic, type QuotationBasic } from "@/server/quotation";
import { getDeliveryOrdersBySoId, getSoItemDeliveredQtys } from "@/server/delivery-order";
import { getPrsBySoId, soHasLinesToRequisition } from "@/server/purchase-requisition";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { getOrganizationProfile } from "@/server/organization-profile";
import { redirect, notFound } from "next/navigation";
import { salesOrderInAnotherOfMyCompanies } from "@/lib/org/sales-order-elsewhere";
import { SalesOrderDetailClient } from "./so-detail-client";

export default async function SalesOrderDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ draft?: string }> }) {
  const session = await requirePermission("sales-order:read");
  const { id } = await params;
  const { draft } = await searchParams;

  const [order, permissions, profile] = await Promise.all([
    getSalesOrderDetail(id),
    getUserPermissions(session.user.id, session.session.activeOrganizationId!),
    getOrganizationProfile().catch(() => null),
  ]);

  // deleted (or never there): back to the list, which says so — not a 404
  // in another of the user's companies (another tab switched the session's company): not "gone" — the tab restores its own company and retries
  if (!order && (await salesOrderInAnotherOfMyCompanies(id))) notFound();
  if (!order) redirect("/dashboard/sales/order?gone=1");

  const allQuotationIds = (() => {
    const linked = (order.linkedQuotations as { id: string }[] | null) ?? [];
    const ids = new Set(linked.map((q) => q.id));
    if (order.quotationId) ids.add(order.quotationId);
    return [...ids];
  })();

  const [linkedQuotations, linkedDos, linkedPrs, itemDeliveredQtys, recallPlan, deleteBlockers, cancelBlocker, hasLinesToRequisition, fulfilment] = await Promise.all([
    Promise.all(allQuotationIds.map((qId) => getQuotationBasic(qId).catch(() => null))).then(
      (results) => results.filter((q): q is QuotationBasic => q !== null)
    ),
    getDeliveryOrdersBySoId(id).catch(() => []),
    getPrsBySoId(id).catch(() => []),
    getSoItemDeliveredQtys(id).catch(() => ({} as Record<string, number>)),
    order.status === "confirmed" ? getSalesOrderRecallPlan(id).catch(() => ({ blockers: ["couldn't check what was raised from it"], drafts: [] as string[] })) : Promise.resolve({ blockers: [] as string[], drafts: [] as string[] }),
    ["draft", "pending-do", "pending-pr", "cancelled"].includes(order.status) ? getSalesOrderDeleteBlockers([id]).catch(() => ({} as Record<string, string>)) : Promise.resolve({} as Record<string, string>),
    !["draft", "pending-do", "pending-pr", "fulfilled", "cancelled"].includes(order.status) ? getSalesOrderCancelBlocker(id).catch(() => null) : Promise.resolve(null),
    // "Raise requisition" is offered only while something is left to request
    order.status === "confirmed" ? soHasLinesToRequisition(id).catch(() => true) : Promise.resolve(true),
    getSoFulfilment(id).catch(() => null),
  ]);

  return <SalesOrderDetailClient order={order} linkedQuotations={linkedQuotations} linkedDos={linkedDos} linkedPrs={linkedPrs} permissions={permissions} currentUserId={session.user.id} draftRedirected={draft === "1"} itemDeliveredQtys={itemDeliveredQtys} businessType={profile?.businessType ?? "trading"} recallBlockers={recallPlan.blockers} recallDrafts={recallPlan.drafts} deleteBlocker={deleteBlockers[id] ?? null} cancelBlocker={cancelBlocker} hasLinesToRequisition={hasLinesToRequisition} fulfilment={fulfilment} />;
}
