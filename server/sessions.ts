"use server";

// The signed-in user's own live sessions for the Active sessions card, newest first. Read here, not with the auth
// library's listSessions, which returns at most 100 and not the newest.

import { headers } from "next/headers";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/db";
import { session } from "@/db/schema";

export type MySession = {
  id: string;
  token: string;
  ipAddress: string | null;
  location: string | null;
  userAgent: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export async function getMySessions(): Promise<{ currentId: string | null; sessions: MySession[] }> {
  const current = await auth.api.getSession({ headers: await headers() });
  if (!current) return { currentId: null, sessions: [] };
  const sessions = await db
    .select({
      id: session.id, token: session.token, ipAddress: session.ipAddress, location: session.location,
      userAgent: session.userAgent, createdAt: session.createdAt, updatedAt: session.updatedAt,
    })
    .from(session)
    .where(and(eq(session.userId, current.user.id), gt(session.expiresAt, new Date())))
    .orderBy(desc(session.updatedAt))
    .limit(500);
  return { currentId: current.session.id, sessions };
}

// Signs this user out everywhere but here. (Not the auth library's revokeOtherSessions: it only reaches the first 100.)
export async function signOutOtherSessions(): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const current = await auth.api.getSession({ headers: await headers() });
  if (!current) return { ok: false, error: "Not signed in" };
  const gone = await db
    .delete(session)
    .where(and(eq(session.userId, current.user.id), ne(session.id, current.session.id)))
    .returning({ id: session.id });
  return { ok: true, count: gone.length };
}
