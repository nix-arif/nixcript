// A document line's picture for a spreadsheet, fetched on the server.
import { getProductImageUrl } from "@/helper/product-image";
import type { PrSheetImage } from "@/lib/procurement/pr-sheet";
import { readSheetImage } from "@/lib/procurement/sheet-image";

async function fetchPicture(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/** The line's own uploaded picture, else the catalogue's picture of its product (an OEM item: of its design). */
export async function linePicture(uploaded: string | null, code: string): Promise<{ image: PrSheetImage | null; imageUrl: string | null }> {
  const candidates = uploaded ? [uploaded] : code ? ["jpg", "jpeg", "png", "webp"].map((ext) => getProductImageUrl(code, ext)).filter(Boolean) : [];
  for (const url of candidates) {
    const bytes = await fetchPicture(url);
    if (!bytes) continue;
    const image = readSheetImage(bytes);
    // a link to an upload would expire, so only a catalogue picture is linked
    return { image, imageUrl: image || uploaded ? null : url };
  }
  return { image: null, imageUrl: null };
}
