"use server";

import { db } from "@/db";
import { organizationDocument, quotation } from "@/db/schema";
import { getSession, requireAccess } from "@/lib/auth/require-access";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";
import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { revalidatePath } from "next/cache";
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const MAX_BYTES = 15 * 1024 * 1024;

const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT!,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
});

export type OrgDocument = { id: string; name: string; fileName: string; fileSize: number; createdAt: Date };

const cols = { id: organizationDocument.id, name: organizationDocument.name, fileName: organizationDocument.fileName, fileSize: organizationDocument.fileSize, createdAt: organizationDocument.createdAt };

// The active company's own documents (Organization Profile page)
export async function listOrganizationDocuments(): Promise<OrgDocument[]> {
  const { orgId } = await requireAccess("organization-profile:read");
  return db.select(cols).from(organizationDocument).where(eq(organizationDocument.organizationId, orgId)).orderBy(desc(organizationDocument.createdAt));
}

// PDFs only: they are merged into the quotation PDF
export async function uploadOrganizationDocument(formData: FormData) {
  const { orgId, userId } = await requireAccess("organization-profile:update");
  const file = formData.get("file") as File | null;
  if (!file || file.size === 0) throw new Error("No file provided");
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) throw new Error("Only PDF files can be attached to a quotation");
  if (file.size > MAX_BYTES) throw new Error("The file is larger than 15 MB");
  const name = String(formData.get("name") ?? "").trim() || file.name.replace(/\.pdf$/i, "");
  const id = nanoid();
  const key = `org-documents/${orgId}/${id}.pdf`;
  await s3.send(new PutObjectCommand({ Bucket: process.env.R2_CERTIFICATES_BUCKET!, Key: key, Body: new Uint8Array(await file.arrayBuffer()), ContentType: "application/pdf" }));
  await db.insert(organizationDocument).values({ id, organizationId: orgId, name, fileKey: key, fileName: file.name, fileSize: file.size, createdBy: userId });
  revalidatePath("/dashboard/organization/organization-profile");
  return id;
}

export async function renameOrganizationDocument(id: string, name: string) {
  const { orgId } = await requireAccess("organization-profile:update");
  const n = name.trim();
  if (!n) throw new Error("Give the document a name");
  await db.update(organizationDocument).set({ name: n }).where(and(eq(organizationDocument.id, id), eq(organizationDocument.organizationId, orgId)));
  revalidatePath("/dashboard/organization/organization-profile");
}

export async function deleteOrganizationDocument(id: string) {
  const { orgId } = await requireAccess("organization-profile:update");
  const [doc] = await db.select().from(organizationDocument).where(and(eq(organizationDocument.id, id), eq(organizationDocument.organizationId, orgId))).limit(1);
  if (!doc) return;
  await db.delete(organizationDocument).where(eq(organizationDocument.id, id));
  // quotations that attached it simply stop listing it
  await s3.send(new DeleteObjectCommand({ Bucket: process.env.R2_CERTIFICATES_BUCKET!, Key: doc.fileKey })).catch(() => {});
  revalidatePath("/dashboard/organization/organization-profile");
}

export async function getOrganizationDocumentUrl(id: string): Promise<string> {
  const { orgId } = await getSession();
  const [doc] = await db.select().from(organizationDocument).where(and(eq(organizationDocument.id, id), eq(organizationDocument.organizationId, orgId))).limit(1);
  if (!doc) throw new Error("Document not found");
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: process.env.R2_CERTIFICATES_BUCKET!, Key: doc.fileKey }), { expiresIn: 600 });
}

// The documents a quotation can attach: those of the company it belongs to
export async function listDocumentsForQuotation(quotationId: string): Promise<OrgDocument[]> {
  const { orgId } = await requireAccess("quotation:read");
  const ownerIds = await getOwnerOrgIds(orgId);
  const [q] = await db.select({ organizationId: quotation.organizationId }).from(quotation).where(and(eq(quotation.id, quotationId), inArray(quotation.organizationId, ownerIds))).limit(1);
  if (!q) return [];
  return db.select(cols).from(organizationDocument).where(eq(organizationDocument.organizationId, q.organizationId)).orderBy(organizationDocument.name);
}

export async function setQuotationCustomDocs(quotationId: string, docIds: string[]) {
  const { orgId } = await requireAccess("quotation:update");
  const ownerIds = await getOwnerOrgIds(orgId);
  const [q] = await db.select({ organizationId: quotation.organizationId }).from(quotation).where(and(eq(quotation.id, quotationId), inArray(quotation.organizationId, ownerIds))).limit(1);
  if (!q) throw new Error("Quotation not found");
  const valid = docIds.length
    ? await db.select({ id: organizationDocument.id }).from(organizationDocument).where(and(inArray(organizationDocument.id, docIds), eq(organizationDocument.organizationId, q.organizationId)))
    : [];
  const keep = docIds.filter((i) => valid.some((v) => v.id === i));
  await db.update(quotation).set({ customDocIds: keep }).where(eq(quotation.id, quotationId));
}
