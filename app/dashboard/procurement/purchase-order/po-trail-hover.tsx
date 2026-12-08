"use client";

import { useState } from "react";
import {
  BoxesIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  FileTextIcon,
  InboxIcon,
  Link2Icon,
  PackageIcon,
  PencilIcon,
  ShoppingCartIcon,
  XCircleIcon,
  FilePenLineIcon,
} from "lucide-react";
import { getPurchaseOrderHistory, getPurchaseOrderHistoryCentralized, type PurchaseOrderHistory } from "@/server/purchase-order";
import { amendmentEvents } from "@/components/amendment-history";
import { HistoryHover, historyWord as word, STAGE, type HistoryEvent } from "@/components/history-hover";

const amount = (v: string, currency: string) =>
  `${currency === "MYR" ? "RM" : currency} ${Number(v || 0).toLocaleString("en-MY", { minimumFractionDigits: 2 })}`;


// its amendments (Rev 1, Rev 2…): amber steps on the document
const amended = (evs: Awaited<ReturnType<typeof amendmentEvents>>, doc: string, stage: number): HistoryEvent[] =>
  evs.map((e) => ({ ...e, doc, step: true, stage, title: `Rev ${e.revision}`, tone: "amber" as const, icon: <FilePenLineIcon className="w-3 h-3" /> }));
// A Supplier PO's fulfilment trail: what it was raised for, its approval, and the
// supplier's side of it (packing lists, goods received). One row per document.
function buildPoHistory(h: PurchaseOrderHistory): HistoryEvent[] {
  const ev: HistoryEvent[] = [];
  const icon = "w-3 h-3";
  const { po } = h;

  for (const c of h.cpos)
    ev.push({ doc: `cpo:${c.id}`, at: new Date(c.receivedDate ?? c.createdAt), stage: STAGE.customerPo, title: `Customer PO ${c.customerPoNo}`, detail: "Received from customer", tone: "slate", icon: <InboxIcon className={icon} /> });
  if (h.so)
    ev.push({ doc: "so", at: new Date(h.so.createdAt), stage: STAGE.salesOrder, title: `Sales order ${h.so.soNo}`, detail: word(h.so.status), tone: "violet", icon: <ShoppingCartIcon className={icon} /> });
  if (h.pr)
    ev.push({ doc: "pr", at: new Date(h.pr.createdAt), stage: STAGE.requisition, title: `Purchase requisition ${h.pr.prNo}`, detail: word(h.pr.status), tone: "slate", icon: <FileTextIcon className={icon} /> });
  ev.push({
    doc: "po",
    at: new Date(po.createdAt),
    stage: STAGE.supplierPo,
    title: `Supplier PO ${po.poNo ?? po.prNo ?? ""}`.replace("  ", " ").trim(),
    detail: [word(po.status), po.supplierName, po.createdByName && `by ${po.createdByName}`, po.grandTotal != null && amount(po.grandTotal, po.currency)].filter(Boolean).join(" · "),
    tone: "blue",
    icon: <PackageIcon className={icon} />,
  });
  if (po.approvedAt)
    ev.push({ doc: "po", step: true, at: new Date(po.approvedAt), stage: STAGE.supplierPo, title: "Approved", detail: po.approvedByName ? `by ${po.approvedByName}` : undefined, tone: "green", icon: <CheckCircle2Icon className={icon} /> });
  for (const s of h.intercompanySos)
    ev.push({ doc: `ic:${s.soNo}`, at: new Date(s.createdAt), stage: STAGE.siblingSalesOrder, title: `Sales order ${s.soNo} at ${s.orgName ?? "sibling company"}`, detail: `${word(s.status)} · intercompany`, tone: "violet", icon: <Link2Icon className={icon} /> });
  for (const p of h.packingLists)
    ev.push({
      doc: `pl:${p.packingListNo}`,
      at: new Date(p.createdAt),
      stage: STAGE.packingList,
      title: `Packing list ${p.packingListNo}`,
      detail: [word(p.status), p.expectedDate && p.status === "pending" ? `expected ${new Date(p.expectedDate).toLocaleDateString("en-MY", { day: "2-digit", month: "short" })}` : null].filter(Boolean).join(" · "),
      tone: p.status === "cancelled" ? "red" : "amber",
      icon: <BoxesIcon className={icon} />,
    });
  for (const g of h.goodsReceipts)
    ev.push({ doc: `gr:${g.grNo}`, at: new Date(g.receivedDate), stage: STAGE.goodsReceipt, title: `Goods received ${g.grNo}`, detail: word(g.status), tone: g.status === "recalled" ? "red" : "green", icon: <ClipboardCheckIcon className={icon} /> });

  // the record keeps no per-change history: only its status now and when it last changed
  const edited = new Date(po.updatedAt).getTime() - new Date(po.createdAt).getTime() > 60_000;
  if (po.status === "cancelled")
    ev.push({ at: new Date(po.updatedAt), stage: STAGE.closing, title: "Cancelled", tone: "red", icon: <XCircleIcon className={icon} /> });
  else if (po.status === "fulfilled")
    ev.push({ at: new Date(po.updatedAt), stage: STAGE.closing, title: "Fulfilled", tone: "green", icon: <CheckCircle2Icon className={icon} /> });
  else if (po.status === "draft" && edited)
    ev.push({ at: new Date(po.updatedAt), stage: STAGE.closing, title: "Last edited", tone: "slate", icon: <PencilIcon className={icon} /> });

  return ev;
}

// Hovering a Supplier PO card in the list shows its trail (components/history-hover.tsx).
// centralized: the card is from the centralized list (any of the owner's companies).
export function PoTrailHover({ id, poNo, centralized = false, children }: { id: string; poNo: string; centralized?: boolean; children: React.ReactElement }) {
  const load = centralized ? getPurchaseOrderHistoryCentralized : getPurchaseOrderHistory;
  const [footer, setFooter] = useState<{ href: string } | null>(null);
  return (
    <HistoryHover label={poNo} footer={footer} load={async () => {
      const [h, revs] = await Promise.all([load(id), amendmentEvents("po", id)]);
      const cpo = h?.cpos[0];
      if (cpo) setFooter({ href: `/dashboard/sales/customer-po/${centralized ? "centralized/" : ""}${cpo.id}/trail` });
      return h ? [...buildPoHistory(h), ...amended(revs, "po", STAGE.supplierPo)] : null;
    }}>
      {children}
    </HistoryHover>
  );
}
