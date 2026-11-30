// A requisition line doesn't record whether it is OEM: its sales order line does, with the design details.

type SoLine = {
  productCode: string | null;
  sourceCustomerPoNo?: string | null;
  sourcingType?: string | null;
  designBrandName?: string | null;
  designBrandCode?: string | null;
  privateLabelCode?: string | null;
};

const norm = (c: string | null | undefined) => (c ?? "").trim().toLowerCase();

/** The OEM details of the line with this code (from its own customer PO first), or null for a trading line. */
export function oemDetails(soLines: SoLine[], code: string | null | undefined, cpoNo?: string | null) {
  if (!norm(code)) return null;
  const same = soLines.filter((s) => norm(s.productCode) === norm(code));
  const line = same.find((s) => s.sourceCustomerPoNo === cpoNo) ?? same[0];
  return line?.sourcingType === "oem"
    ? { brandName: line.designBrandName ?? null, brandCode: line.designBrandCode?.trim() || null, embossCode: line.privateLabelCode ?? null }
    : null;
}
