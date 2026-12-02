"use client";

import { useEffect } from "react";

// Only fires if the ROOT layout itself throws (very rare — root layout does
// no data-fetching). Must render its own <html>/<body> since it replaces the
// entire tree, including the root layout, when triggered.
export default function GlobalError({
  error,
  unstable_retry,
  reset,
}: {
  error: Error & { digest?: string };
  unstable_retry?: () => void;
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[global-error]", error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: "100vh", gap: 16, padding: 24, textAlign: "center", fontFamily: "system-ui, sans-serif" }}>
          <h2 style={{ fontSize: 18, fontWeight: 600 }}>niXcriP could not start</h2>
          <p style={{ fontSize: 14, color: "#666", maxWidth: 360 }}>
            Something went wrong while loading the application. Nothing was changed or lost. Reload the page; if it keeps happening, tell your administrator and quote the reference below.
          </p>
          {error.digest && (
            <p style={{ fontSize: 11, color: "#999", fontFamily: "monospace" }}>Reference: {error.digest}</p>
          )}
          <button
            onClick={unstable_retry ?? reset}
            style={{ height: 32, padding: "0 12px", borderRadius: 6, background: "#111", color: "#fff", fontSize: 14, border: "none", cursor: "pointer" }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
