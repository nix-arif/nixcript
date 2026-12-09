// Leave days that expire (replacement leave credits, carried-forward days). Pure, so the
// screens, the apply check and next year's carry-forward all count them the same way.

export type Grant = { days: number; expiresOn: string | null }; // expiresOn = last day it can be used, "YYYY-MM-DD"
export type Taking = { days: number; date: string };            // approved or pending leave, by its first day

/**
 * What is left of each expiring grant after the leave taken from it. Leave uses a grant only
 * if it starts on or before the grant's last day, the soonest to expire first.
 */
export function unusedGrants(grants: Grant[], takings: Taking[]): { days: number; expiresOn: string }[] {
  const left = grants
    .filter((g): g is { days: number; expiresOn: string } => g.expiresOn !== null)
    .map((g) => ({ ...g }))
    .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
  for (const taking of [...takings].sort((a, b) => a.date.localeCompare(b.date))) {
    let need = taking.days;
    for (const grant of left) {
      if (need <= 0) break;
      if (grant.expiresOn < taking.date) continue;
      const used = Math.min(grant.days, need);
      grant.days -= used;
      need -= used;
    }
  }
  return left;
}

/** Days that expired before `asOf` without being used — only these come off a balance. */
export function lapsedDays(grants: Grant[], takings: Taking[], asOf: string): number {
  return unusedGrants(grants, takings).reduce((sum, g) => (g.expiresOn < asOf ? sum + g.days : sum), 0);
}
