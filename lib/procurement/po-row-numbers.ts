// A supplier PO made from a requisition keeps the requisition's line numbers, so the two documents (and the
// packing lists and receipts after them) refer to a line by the same number. A supplier gets only some of
// the lines, so the numbers may jump.

type Row = { rowNo: number };

/** `requisitionLastRow`: the requisition's highest number; null or absent: a PO of its own, numbered 1, 2, 3 … */
export function nextRowNo(rows: Row[], requisitionLastRow?: number | null): number {
  if (requisitionLastRow == null) return rows.length + 1;
  // an added line comes after every requisition number, so it can't be taken for one of them
  return Math.max(requisitionLastRow, ...rows.map((r) => r.rowNo)) + 1;
}

/** The lines left after one is removed. */
export function renumbered<T extends Row>(rows: T[], requisitionLastRow?: number | null): T[] {
  return requisitionLastRow == null ? rows.map((r, i) => ({ ...r, rowNo: i + 1 })) : rows;
}
