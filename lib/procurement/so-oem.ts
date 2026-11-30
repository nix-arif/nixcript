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

/** The sales order line a requisition line stands for: same code, from its own customer PO first. */
export function soLineFor<T extends SoLine>(soLines: T[], code: string | null | undefined, cpoNo?: string | null): T | undefined {
  if (!norm(code)) return undefined;
  const same = soLines.filter((s) => norm(s.productCode) === norm(code));
  return same.find((s) => s.sourceCustomerPoNo === cpoNo) ?? same[0];
}

/** The OEM details of that line, or null for a trading line. */
export function oemDetails(soLines: SoLine[], code: string | null | undefined, cpoNo?: string | null) {
  const line = soLineFor(soLines, code, cpoNo);
  return line?.sourcingType === "oem"
    ? { brandName: line.designBrandName ?? null, brandCode: line.designBrandCode?.trim() || null, embossCode: line.privateLabelCode ?? null }
    : null;
}
