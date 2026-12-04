import { toast } from "sonner";

/**
 * Asks why a document is being recalled (it is kept with the new version of it). null: cancelled, or no reason given.
 * `intro` is the explanation of what recalling does.
 */
export function askRecallReason(docNo: string, intro: string): string | null {
  const answer = window.prompt(`${intro}\n\nWhy is ${docNo} being recalled? (kept with its new version)`);
  if (answer === null) return null;
  const reason = answer.trim();
  if (!reason) { toast.error("Say why it is being recalled"); return null; }
  return reason;
}
