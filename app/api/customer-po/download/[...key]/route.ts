import { NextRequest, NextResponse } from "next/server";
import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { db } from "@/db";
import { customerPurchaseOrder, documentAmendment } from "@/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getOwnerOrgIds } from "@/lib/org/owner-orgs";

const s3 = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT!,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});

const BUCKET = process.env.R2_CUSTOMER_PURCHASE_ORDER_BUCKET!;

// The address ends in the file's own name (".pdf"), which Cloudflare treats as a static file and
// caches. These answers depend on who is asking, so none of them may be kept: a stored "Not found"
// would outlive a permission change, and a stored redirect would hand the file to the next caller.
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ key: string[] }> },
) {
  const session = await getCachedSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return NextResponse.json({ error: "No active org" }, { status: 400, headers: NO_STORE });
  const perms = await getUserPermissions(session.user.id, orgId);
  // View Customer POs: this company's files. View All Customer POs: every company of the same owner.
  const allOrgs = hasAccess(perms, "customer-po:read:centralized");
  if (!allOrgs && !hasAccess(perms, "customer-po:read"))
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: NO_STORE });
  const orgIds = allOrgs ? await getOwnerOrgIds(orgId) : [orgId];

  const { key: keyParts } = await params;
  const fileKey = keyParts.join("/");

  const [row] = await db
    .select({ id: customerPurchaseOrder.id })
    .from(customerPurchaseOrder)
    .where(
      and(
        inArray(customerPurchaseOrder.organizationId, orgIds),
        eq(customerPurchaseOrder.documentKey, fileKey),
      ),
    )
    .limit(1);

  // or the file an earlier revision of one of those customer POs had
  const [earlier] = row
    ? [row]
    : await db
        .select({ id: documentAmendment.id })
        .from(documentAmendment)
        .innerJoin(customerPurchaseOrder, eq(customerPurchaseOrder.id, documentAmendment.docId))
        .where(
          and(
            eq(documentAmendment.docType, "cpo"),
            inArray(customerPurchaseOrder.organizationId, orgIds),
            sql`${documentAmendment.changes}->'before'->'doc'->>'documentKey' = ${fileKey}`,
          ),
        )
        .limit(1);

  if (!earlier) return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });

  const url = await getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: BUCKET, Key: fileKey }),
    { expiresIn: 900 },
  );
  return NextResponse.redirect(url, { headers: NO_STORE });
}
