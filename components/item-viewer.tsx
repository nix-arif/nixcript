"use client";

// One viewer for an item table (sales order, requisition, supplier PO): clicking a line's picture shows the
// line with its details, and the arrow keys or the buttons go to the previous or next line.
//
// The table's page calls useItemViewer() with its lines, gives each picture `viewer.trigger(key)`, and
// renders `viewer.dialog` outside the table. "Previous" and "next" follow the order the pictures are in on
// the page, so a table that regroups its rows needs nothing more.

import { useId, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, ImageOffIcon, UploadIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { getProductImageUrl } from "@/helper/product-image";
import { cn } from "@/lib/utils";

const EXTENSIONS = ["jpg", "jpeg", "png", "webp"];

export type ViewerItem = {
  key: string;
  /** the line number the table shows */
  no: number | string | null | undefined;
  /** under the line number, e.g. a supplier PO line's requisition line */
  subNo?: string | null;
  productCode?: string | null;
  designBrandName?: string | null;
  designCode?: string | null;
  embossCode?: string | null;
  description?: string | null;
  cpoDescription?: string | null;
  qty?: number | string | null;
  uom?: string | null;
  /** the code the catalogue picture is under */
  imageCode?: string | null;
  /** a picture uploaded for this line, shown instead of the catalogue's */
  imageUrl?: string | null;
  /** an OEM line's emboss code: its catalogue picture can differ from the design's, so both are shown */
  embossImageCode?: string | null;
  onReplace?: () => void;
};

/** What a line's picture takes: spread `mark` on it (picture or placeholder), call `open` when clicked. */
export type ViewerTrigger = {
  mark: { ref: (el: HTMLElement | null) => void };
  open: () => void;
};

export function useItemViewer(items: ViewerItem[], { showDesign = true }: { showDesign?: boolean } = {}) {
  const id = useId();
  // the lines in page order, taken when the viewer opens, and the one being looked at (kept after closing,
  // for the closing animation)
  const [view, setView] = useState<{ keys: string[]; at: number; open: boolean } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  // the picture that was clicked, which gets the focus back (not after "Replace image")
  const clicked = useRef<HTMLElement | null>(null);

  const byKey = new Map(items.map((i) => [i.key, i]));
  const keys = view?.keys.filter((k) => byKey.has(k)) ?? [];
  const at = Math.min(view?.at ?? 0, keys.length - 1);
  const item = view ? byKey.get(keys[at]) : undefined;

  function openAt(key: string) {
    const onPage = [...document.querySelectorAll<HTMLElement>("[data-item-viewer]")]
      .filter((el) => el.dataset.itemViewer === id)
      .map((el) => el.dataset.itemKey ?? "");
    // a blank line (nothing entered yet) is passed over
    const list = [...new Set(onPage)].filter((k) => {
      const i = byKey.get(k);
      return !!i && (k === key || !!(i.productCode?.trim() || i.description?.trim() || i.imageUrl));
    });
    if (!list.includes(key)) return;
    clicked.current = document.activeElement as HTMLElement | null;
    setView({ keys: list, at: list.indexOf(key), open: true });
  }

  const trigger = (key: string): ViewerTrigger => ({
    // set in the browser only: a blank line's key is random, so it differs between the server's render and this one
    mark: { ref: (el) => { if (el) { el.dataset.itemViewer = id; el.dataset.itemKey = key; } } },
    open: () => openAt(key),
  });

  function go(step: number) {
    const next = at + step;
    if (next >= 0 && next < keys.length) setView({ keys, at: next, open: true });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    // React events pass from a dialog to the page around it, whose arrow keys move between fields and rows
    if (e.key !== "Escape") e.stopPropagation();
    const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
    if (step === 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    go(step);
  }

  const close = () => setView((v) => v && { ...v, open: false });

  const dialog = (
    <Dialog open={!!item && !!view?.open} onOpenChange={(o) => { if (!o) close(); }}>
      {item && (
        <DialogContent
          ref={panel}
          tabIndex={-1}
          showCloseButton={false}
          aria-describedby={undefined}
          onKeyDown={onKeyDown}
          onOpenAutoFocus={(e) => { e.preventDefault(); panel.current?.focus(); }}
          onCloseAutoFocus={(e) => { e.preventDefault(); clicked.current?.focus({ preventScroll: true }); }}
          className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 outline-none sm:max-w-3xl"
        >
          <div className="flex items-center gap-3 border-b px-4 py-2.5">
            <DialogTitle className="min-w-0 flex-1 truncate text-sm">
              Item {item.no ?? "—"}
              {item.subNo && <span className="ml-2 text-xs font-normal text-muted-foreground">{item.subNo}</span>}
              {item.productCode?.trim() && <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{item.productCode}</span>}
            </DialogTitle>
            <span aria-live="polite" className="shrink-0 text-xs tabular-nums text-muted-foreground">{at + 1} of {keys.length}</span>
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto md:grid md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] md:overflow-hidden">
            <div className="flex flex-col divide-y bg-muted/30 md:h-[60vh]">
              {pictures(item, showDesign).map((p) => (
                <ViewerImage key={`${item.key}|${p.label ?? ""}|${p.code ?? ""}|${p.url ?? ""}`} {...p} />
              ))}
            </div>
            <dl className="space-y-3 p-4 text-sm md:h-[60vh] md:overflow-y-auto md:border-l">
              <div className="grid grid-cols-2 gap-3">
                <Detail label="Line no.">{item.no ?? null}{item.subNo ? ` · ${item.subNo}` : ""}</Detail>
                <Detail label="Qty">{item.qty != null && `${item.qty}`.trim() ? `${item.qty}${item.uom?.trim() ? ` ${item.uom}` : ""}` : null}</Detail>
              </div>
              {showDesign && (
                <>
                  <Detail label="Design brand name">{item.designBrandName}</Detail>
                  <div className="grid grid-cols-2 gap-3">
                    <Detail label="Design code" mono>{item.designCode}</Detail>
                    <Detail label="Emboss code" mono>{item.embossCode}</Detail>
                  </div>
                </>
              )}
              <Detail label="Description">{item.description}</Detail>
              <Detail label="CPO description">{item.cpoDescription}</Detail>
            </dl>
          </div>

          <div className="flex items-center gap-2 border-t px-4 py-2.5">
            {/* aria-disabled, not disabled: a disabled button drops the focus, and the arrow keys with it */}
            <Button variant="outline" size="sm" onClick={() => go(-1)} aria-disabled={at === 0} className="gap-1 aria-disabled:cursor-default aria-disabled:opacity-40">
              <ChevronLeftIcon className="h-3.5 w-3.5" /> Previous
            </Button>
            <Button variant="outline" size="sm" onClick={() => go(1)} aria-disabled={at === keys.length - 1} className="gap-1 aria-disabled:cursor-default aria-disabled:opacity-40">
              Next <ChevronRightIcon className="h-3.5 w-3.5" />
            </Button>
            <span className="hidden text-xs text-muted-foreground sm:inline">or use the arrow keys</span>
            {item.onReplace && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto gap-1.5"
                onClick={() => { const replace = item.onReplace!; clicked.current = null; close(); replace(); }}
              >
                <UploadIcon className="h-3.5 w-3.5" /> Replace image
              </Button>
            )}
          </div>
        </DialogContent>
      )}
    </Dialog>
  );

  return { trigger, dialog };
}

