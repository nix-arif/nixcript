// Leave actions return their errors, because a message thrown by a server action is hidden in
// production. `must` turns a returned error back into a throw for the caller's catch.

class ActionError extends Error {}

export async function must(call: Promise<{ ok: true } | { ok: false; title: string }>): Promise<void> {
  const res = await call;
  if (!res.ok) throw new ActionError(res.title);
}

/** The text for a toast: the reason the server gave, or `fallback` when the request itself failed. */
export function errorText(err: unknown, fallback: string): string {
  return err instanceof ActionError ? err.message : `${fallback}. Check your connection, refresh the page and try again.`;
}

/** Why the upload address was refused (file too large, type not allowed, no permission). */
export async function uploadRefusal(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? "the upload was refused";
}
