"use client";

// A supplier PO line made from a requisition carries the tags the requisition shows on that line: under
// its code, description and quantity (those from the sales order included) and under its picture.

import { useEffect, useRef, useState } from "react";
import { DatabaseIcon, ImageIcon, PencilIcon, ShoppingCartIcon } from "lucide-react";
import { getPoPrDetails, type PoPrDetails, type PoPrLine } from "@/server/pr-pricing";
import { InheritedCodeTags, InheritedEditTags, InheritedQtyTags } from "@/app/dashboard/procurement/requisition/_pricing";
import { cn } from "@/lib/utils";

/** The requisition line behind each supplier PO line, by key (server/pr-pricing.ts getPoPrDetails). */
export function usePoPrDetails(requisitionId: string | null | undefined, lines: PoPrLine[], organizationId?: string) {
  const [details, setDetails] = useState<Record<string, PoPrDetails>>({});
  const query = JSON.stringify(lines.map((l) => [l.key, l.productCode ?? "", l.cpoNo ?? "", l.prRowNo ?? ""]));
  const latest = useRef(lines);
  useEffect(() => { latest.current = lines; });
  useEffect(() => {
    if (!requisitionId) return;
    let live = true;
    const t = setTimeout(() => {
      getPoPrDetails(requisitionId, latest.current.map(({ key, productCode, cpoNo, prRowNo }) => ({ key, productCode, cpoNo, prRowNo })), organizationId)
        .then((d) => { if (live) setDetails(d); })
        .catch(() => {});
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [query, requisitionId, organizationId]);
  return requisitionId ? details : {};
}

const TAG = "inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md border";

export function PrCodeTags({ details }: { details?: PoPrDetails }) {
  return <InheritedCodeTags details={details?.so} hideSourcing />;
}

export function PrQtyTags({ details }: { details?: PoPrDetails }) {
  return <InheritedQtyTags details={details?.so} />;
}

/** For a description still the requisition's: where the requisition says it came from. */
export function PrDescriptionTags({ details }: { details?: PoPrDetails }) {
  if (!details?.descriptionSource) return null;
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-1">
      {details.descriptionSource === "so" && (
        <>
          <span className={cn(TAG, "bg-green-50 text-green-700 border-green-200 dark:bg-green-950/40 dark:text-green-400 dark:border-green-800")}><ShoppingCartIcon className="w-3 h-3 shrink-0" />from sales order</span>
          <InheritedEditTags details={details.so} editedBy={details.editedBy} />
        </>
      )}
      {details.descriptionSource === "catalog" && (
        <span className={cn(TAG, "bg-blue-50 text-blue-600 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-800")}><DatabaseIcon className="w-3 h-3 shrink-0" />auto-filled from catalog</span>
      )}
      {details.descriptionSource === "user" && (
        <span className={cn(TAG, "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800")}><PencilIcon className="w-3 h-3 shrink-0" />{details.requestedByName ?? "user"} edited PR</span>
      )}
    </div>
  );
}

export function PrImageTag({ details, uploaded, productCode }: { details?: PoPrDetails; uploaded: boolean; productCode?: string | null }) {
  if (!details || (!uploaded && !productCode?.trim())) return null;
  return (
    <span className={cn(TAG, "mt-0.5", uploaded
      ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800"
      : "bg-muted text-muted-foreground border-border/60")}>
      {uploaded ? <><ImageIcon className="w-3 h-3 shrink-0" />uploaded</> : <><DatabaseIcon className="w-3 h-3 shrink-0" />from catalog</>}
    </span>
  );
}
