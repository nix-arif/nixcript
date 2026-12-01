"use client";

// A sales order item's picture, from the public product images on R2 (helper/product-image.ts). An OEM
// item is made like its design brand code's product, so its picture is that one's (never the emboss
// code's); any other item's is its own code's. Each file type images are uploaded as is tried. Click to
// see the line in the item viewer (components/item-viewer.tsx).

import { reloadIfFailed } from "@/hooks/reload-failed-image";
import { useState } from "react";
import { getProductImageUrl } from "@/helper/product-image";
import type { ViewerTrigger } from "@/components/item-viewer";

const EXTENSIONS = ["jpg", "jpeg", "png", "webp"];

export function SoItemImage({ productCode, designCode, viewer }: { productCode?: string | null; designCode?: string | null; viewer: ViewerTrigger }) {
  const code = designCode?.trim() || productCode?.trim();
  const codes = code ? [code] : [];
  // keyed by the codes: a changed code starts the search again
  return <ImageSearch key={codes.join("\n")} codes={codes} viewer={viewer} />;
}

function ImageSearch({ codes, viewer }: { codes: string[]; viewer: ViewerTrigger }) {
  const candidates = codes.flatMap((code) => EXTENSIONS.map((ext) => ({ code, src: getProductImageUrl(code, ext) }))).filter((c) => c.src);
  const [tried, setTried] = useState(0);
  const found = candidates[tried];

  if (!found) return <button {...viewer.mark} type="button" onClick={viewer.open} title="View item" aria-label="View item (no image)" className="flex h-9 w-9 items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">—</button>;

  return (
    <button
      {...viewer.mark}
      type="button"
      onClick={viewer.open}
      aria-label={`View item with image of ${found.code}`}
      title="View item"
      className="block h-9 w-9 shrink-0 overflow-hidden rounded border border-border bg-background outline-none transition-opacity hover:opacity-80 focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={reloadIfFailed} src={found.src} alt="" loading="lazy" className="h-full w-full object-contain" onError={() => setTried((n) => n + 1)} />
    </button>
  );
}
