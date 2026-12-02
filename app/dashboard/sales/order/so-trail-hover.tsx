"use client";

import { useState } from "react";
import {
  CheckCircle2Icon,
  FileTextIcon,
  InboxIcon,
  Link2Icon,
  PackageIcon,
  ReceiptIcon,
  SendIcon,
  ShoppingCartIcon,
  TruckIcon,
  WalletIcon,
  XCircleIcon,
  FilePenLineIcon,
} from "lucide-react";
import { getSalesOrderHistory, getSalesOrderHistoryCentralized, type SalesOrderHistory } from "@/server/sales-order";
import { amendmentEvents } from "@/components/amendment-history";
import { HistoryHover, historyWord as word, historyMoney as money, STAGE, type HistoryEvent } from "@/components/history-hover";


// its amendments (Rev 1, Rev 2…): amber steps on the document
const amended = (evs: Awaited<ReturnType<typeof amendmentEvents>>, doc: string, stage: number): HistoryEvent[] =>
  evs.map((e) => ({ ...e, doc, step: true, stage, title: `Rev ${e.revision}`, tone: "amber" as const, icon: <FilePenLineIcon className="w-3 h-3" /> }));
// The same kind of short, factual history as a Customer PO's hover card, from
// the SO's side: where it came from, its approval, and everything raised from it. One row per document.
function buildSoHistory(h: SalesOrderHistory): HistoryEvent[] {
  const ev: HistoryEvent[] = [];
  const icon = "w-3 h-3";
  const { so } = h;

  if (h.source)
    ev.push({ at: new Date(so.createdAt), stage: STAGE.source, title: `From ${h.source.orgName ?? "a sibling company"}'s PO ${h.source.poNo ?? ""}`.trim(), detail: "Created automatically (intercompany)", tone: "violet", icon: <Link2Icon className={icon} /> });
  for (const c of h.cpos)
    ev.push({ doc: `cpo:${c.id}`, at: new Date(c.receivedDate ?? c.createdAt), stage: STAGE.customerPo, title: `Customer PO ${c.customerPoNo}`, detail: "Received from customer", tone: "slate", icon: <InboxIcon className={icon} /> });
  ev.push({
    doc: "so",
    at: new Date(so.createdAt),
    stage: STAGE.salesOrder,
    title: `Sales order ${so.soNo}`,
    detail: [word(so.status), so.createdByName && `by ${so.createdByName}`, so.grandTotal && money(so.grandTotal)].filter(Boolean).join(" · ") || undefined,
    tone: "blue",
    icon: <ShoppingCartIcon className={icon} />,
  });
  if (so.submittedAt)
    ev.push({ doc: "so", step: true, at: new Date(so.submittedAt), stage: STAGE.salesOrder, title: "Submitted", detail: so.submittedByName ? `by ${so.submittedByName}` : undefined, tone: "slate", icon: <SendIcon className={icon} /> });
  if (so.approvedAt)
    ev.push({
      doc: "so", step: true,
      at: new Date(so.approvedAt),
      stage: STAGE.salesOrder,
      title: "Approved",
      detail: [so.approvedByName && `by ${so.approvedByName}`, so.stockReservationStatus === "reserved" ? "stock reserved" : so.stockReservationStatus === "insufficient" ? "stock short" : null].filter(Boolean).join(" · ") || undefined,
      tone: "green",
      icon: <CheckCircle2Icon className={icon} />,
    });
  for (const r of h.prs)
    ev.push({ doc: `pr:${r.prNo}`, at: new Date(r.createdAt), stage: STAGE.requisition, title: `Purchase requisition ${r.prNo}`, detail: word(r.status), tone: r.status === "cancelled" ? "red" : "slate", icon: <FileTextIcon className={icon} /> });
  for (const p of h.pos)
    ev.push({ doc: `po:${p.poNo ?? p.prNo}`, at: new Date(p.createdAt), stage: STAGE.supplierPo, title: `Supplier PO ${p.poNo ?? p.prNo ?? ""}`.trim(), detail: [word(p.status), p.supplierName].filter(Boolean).join(" · "), tone: p.status === "cancelled" ? "red" : "amber", icon: <PackageIcon className={icon} /> });
  for (const d of h.dos)
    ev.push({ doc: `do:${d.doNo}`, at: new Date(d.createdAt), stage: STAGE.delivery, title: `Delivery order ${d.doNo}`, detail: word(d.status), tone: "amber", icon: <TruckIcon className={icon} /> });
  for (const i of h.invoices) {
    ev.push({ doc: `inv:${i.invoiceNo}`, at: new Date(i.createdAt), stage: STAGE.invoice, title: `Invoice ${i.invoiceNo}`, detail: `${word(i.status)} · ${money(i.grandTotal)}`, tone: i.status === "cancelled" ? "red" : "violet", icon: <ReceiptIcon className={icon} /> });
    if (i.paidAt)
      ev.push({ doc: `inv:${i.invoiceNo}`, step: true, at: new Date(i.paidAt), stage: STAGE.invoice, title: "Paid", detail: money(i.paidAmount ?? i.grandTotal), tone: "green", icon: <WalletIcon className={icon} /> });
  }
  // the record keeps no cancel timestamp of its own: its last change is the closest
  if (so.status === "cancelled")
    ev.push({ at: new Date(so.updatedAt ?? so.createdAt), stage: STAGE.closing, title: "Cancelled", tone: "red", icon: <XCircleIcon className={icon} /> });
  else if (so.status === "fulfilled")
    ev.push({ at: new Date(so.updatedAt ?? so.createdAt), stage: STAGE.closing, title: "Fulfilled", tone: "green", icon: <CheckCircle2Icon className={icon} /> });

  return ev;
}

// Hovering a Sales Order row in the list shows its history (components/history-hover.tsx).
// centralized: the row is from the centralized list (any of the owner's companies).
export function SoTrailHover({ id, soNo, centralized = false, children }: { id: string; soNo: string; centralized?: boolean; children: React.ReactElement }) {
  const load = centralized ? getSalesOrderHistoryCentralized : getSalesOrderHistory;
  const [footer, setFooter] = useState<{ href: string } | null>(null);
  return (
    <HistoryHover label={soNo} footer={footer} load={async () => {
      const [h, revs] = await Promise.all([load(id), amendmentEvents("so", id)]);
      const cpo = h?.cpos[0];
      if (cpo) setFooter({ href: `/dashboard/sales/customer-po/${centralized ? "centralized/" : ""}${cpo.id}/trail` });
      return h ? [...buildSoHistory(h), ...amended(revs, "so", STAGE.salesOrder)] : null;
    }}>
      {children}
    </HistoryHover>
  );
}
