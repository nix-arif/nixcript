// Where an intercompany sales order / customer PO came from: the sibling company's PO and the end customers behind it.

import type { IntercompanySource } from "@/server/sales-order";

type Customer = IntercompanySource["customers"][number];

function CustomerText({ c }: { c: Customer }) {
  return (
    <>
      <span className="font-medium text-foreground">{c.name ?? "—"}</span>
      {c.organization && <span> · {c.organization}</span>}
      {c.customerPoNos.length > 0 && <span className="ml-1 font-mono text-[11px]">({c.customerPoNos.join(", ")})</span>}
    </>
  );
}

/** One line for a list row */
export function IntercompanySourceLine({ source }: { source: IntercompanySource }) {
  const customers = source.customers;
  return (
    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
      From {source.organizationName ?? "a sibling company"}
      {source.poNo ? ` · PO ${source.poNo}` : ""}
      {customers.length > 0 && (
        <>
          {" · End customer: "}
          <CustomerText c={customers[0]} />
          {customers.length > 1 && ` +${customers.length - 1} more`}
        </>
      )}
    </p>
  );
}

/** The full block for a detail page */
export function IntercompanySourceBlock({ source }: { source: IntercompanySource }) {
  return (
    <div className="mt-3 border-t border-border/50 pt-3">
      <p className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">
        Intercompany{source.poNo ? ` · from PO ${source.poNo}` : ""}
        {source.organizationName ? ` · ${source.organizationName}` : ""}
      </p>
      {source.customers.length > 0 ? (
        <ul className="space-y-1">
          {source.customers.map((c, i) => (
            <li key={i} className="text-xs text-muted-foreground">
              End customer: <CustomerText c={c} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No end customer recorded on the PO</p>
      )}
    </div>
  );
}
