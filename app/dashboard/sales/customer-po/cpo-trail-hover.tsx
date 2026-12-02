"use client";

import {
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


// its amendments (Rev 1, Rev 2…) as amber events
const amended = (evs: Awaited<ReturnType<typeof amendmentEvents>>, stage: number): HistoryEvent[] =>
  evs.map((e) => ({ ...e, stage, tone: "amber" as const, icon: <FilePenLineIcon className="w-3 h-3" /> }));
// A short, factual history built from what the system already records
function buildTrail(t: CustomerPoTrackingData): HistoryEvent[] {
  const ev: HistoryEvent[] = [];
  const icon = "w-3 h-3";
  const { cpo } = t;

  if (cpo.receivedDate)
    ev.push({ at: new Date(cpo.receivedDate), stage: STAGE.customerPo, title: "PO received from customer", tone: "slate", icon: <InboxIcon className={icon} /> });
  ev.push({
    at: new Date(cpo.createdAt),
    stage: STAGE.customerPo + 0.3,
    title: "Recorded in the system",
    detail: t.createdByName ? `by ${t.createdByName}` : undefined,
    tone: "blue",
    icon: <FileTextIcon className={icon} />,
  });
  if (t.so)
    ev.push({ at: new Date(t.so.createdAt), stage: STAGE.salesOrder, title: `Sales order ${t.so.soNo}`, detail: `${word(t.so.status)}${t.so.grandTotal ? ` · ${money(t.so.grandTotal)}` : ""}`, tone: "violet", icon: <ShoppingCartIcon className={icon} /> });
  for (const r of t.requisitions)
    ev.push({ at: new Date(r.createdAt), stage: STAGE.requisition, title: `Purchase requisition ${r.prNo}`, detail: word(r.status), tone: r.status === "cancelled" ? "red" : "slate", icon: <FileTextIcon className={icon} /> });
  for (const p of t.internalPos)
    ev.push({ at: new Date(p.createdAt), stage: STAGE.supplierPo, title: `Supplier PO ${p.poNo ?? p.prNo ?? ""}`.trim(), detail: word(p.status), tone: "amber", icon: <PackageIcon className={icon} /> });
  for (const d of t.dos)
    ev.push({ at: new Date(d.createdAt), stage: STAGE.delivery, title: `Delivery order ${d.doNo}`, detail: word(d.status), tone: "amber", icon: <TruckIcon className={icon} /> });
  for (const i of t.invoices) {
    ev.push({ at: new Date(i.createdAt), stage: STAGE.invoice, title: `Invoice ${i.invoiceNo}`, detail: `${word(i.status)} · ${money(i.grandTotal)}`, tone: "violet", icon: <ReceiptIcon className={icon} /> });
    if (i.paidAt)
      ev.push({ at: new Date(i.paidAt), stage: STAGE.payment, title: `Payment received for ${i.invoiceNo}`, detail: money(i.paidAmount ?? i.grandTotal), tone: "green", icon: <WalletIcon className={icon} /> });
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
    <HistoryHover label={poNo} load={async () => {
      const d = await getCustomerPoForTracking(id);
      if (!d) return null;
      // its own amendments, and its sales order's
      const [mine, so] = await Promise.all([amendmentEvents("cpo", id), d.so ? amendmentEvents("so", d.so.id, `Sales order ${d.so.soNo}`) : []]);
      return [...buildTrail(d), ...amended(mine, STAGE.customerPo + 0.9), ...amended(so, STAGE.salesOrder + 0.9)];
    }}>
      {children}
    </HistoryHover>
  );
}
