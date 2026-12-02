"use client";

// useState that survives leaving the page and coming back with the browser's back button: the value is kept
// in the tab's sessionStorage under `key` (null: not kept). It is read after the page is shown, so the
// server's first render and the browser's agree.

import { useCallback, useLayoutEffect, useState } from "react";

type Codec<T> = { to: (v: T) => unknown; from: (raw: unknown) => T };

export function usePersistedState<T>(key: string | null, initial: T, codec?: Codec<T>) {
  const [value, setValue] = useState<T>(initial);
  const storageKey = key ? `persisted:${key}` : null;

  useLayoutEffect(() => {
    if (!storageKey) return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw === null) return;
      const parsed = JSON.parse(raw);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring after hydration, so the server render matches
      setValue(codec ? codec.from(parsed) : (parsed as T));
    } catch { /* unreadable or storage blocked: start fresh */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      if (storageKey) {
        try { sessionStorage.setItem(storageKey, JSON.stringify(codec ? codec.to(v) : v)); } catch { /* ignore */ }
      }
      return v;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  return [value, set] as const;
}
