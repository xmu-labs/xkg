"use client";

import { useEffect, useRef, useState } from "react";

/** True once the server runs a newer build than the one this page loaded with; checked every minute. */
export function useNewVersion(): boolean {
  const [available, setAvailable] = useState(false);
  const initialBuildId = useRef<string | null>(null);
  useEffect(() => {
    async function check() {
      try {
        const res = await fetch("/api/version");
        if (!res.ok) return;
        const data = (await res.json()) as { buildId: string };
        if (!initialBuildId.current) initialBuildId.current = data.buildId;
        else if (data.buildId !== initialBuildId.current && data.buildId !== "unknown") setAvailable(true);
      } catch { /* silently ignore network errors */ }
    }
    void check();
    const interval = setInterval(() => void check(), 60_000);
    return () => clearInterval(interval);
  }, []);
  return available;
}
