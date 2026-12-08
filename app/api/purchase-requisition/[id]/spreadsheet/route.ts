// GET /api/purchase-requisition/<id>/spreadsheet[?supplier=<key>]
// The saved requisition as an Excel file: every line, or the lines of one preferred supplier.

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { salesOrderItem } from "@/db/schema";
import { auth } from "@/lib/auth";
import { getPurchaseRequisitionDetail } from "@/server/purchase-requisition";
import { getPrProfitContext, getPrSellingPrices } from "@/server/pr-pricing";
import { prWorkbook } from "@/lib/procurement/pr-sheet";
import { linePicture } from "@/lib/procurement/line-picture";
import { sheetResponse } from "@/lib/procurement/sheet-response";
import { NO_SUPPLIER, supplierKey } from "@/lib/procurement/pr-supplier";
import { oemDetails } from "@/lib/procurement/so-oem";

const STATUS: Record<string, string> = {
  draft: "Draft", submitted: "Pending Approval", approved: "Approved",
  partially_ordered: "Partially Ordered", ordered: "Fully Ordered", cancelled: "Cancelled",
};
const date = (d: Date) => d.toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur" });

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  let pr;
  try {
    pr = await getPurchaseRequisitionDetail(id); // checks the permission and the company
  } catch {
    return new Response("Forbidden", { status: 403 });
  }
  if (!pr) return new Response("Not Found", { status: 404 });
  if (!pr.canSeeCost) return new Response("Forbidden", { status: 403 });

  const supplier = new URL(req.url).searchParams.get("supplier");
  const items = supplier === null ? pr.items : pr.items.filter((i) => supplierKey(i) === supplier);
  if (supplier !== null && items.length === 0) return new Response("No lines for that supplier", { status: 404 });
  const supplierName = supplier === null ? null : supplier === NO_SUPPLIER ? "Not chosen" : items[0].preferredSupplierName ?? "Supplier";

  // whether a line is OEM, and its design details, are on the sales order
  const soItems = pr.salesOrderId ? await db.select().from(salesOrderItem).where(eq(salesOrderItem.salesOrderId, pr.salesOrderId)) : [];
  const lines = await Promise.all(items.map(async (i) => {
    const oem = oemDetails(soItems, i.productCode, i.cpoNo);
    return {
      // the requisition's own numbers, also in one supplier's file: its purchase order shows them as "PR No"
      no: i.rowNo,
      oem, productCode: i.productCode, description: i.description, qty: i.qty, uom: i.uom, cost: i.estimatedUnitCost, discountPct: i.discountPct, discountAmt: i.discountAmt, currency: i.currency,
      ...(await linePicture(i.imageUrl, (oem?.brandCode || i.productCode || "").trim())),
    };
  }));

  // the profit and expenses are internal: only in the full requisition
  let costs = null;
  if (supplier === null) {
    const [sold, context] = await Promise.all([
      getPrSellingPrices(pr.salesOrderId, pr.items.map((i) => ({ key: i.id, productCode: i.productCode, cpoNo: i.cpoNo }))),
      getPrProfitContext(pr.salesOrderId),
    ]);
    costs = {
      expenses: pr.miscExpenses ?? [],
      rates: pr.exchangeRates ?? {},
      profit: context.canSeeProfit && pr.salesOrderId ? {
        discountShare: context.discountShare,
        lines: pr.items.map((i) => ({ rowNo: i.rowNo, qty: i.qty, cost: i.estimatedUnitCost, discountPct: i.discountPct, discountAmt: i.discountAmt, currency: i.currency, selling: sold[i.id]?.so ? Number(sold[i.id].so!.price) : sold[i.id]?.onSo ? 0 : null })),
      } : null,
    };
  }

  const details: [string, string][] = [["PR No", pr.prNo], ["Date", date(pr.createdAt)]];
  if (supplierName) details.push(["Supplier", supplierName]);
  else details.push(["Status", STATUS[pr.status] ?? pr.status], ["Sales Order", pr.salesOrderNo ?? "—"]);

  // the notes are the requisition's internal justification, so a supplier's file leaves them out
  const workbook = prWorkbook({ details, lines, notes: supplierName ? null : pr.notes, costs, discount: { pct: pr.discountPct, amt: pr.discountAmt } });
  return sheetResponse(workbook, ["Purchase Requisition", pr.prNo, supplierName]);
}
