// GET /api/purchase-requisition/<id>/spreadsheet[?supplier=<key>]
// The saved requisition as an Excel file: every line, or the lines of one preferred supplier.

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { salesOrderItem } from "@/db/schema";
import { auth } from "@/lib/auth";
import { getProductImageUrl } from "@/helper/product-image";
import { getPurchaseRequisitionDetail } from "@/server/purchase-requisition";
import { getPrProfitContext, getPrSellingPrices } from "@/server/pr-pricing";
import { prWorkbook, type PrSheetImage } from "@/lib/procurement/pr-sheet";
import { readSheetImage } from "@/lib/procurement/sheet-image";
import { NO_SUPPLIER, supplierKey } from "@/lib/procurement/pr-supplier";
import { oemDetails } from "@/lib/procurement/so-oem";

const STATUS: Record<string, string> = {
  draft: "Draft", submitted: "Pending Approval", approved: "Approved",
  partially_ordered: "Partially Ordered", ordered: "Fully Ordered", cancelled: "Cancelled",
};
const date = (d: Date) => d.toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kuala_Lumpur" });

async function fetchPicture(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** The line's own uploaded picture, else the catalogue's picture of its product (an OEM item: of its design). */
async function picture(uploaded: string | null, code: string): Promise<{ image: PrSheetImage | null; imageUrl: string | null }> {
  const candidates = uploaded ? [uploaded] : code ? ["jpg", "jpeg", "png", "webp"].map((ext) => getProductImageUrl(code, ext)).filter(Boolean) : [];
  for (const url of candidates) {
    const bytes = await fetchPicture(url);
    if (!bytes) continue;
    const image = readSheetImage(bytes);
    // a link to an upload would expire, so only a catalogue picture is linked
    return { image, imageUrl: image || uploaded ? null : url };
  }
  return { image: null, imageUrl: null };
}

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

  const supplier = new URL(req.url).searchParams.get("supplier");
  const items = supplier === null ? pr.items : pr.items.filter((i) => supplierKey(i) === supplier);
  if (supplier !== null && items.length === 0) return new Response("No lines for that supplier", { status: 404 });
  const supplierName = supplier === null ? null : supplier === NO_SUPPLIER ? "Not chosen" : items[0].preferredSupplierName ?? "Supplier";

  // whether a line is OEM, and its design details, are on the sales order
  const soItems = pr.salesOrderId ? await db.select().from(salesOrderItem).where(eq(salesOrderItem.salesOrderId, pr.salesOrderId)) : [];
  const lines = await Promise.all(items.map(async (i, at) => {
    const oem = oemDetails(soItems, i.productCode, i.cpoNo);
    return {
      // the full file keeps the requisition's row numbers (the profit notes refer to them)
      no: supplier === null ? i.rowNo : at + 1,
      oem, productCode: i.productCode, description: i.description, qty: i.qty, uom: i.uom, cost: i.estimatedUnitCost, currency: i.currency,
      ...(await picture(i.imageUrl, (oem?.brandCode || i.productCode || "").trim())),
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
        lines: pr.items.map((i) => ({ rowNo: i.rowNo, qty: i.qty, cost: i.estimatedUnitCost, currency: i.currency, selling: sold[i.id]?.so ? Number(sold[i.id].so!.price) : sold[i.id]?.onSo ? 0 : null })),
      } : null,
    };
  }

  const details: [string, string][] = [["PR No", pr.prNo], ["Date", date(pr.createdAt)]];
  if (supplierName) details.push(["Supplier", supplierName]);
  else details.push(["Status", STATUS[pr.status] ?? pr.status], ["Sales Order", pr.salesOrderNo ?? "—"]);

  // the notes are the requisition's internal justification, so a supplier's file leaves them out
  const workbook = prWorkbook({ details, lines, notes: supplierName ? null : pr.notes, costs });
  const buffer = await workbook.xlsx.writeBuffer();
  const name = ["Purchase Requisition", pr.prNo, supplierName].filter(Boolean).join(" - ").replace(/[\\/:*?"<>|\r\n]+/g, "-").replace(/[. ]+$/, "") + ".xlsx";
  return new Response(buffer as unknown as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    },
  });
}
