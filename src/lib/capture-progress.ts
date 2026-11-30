/**
 * How far a capture got, for the one status line each row shows on the
 * captures list. Pure: the route reads INDEX.md, HANDOFFS.md and APPLIED.md
 * once each and hands the rows here.
 *
 *   APPLIED.md row, or filed under applied/ ──> applied (+ newest commit)
 *   HANDOFFS.md row ─────────────────────────> that handoff's state
 *   neither ─────────────────────────────────> null (no status line)
 */

import type { CaptureRow } from "./captures";
import { captureName, isWaiting, type HandoffRow } from "./handoffs";
import { parseLedgerRows } from "./ledger";

export type CaptureProgress =
  | { step: "applied"; commit: string | null; repo: string | null }
  | { step: "handoff"; repo: string; status: string; since: string; fit: string }
  | null;

const EMPTY = "—";

/** Newest first by a YYYY-MM-DD field; on a tie the later row wins, since both files are appended to. */
const newest = <T>(rows: T[], date: (r: T) => string): T[] =>
  rows.map((r, i) => ({ r, i })).sort((a, b) => date(b.r).localeCompare(date(a.r)) || b.i - a.i).map((x) => x.r);

export function captureProgress(row: CaptureRow, handoffs: HandoffRow[], ledger: string | null): CaptureProgress {
  const name = captureName(row.filename);
  const mine = handoffs.filter((h) => captureName(h.capture) === name);
  const appliedIn = mine.find((h) => h.status.trim().toLowerCase() === "applied")?.repo ?? null;

  const applies = ledger ? newest(parseLedgerRows(ledger).filter((r) => captureName(r.capture) === name), (r) => r.date) : [];
  if (applies.length || appliedIn || row.status === "applied") {
    const withCommit = applies.find((r) => r.commit && r.commit !== EMPTY);
    return { step: "applied", commit: withCommit ? withCommit.commit.slice(0, 7) : null, repo: appliedIn };
  }

  const ranked = newest(mine, (h) => h.since);
  const pick = ranked.find((h) => isWaiting(h.status.trim().toLowerCase())) ?? ranked[0];
  if (!pick) return null;
  return { step: "handoff", repo: pick.repo, status: pick.status, since: pick.since, fit: pick.fit };
}

/** Every row with its progress, in the same order. */
export function progressByCapture(rows: CaptureRow[], handoffs: HandoffRow[], ledger: string | null): Array<CaptureRow & { progress: CaptureProgress }> {
  return rows.map((row) => ({ ...row, progress: captureProgress(row, handoffs, ledger) }));
}