function Detail({ label, mono, children }: { label: string; mono?: boolean; children: React.ReactNode }) {
  const empty = children == null || children === false || (typeof children === "string" && !children.trim());
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 whitespace-pre-line break-words", mono && !empty && "font-mono text-[13px]", empty && "text-muted-foreground")}>
        {empty ? "—" : children}
      </dd>
    </div>
  );
}

type Picture = { label?: string; code?: string | null; url?: string | null };

// One picture; for an OEM line whose emboss code is another code than the one pictured, each one, labelled.
function pictures(item: ViewerItem, showDesign: boolean): Picture[] {
  const same = (a?: string | null, b?: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  const emboss = showDesign ? item.embossImageCode?.trim() : null;
  if (!emboss || same(emboss, item.imageCode)) return [{ code: item.imageCode, url: item.imageUrl }];
  return [
    ...(item.imageUrl ? [{ label: "Uploaded", url: item.imageUrl }] : []),
    { label: item.designCode?.trim() && same(item.designCode, item.imageCode) ? "Design code" : "Product code", code: item.imageCode },
    { label: "Emboss code", code: emboss },
  ];
}

// An uploaded picture, else the catalogue's under each file type pictures are uploaded as.
function ViewerImage({ label, code, url }: Picture) {
  const catalogue = code?.trim() ? EXTENSIONS.map((ext) => getProductImageUrl(code.trim(), ext)) : [];
  const sources = (url ? [url] : catalogue).filter(Boolean);
  const [tried, setTried] = useState(0);
  const src = sources[tried];
  return (
    // alone it fills the picture side; several share it
    <figure className={cn("relative flex min-h-0 items-center justify-center md:h-auto md:flex-1", label ? "h-[28vh] shrink-0 md:shrink" : "h-[40vh]")}>
      {label && (
        <figcaption className="absolute left-2 top-2 max-w-[calc(100%-1rem)] truncate rounded-md border bg-background/90 px-1.5 py-0.5 text-[11px] text-muted-foreground">
          {label}{code?.trim() && <span className="ml-1 font-mono text-foreground">{code.trim()}</span>}
        </figcaption>
      )}
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={[label, code].filter(Boolean).join(" ") || "Item image"} className="h-full w-full object-contain" onError={() => setTried((n) => n + 1)} />
      ) : (
        <span className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
          <ImageOffIcon className="h-6 w-6" /> No image
        </span>
      )}
    </figure>
  );
}
