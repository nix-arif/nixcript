// GET /api/purchase-order/<id>/spreadsheet
// The saved supplier PO as an Excel file, laid out like the requisition's (lib/procurement/pr-sheet.ts).

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { salesOrderItem } from "@/db/schema";
import { auth } from "@/lib/auth";
import { getPurchaseOrderDetail, getPurchaseOrderDetailCentralized } from "@/server/purchase-order";
import { prWorkbook } from "@/lib/procurement/pr-sheet";
import { linePicture } from "@/lib/procurement/line-picture";
import { sheetResponse } from "@/lib/procurement/sheet-response";
import { oemDetails } from "@/lib/procurement/so-oem";

const date = (d: Date | string) => new Date(d).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur" });

/** The PO in the active company; else one of the owner's other companies, for someone who sees its prices. */
async function findOrder(id: string) {
  const own = await getPurchaseOrderDetail(id).catch(() => null);
  if (own) return own;
  const central = await getPurchaseOrderDetailCentralized(id).catch(() => null);
  return central?.canEdit ? central : null;
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const order = await findOrder(id); // checks the permission and the company
  if (!order) return new Response("Not Found", { status: 404 });
  if (!order.canSeeCost) return new Response("Forbidden", { status: 403 });

  // a line saved without its sourcing (an older PO from a requisition) takes it from the sales order
  const soItems = order.salesOrderId ? await db.select().from(salesOrderItem).where(eq(salesOrderItem.salesOrderId, order.salesOrderId)) : [];

  const lines = await Promise.all(order.items.map(async (i) => {
    const oem = i.sourcingType === "oem"
      ? { brandName: i.designBrandName, brandCode: i.designBrandCode?.trim() || null, embossCode: i.privateLabelCode }
      : i.sourcingType ? null : oemDetails(soItems, i.productCode, i.customerPoNo);
    return {
      no: i.rowNo, prNo: i.prRowNo, oem, productCode: i.productCode, description: i.description, qty: i.qty, uom: i.uom, cost: i.unitPrice, discountPct: i.discountPct, discountAmt: i.discountAmt, currency: i.currency || order.currency,
      ...(await linePicture(i.imageUrl, (oem?.brandCode || i.productCode || "").trim())),
    };
  }));

  const supplier = (order.supplierSnapshot as { name?: string } | null)?.name ?? null;
  const details: [string, string][] = [["PO No", order.poNo ?? "—"], ["Date", date(order.poDate ?? order.createdAt)], ["Supplier", supplier ?? "—"]];
  if (order.expectedDeliveryDate) details.push(["Expected Delivery", date(order.expectedDeliveryDate)]);
  if (order.deliveryAddress) details.push(["Delivery Address", order.deliveryAddress]);

  // this file goes to the supplier: no selling prices, profit or expenses
  const workbook = prWorkbook({ title: "PURCHASE ORDER", sheetName: "Purchase Order", costHeader: "Unit Price", sstPct: Number(order.sstPct ?? 0), discount: { pct: order.discountPct, amt: order.discountAmt }, details, lines, notes: order.notes });
  return sheetResponse(workbook, ["Purchase Order", order.poNo, supplier]);
}
