"use client";

import { ErrorView } from "@/components/error-view";

// Anything outside the dashboard (sign-in, shared links) that failed while loading.
export default function RootError({
  error,
  unstable_retry,
  reset,
}: {
  error: Error & { digest?: string };
  unstable_retry?: () => void;
  reset: () => void;
}) {
  return <ErrorView error={error} retry={unstable_retry ?? reset} where="root/error" fullScreen />;
}
