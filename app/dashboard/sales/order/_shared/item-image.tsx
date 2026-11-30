"use client";

// A sales order item's picture, from the public product images on R2 (helper/product-image.ts). An OEM
// item is made like its design brand code's product, so its picture is that one's (never the emboss
// code's); any other item's is its own code's. Each file type images are uploaded as is tried. Click to
// see it larger.

import { useState } from "react";
import { XIcon } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { getProductImageUrl } from "@/helper/product-image";

const EXTENSIONS = ["jpg", "jpeg", "png", "webp"];

export function SoItemImage({ productCode, designCode }: { productCode?: string | null; designCode?: string | null }) {
  const code = designCode?.trim() || productCode?.trim();
  const codes = code ? [code] : [];
  // keyed by the codes: a changed code starts the search again
  return <ImageSearch key={codes.join("\n")} codes={codes} />;
}

function ImageSearch({ codes }: { codes: string[] }) {
  const candidates = codes.flatMap((code) => EXTENSIONS.map((ext) => ({ code, src: getProductImageUrl(code, ext) }))).filter((c) => c.src);
  const [tried, setTried] = useState(0);
  const [open, setOpen] = useState(false);
  const found = candidates[tried];

  if (!found) return <span className="flex h-9 w-9 items-center justify-center text-muted-foreground" title="No image">—</span>;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`View image of ${found.code}`}
        title="View image"
        className="block h-9 w-9 shrink-0 overflow-hidden rounded border border-border bg-background outline-none transition-opacity hover:opacity-80 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={found.src} alt="" loading="lazy" className="h-full w-full object-contain" onError={() => setTried((n) => n + 1)} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-lg" showCloseButton={false}>
          <DialogTitle className="sr-only">{found.code}</DialogTitle>
          <div className="relative bg-muted/30">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={found.src} alt={found.code} className="max-h-[65vh] w-full object-contain" />
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/50 text-white hover:bg-black/70"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="truncate border-t px-4 py-3 font-mono text-xs text-muted-foreground">{found.code}</p>
        </DialogContent>
      </Dialog>
    </>
  );
}
