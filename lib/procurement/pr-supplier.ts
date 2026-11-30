// How a requisition's lines are grouped by preferred supplier, for the page's download menu and the file.
export const NO_SUPPLIER = "none";
export const supplierKey = (l: { preferredSupplierId?: string | null; preferredSupplierName?: string | null }) =>
  l.preferredSupplierId || l.preferredSupplierName?.trim() || NO_SUPPLIER;
