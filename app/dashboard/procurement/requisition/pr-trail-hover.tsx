"use client";

import { useState } from "react";
import { BoxesIcon, CheckCircle2Icon, ClipboardCheckIcon, FileTextIcon, InboxIcon, PackageIcon, PencilIcon, ShoppingCartIcon, XCircleIcon } from "lucide-react";
import { getPurchaseRequisitionHistory, type PrHistory } from "@/server/purchase-requisition";
import { HistoryHover, historyWord as word, STAGE, type HistoryEvent } from "@/components/history-hover";

// A requisition's trail: what it was raised for, its approval, and what was raised from it. One row per document.
function buildPrHistory(h: PrHistory): HistoryEvent[] {
  const ev: HistoryEvent[] = [];
  const icon = "w-3 h-3";
  const { pr } = h;

  if (h.cpo)
    ev.push({ doc: "cpo", at: new Date(h.cpo.receivedDate ?? h.cpo.createdAt), stage: STAGE.customerPo, title: `Customer PO ${h.cpo.customerPoNo}`, detail: "Received from customer", tone: "slate", icon: <InboxIcon className={icon} /> });
  if (h.so)
    ev.push({ doc: "so", at: new Date(h.so.createdAt), stage: STAGE.salesOrder, title: `Sales order ${h.so.soNo}`, detail: word(h.so.status), tone: "violet", icon: <ShoppingCartIcon className={icon} /> });
  ev.push({
    doc: "pr", at: new Date(pr.createdAt), stage: STAGE.requisition,
    title: `Purchase requisition ${pr.prNo}`,
    detail: [word(pr.status), pr.createdByName && `by ${pr.createdByName}`].filter(Boolean).join(" · "),
    tone: pr.status === "cancelled" ? "red" : "blue", icon: <FileTextIcon className={icon} />,
  });
  if (pr.approvedAt)
    ev.push({ doc: "pr", step: true, at: new Date(pr.approvedAt), stage: STAGE.requisition, title: "Approved", detail: pr.approvedByName ? `by ${pr.approvedByName}` : undefined, tone: "green", icon: <CheckCircle2Icon className={icon} /> });
  for (const p of h.pos)
    ev.push({ doc: `po:${p.poNo}`, at: new Date(p.createdAt), stage: STAGE.supplierPo, title: `Supplier PO ${p.poNo ?? ""}`.trim(), detail: [word(p.status), p.supplierName].filter(Boolean).join(" · "), tone: p.status === "cancelled" ? "red" : "amber", icon: <PackageIcon className={icon} /> });
  for (const l of h.packingLists)
    ev.push({ doc: `pl:${l.packingListNo}`, at: new Date(l.createdAt), stage: STAGE.packingList, title: `Packing list ${l.packingListNo}`, detail: word(l.status), tone: l.status === "cancelled" ? "red" : "amber", icon: <BoxesIcon className={icon} /> });
  for (const g of h.goodsReceipts)
    ev.push({ doc: `gr:${g.grNo}`, at: new Date(g.receivedDate), stage: STAGE.goodsReceipt, title: `Goods received ${g.grNo}`, detail: word(g.status), tone: g.status === "recalled" ? "red" : "green", icon: <ClipboardCheckIcon className={icon} /> });

  const edited = new Date(pr.updatedAt).getTime() - new Date(pr.createdAt).getTime() > 60_000;
  if (pr.status === "cancelled")
    ev.push({ at: new Date(pr.updatedAt), stage: STAGE.closing, title: "Cancelled", tone: "red", icon: <XCircleIcon className={icon} /> });
  else if (pr.status === "draft" && edited)
    ev.push({ at: new Date(pr.updatedAt), stage: STAGE.closing, title: "Last edited", tone: "slate", icon: <PencilIcon className={icon} /> });
  return ev;
}

// Hovering a requisition row in the list shows its trail (components/history-hover.tsx).
export function PrTrailHover({ id, prNo, children }: { id: string; prNo: string; children: React.ReactElement }) {
  const [footer, setFooter] = useState<{ href: string } | null>(null);
  return (
    <HistoryHover label={prNo} footer={footer} load={async () => {
      const h = await getPurchaseRequisitionHistory(id);
      if (h?.cpo) setFooter({ href: `/dashboard/sales/customer-po/${h.cpo.id}/trail` });
      return h ? buildPrHistory(h) : null;
    }}>
      {children}
    </HistoryHover>
  );
}
