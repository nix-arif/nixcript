import { db } from "@/db";
import { organizationDocument } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { PDFDocument } from "pdf-lib";

const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT!,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
});

// The company's own documents a quotation attached, appended after its pages (in the order chosen).
// A document that can't be read is skipped, never failing the download.
export async function appendCustomDocs(pdfBytes: Uint8Array, organizationId: string, docIds: string[] | null | undefined): Promise<Uint8Array> {
  if (!docIds || docIds.length === 0) return pdfBytes;
  const docs = await db.select().from(organizationDocument).where(and(inArray(organizationDocument.id, docIds), eq(organizationDocument.organizationId, organizationId)));
  if (docs.length === 0) return pdfBytes;
  const out = await PDFDocument.load(pdfBytes);
  for (const id of docIds) {
    const doc = docs.find((d) => d.id === id);
    if (!doc) continue;
    try {
      const res = await s3.send(new GetObjectCommand({ Bucket: process.env.R2_CERTIFICATES_BUCKET!, Key: doc.fileKey }));
      const bytes = await res.Body!.transformToByteArray();
      const src = await PDFDocument.load(bytes);
      (await out.copyPages(src, src.getPageIndices())).forEach((p) => out.addPage(p));
    } catch (e) {
      console.error(`[quotation] custom document ${doc.name} skipped:`, e);
    }
  }
  return out.save();
}
