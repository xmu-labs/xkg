"use client";

import { useEffect, useState } from "react";
import type { LinkCheck } from "@/lib/captures";

const OFFLINE = "The original page is offline. What you learned from it is saved in your knowledge repo.";
const UNSURE = "The AI wasn't sure about this one. Worth a quick read.";

/** What the source check found, as notes for a row; empty when the capture looks fine. */
export function flagNotes(check: LinkCheck | undefined): string[] {
  switch (check?.status) {
    case "stale": return [OFFLINE];
    case "low_confidence": return [UNSURE];
    case "stale_and_low_confidence": return [OFFLINE, UNSURE];
    default: return [];
  }
}

/** Where an unfinished source check stopped, kept per browser; null when none. */
const CURSOR_KEY = "xkg-source-check-after";
function readCursor(): string | null {
  try { return localStorage.getItem(CURSOR_KEY); } catch { return null; }
}
function writeCursor(after: string | null): void {
  try { after ? localStorage.setItem(CURSOR_KEY, after) : localStorage.removeItem(CURSOR_KEY); } catch { /* private mode: start over next time */ }
}

/**
 * Source check: quietly, page by page, as soon as the home opens. It only
 * adds notes to rows, so any failure (even a 401) means no notes, never an
 * error or a redirect. Pages follow the last checked filename, so a capture
 * archived meanwhile never makes the next page skip one. When the hourly
 * quota runs out mid-way, the place is kept in this browser so the next
 * visit carries on instead of starting over. Leaving the page aborts the
 * request in flight.
 */
export function useSourceCheck(): Record<string, LinkCheck> {
  const [checks, setChecks] = useState<Record<string, LinkCheck>>({});
  useEffect(() => {
    const aborter = new AbortController();
    void (async () => {
      for (let after: string | null = readCursor(); ; ) {
        const res = await fetch("/api/captures/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(after ? { after } : {}), signal: aborter.signal });
        if (res.status === 429) return writeCursor(after);
        if (!res.ok) return;
        const data = (await res.json()) as { results: LinkCheck[]; last: string | null };
        if (aborter.signal.aborted) return;
        setChecks((c) => ({ ...c, ...Object.fromEntries(data.results.map((r) => [r.filename, r])) }));
        if (data.last === null || data.results.length === 0) return writeCursor(null);
        after = data.last;
      }
    })().catch(() => { /* no notes this time */ });
    return () => aborter.abort();
  }, []);
  return checks;
}
