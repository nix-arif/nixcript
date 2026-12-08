import { requirePermission } from "@/lib/auth/require-permission";
import { getOpenSosForPr, getOrgDeliveryAddresses } from "@/server/purchase-requisition";
import { CreatePrClient } from "./create-pr-client";
import { canViewCost } from "@/lib/permissions/view-cost";
import { redirect } from "next/navigation";

interface Props {
  searchParams: Promise<{ soId?: string }>;
}

export default async function CreatePrPage({ searchParams }: Props) {
  const session = await requirePermission("purchase-requisition:create");
  const { soId } = await searchParams;
  if (!(await canViewCost(session.user.id, session.session.activeOrganizationId!))) redirect("/dashboard/procurement/requisition");
  const [openSos, orgAddresses] = await Promise.all([
    getOpenSosForPr().catch(() => []),
    getOrgDeliveryAddresses().catch(() => ({ companyAddress: null, warehouseAddresses: [] })),
  ]);
  return (
    <CreatePrClient
      initialSoId={soId}
      openSos={openSos}
      currentUserName={session.user.name ?? ""}
      orgAddresses={orgAddresses}
    />
  );
}
