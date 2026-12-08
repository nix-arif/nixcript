import { NextRequest, NextResponse } from "next/server";
import { getCachedSession } from "@/lib/auth/cached-session";
import { getUserPermissions } from "@/lib/permissions/get-user-permissions";
import { hasAccess } from "@/lib/permissions/has-access";
import { getTravelFormPresignedUploadUrl } from "@/lib/r2/travel-docs";
import { validateUploadRequest } from "@/lib/uploads/validate";
import { nanoid } from "nanoid";
import { db } from "@/db";
import { travelForm } from "@/db/schema";
import { and, eq } from "drizzle-orm";

export async function POST(req: NextRequest) {
  const session = await getCachedSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return NextResponse.json({ error: "No active org" }, { status: 400 });
  const perms = await getUserPermissions(session.user.id, orgId);
  if (!hasAccess(perms, "travel:apply"))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { travelFormId, fileName, mimeType, fileSize } = await req.json();
  if (!travelFormId || !fileName || !mimeType || !fileSize) {
    return NextResponse.json({ error: "Missing fields" }, { status: 400 });
  }
  // upload links only for the caller's own, still open, travel form
  const [form] = await db
    .select({ userId: travelForm.userId, status: travelForm.status })
    .from(travelForm)
    .where(and(eq(travelForm.id, travelFormId), eq(travelForm.organizationId, orgId)))
    .limit(1);
  if (!form || form.userId !== session.user.id || (form.status !== "DRAFT" && form.status !== "PENDING"))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const uploadError = validateUploadRequest(fileName, fileSize);
  if (uploadError) return NextResponse.json({ error: uploadError }, { status: 400 });
  const ext = fileName.includes(".") ? fileName.split(".").pop() : "bin";
  const key = `travel-forms/${orgId}/${travelFormId}/${nanoid()}.${ext}`;
  const uploadUrl = await getTravelFormPresignedUploadUrl(key, mimeType);
  return NextResponse.json({ uploadUrl, key });
}
