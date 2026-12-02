"use client";

import {
  BoxesIcon,
  ClipboardCheckIcon,
  CheckCircle2Icon,
  FileTextIcon,
  InboxIcon,
  PackageIcon,
  PencilIcon,
  ReceiptIcon,
  ShoppingCartIcon,
  TruckIcon,
  WalletIcon,
  XCircleIcon,
  FilePenLineIcon,
} from "lucide-react";
import { getCustomerPoForTracking, type CustomerPoTrackingData } from "@/server/customer-purchase-order";
import { amendmentEvents } from "@/components/amendment-history";
import { HistoryHover, historyWord as word, historyMoney as money, STAGE, type HistoryEvent } from "@/components/history-hover";


// its amendments (Rev 1, Rev 2…): amber steps on the document
const amended = (evs: Awaited<ReturnType<typeof amendmentEvents>>, doc: string, stage: number): HistoryEvent[] =>
  evs.map((e) => ({ ...e, doc, step: true, stage, title: `Rev ${e.revision}`, tone: "amber" as const, icon: <FilePenLineIcon className="w-3 h-3" /> }));
// A short, factual history built from what the system already records. One row per document.
function buildTrail(t: CustomerPoTrackingData): HistoryEvent[] {
  const ev: HistoryEvent[] = [];
  const icon = "w-3 h-3";
  const { cpo } = t;

  const recorded = { detail: t.createdByName ? `by ${t.createdByName}` : undefined, tone: "blue" as const, icon: <FileTextIcon className={icon} /> };
  if (cpo.receivedDate) {
    ev.push({ doc: "cpo", at: new Date(cpo.receivedDate), stage: STAGE.customerPo, title: "PO received from customer", tone: "slate", icon: <InboxIcon className={icon} /> });
    ev.push({ doc: "cpo", step: true, at: new Date(cpo.createdAt), stage: STAGE.customerPo, title: "Recorded", ...recorded });
  } else {
    ev.push({ doc: "cpo", at: new Date(cpo.createdAt), stage: STAGE.customerPo, title: "Recorded in the system", ...recorded });
  }
  if (t.so)
    ev.push({ doc: "so", at: new Date(t.so.createdAt), stage: STAGE.salesOrder, title: `Sales order ${t.so.soNo}`, detail: `${word(t.so.status)}${t.so.grandTotal ? ` · ${money(t.so.grandTotal)}` : ""}`, tone: "violet", icon: <ShoppingCartIcon className={icon} /> });
  for (const r of t.requisitions)
    ev.push({ doc: `pr:${r.id}`, at: new Date(r.createdAt), stage: STAGE.requisition, title: `Purchase requisition ${r.prNo}`, detail: word(r.status), tone: r.status === "cancelled" ? "red" : "slate", icon: <FileTextIcon className={icon} /> });
  for (const p of t.internalPos)
    ev.push({ doc: `po:${p.id}`, at: new Date(p.createdAt), stage: STAGE.supplierPo, title: `Supplier PO ${p.poNo ?? p.prNo ?? ""}`.trim(), detail: word(p.status), tone: "amber", icon: <PackageIcon className={icon} /> });
  for (const pl of t.packingLists)
    ev.push({ doc: `pl:${pl.id}`, at: new Date(pl.createdAt), stage: STAGE.packingList, title: `Packing list ${pl.packingListNo}`, detail: [word(pl.status), pl.poNos.length > 0 ? `for ${pl.poNos.join(", ")}` : null].filter(Boolean).join(" · "), tone: pl.status === "cancelled" ? "red" : "amber", icon: <BoxesIcon className={icon} /> });
  for (const g of t.goodsReceipts)
    ev.push({ doc: `gr:${g.id}`, at: new Date(g.receivedDate), stage: STAGE.goodsReceipt, title: `Goods received ${g.grNo}`, detail: word(g.status), tone: g.status === "recalled" ? "red" : "green", icon: <ClipboardCheckIcon className={icon} /> });
  for (const d of t.dos)
    ev.push({ doc: `do:${d.id}`, at: new Date(d.createdAt), stage: STAGE.delivery, title: `Delivery order ${d.doNo}`, detail: word(d.status), tone: "amber", icon: <TruckIcon className={icon} /> });
  for (const i of t.invoices) {
    ev.push({ doc: `inv:${i.id}`, at: new Date(i.createdAt), stage: STAGE.invoice, title: `Invoice ${i.invoiceNo}`, detail: `${word(i.status)} · ${money(i.grandTotal)}`, tone: "violet", icon: <ReceiptIcon className={icon} /> });
    if (i.paidAt)
      ev.push({ doc: `inv:${i.id}`, step: true, at: new Date(i.paidAt), stage: STAGE.invoice, title: "Paid", detail: money(i.paidAmount ?? i.grandTotal), tone: "green", icon: <WalletIcon className={icon} /> });
  }

  // The record keeps no per-edit history: only that it changed after it was created, and its status now
  const edited = new Date(cpo.updatedAt).getTime() - new Date(cpo.createdAt).getTime() > 60_000;
  if (cpo.status === "fulfilled")
    ev.push({ at: new Date(cpo.updatedAt), stage: STAGE.closing, title: "Marked fulfilled", tone: "green", icon: <CheckCircle2Icon className={icon} /> });
  else if (cpo.status === "cancelled")
    ev.push({ at: new Date(cpo.updatedAt), stage: STAGE.closing, title: "Cancelled", tone: "red", icon: <XCircleIcon className={icon} /> });
  else if (edited)
    ev.push({ at: new Date(cpo.updatedAt), stage: STAGE.closing, title: "Last edited", tone: "slate", icon: <PencilIcon className={icon} /> });

  return ev;
}


// Hovering a Customer PO row in the list shows its history (components/history-hover.tsx).
export function CpoTrailHover({
  id, poNo, children,
}: { id: string; poNo: string; children: React.ReactElement }) {
  return (
    <HistoryHover label={poNo} footer={{ href: `/dashboard/sales/customer-po/${id}/trail` }} load={async () => {
      const d = await getCustomerPoForTracking(id);
      if (!d) return null;
      // its own amendments, and its sales order's
      const [mine, so] = await Promise.all([amendmentEvents("cpo", id), d.so ? amendmentEvents("so", d.so.id, `Sales order ${d.so.soNo}`) : []]);
      return [...buildTrail(d), ...amended(mine, "cpo", STAGE.customerPo), ...amended(so, "so", STAGE.salesOrder)];
    }}>
      {children}
    </HistoryHover>
  );
}
