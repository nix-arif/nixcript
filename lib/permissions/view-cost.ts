// Who may see what we pay suppliers, on requisitions and supplier POs. The cost is removed on the server,
// so it never reaches the browser of someone who may not see it.

import { getUserPermissions } from "./get-user-permissions";
import { hasAccess } from "./has-access";

// an approver can't approve what they can't see
const COST_KEYS = ["purchase-order:view-cost", "purchase-order:approve", "purchase-requisition:approve"];

export const permsAllowCost = (perms: string[]) => COST_KEYS.some((k) => hasAccess(perms, k));

export async function canViewCost(userId: string, orgId: string): Promise<boolean> {
  return permsAllowCost(await getUserPermissions(userId, orgId));
}

/** For creating and editing: someone who can't see the prices would save them back blank. */
export async function assertViewCost(userId: string, orgId: string): Promise<void> {
  if (!(await canViewCost(userId, orgId))) throw new Error("You need the View Supplier Cost Prices permission to do this");
}

const blank = <T extends object>(row: T, keys: string[]): T => {
  const out = { ...row } as Record<string, unknown>;
  for (const k of keys) if (k in out) out[k] = null;
  return out as T;
};

// requisitions, supplier POs and their lines
const DOC_COST = ["discountPct", "discountAmt", "subtotal", "sst", "sstPct", "grandTotal", "pricingMarginPct", "miscExpenses", "exchangeRates", "supplierQuotationKey"];
const LINE_COST = ["estimatedUnitCost", "totalEstimatedCost", "unitPrice", "totalPrice", "discountPct", "discountAmt"];

export const withoutDocCost = <T extends object>(doc: T): T => {
  const out = blank(doc, DOC_COST) as T & { notes?: string | null };
  // an intercompany PO's notes spell out its pricing rule ("Customer PO price − 30%")
  if (out.notes) out.notes = out.notes.split("\n").filter((l) => !l.startsWith("Intercompany pricing")).join("\n");
  return out;
};
export const withoutLineCost = <T extends object>(line: T): T => blank(line, LINE_COST);
