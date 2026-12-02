"use client";

import { ErrorView } from "@/components/error-view";

// A page inside the dashboard failed while loading: the sidebar stays, this fills the page.
// unstable_retry refetches the page's data (reset would only redraw what failed, with the same result).
export default function DashboardError({
  error,
  unstable_retry,
  reset,
}: {
  error: Error & { digest?: string };
  unstable_retry?: () => void;
  reset: () => void;
}) {
  return <ErrorView error={error} retry={unstable_retry ?? reset} where="dashboard/error" />;
}
