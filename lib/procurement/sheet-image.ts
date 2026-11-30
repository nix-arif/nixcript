// A product picture ready for a spreadsheet: its type and size are read from the file itself, since Excel
// takes only JPEG, PNG and GIF.
import type { PrSheetImage } from "@/lib/procurement/pr-sheet";

export function readSheetImage(buffer: Uint8Array): PrSheetImage | null {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const sized = (extension: PrSheetImage["extension"], width: number, height: number) =>
    width > 0 && height > 0 ? { buffer, extension, width, height } : null;
  if (buffer.length > 24 && view.getUint32(0) === 0x89504e47) return sized("png", view.getUint32(16), view.getUint32(20));
  if (buffer.length > 10 && view.getUint32(0) === 0x47494638) return sized("gif", view.getUint16(6, true), view.getUint16(8, true));
  if (buffer.length < 4 || view.getUint16(0) !== 0xffd8) return null;
  // a JPEG's size is in its "start of frame" segment
  for (let at = 2; at + 9 < buffer.length; ) {
    if (buffer[at] !== 0xff) return null;
    const marker = buffer[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return sized("jpeg", view.getUint16(at + 7), view.getUint16(at + 5));
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}
