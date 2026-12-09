"use client";

import { useEffect, useState } from "react";
import { getLeaveAvailableOn } from "@/server/leave";

/**
 * Days available for leave starting on the chosen date. It can differ from today's balance:
 * next year has its own, and expiring days don't cover leave after they expire.
 * null until a type and date are chosen and the answer is in.
 */
export function useAvailableOn(leaveTypeId: string, startDate: string, forUserId?: string): number | null {
  const [answer, setAnswer] = useState<{ key: string; days: number | null } | null>(null);
  const key = leaveTypeId && startDate ? `${forUserId ?? ""}|${leaveTypeId}|${startDate}` : "";
  useEffect(() => {
    if (!key) return;
    let off = false;
    getLeaveAvailableOn(leaveTypeId, startDate, forUserId)
      .then((days) => { if (!off) setAnswer({ key, days }); })
      .catch(() => {});
    return () => { off = true; };
  }, [key, leaveTypeId, startDate, forUserId]);
  return answer && answer.key === key ? answer.days : null;
}
