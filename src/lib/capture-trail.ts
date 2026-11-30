/**
 * A capture's trail for the capture page in the new layout: how it went from
 * learned to applied, in four steps. Pure, from the page's CaptureDetail.
 *
 *   Captured ──> Matched ──> Handed off ──> Applied
 *   (date)       (fit, repo,   (HANDOFFS.md   (APPLIED rows in the
 *                 files)        row)            capture's Applications)
 *
 * done: happened · current: waiting on someone · todo: not yet ·
 * skipped: passed over (applied without a handoff).
 */

import type { CaptureApplication, CaptureDetail, CaptureWhere } from "./capture-detail";
import { handoffStatus, type HandoffState } from "./handoff-status";
import { isWaiting } from "./handoffs";

export type StepState = "done" | "current" | "todo" | "skipped";

interface Step { state: StepState; title: string; text: string | null; date?: string | null }
export type TrailStep =
  | (Step & { key: "captured" })
  | (Step & { key: "matched"; fit: string | null; repo: string | null; files: CaptureWhere["files"]; also: string[] })
  | (Step & { key: "handed"; handoff: HandoffState | null })
  | (Step & { key: "applied"; applications: CaptureApplication[] });

const sameRepo = (a: string, b: string | null | undefined) => !!b && a.toLowerCase() === b.toLowerCase();

/** The handoff to show: the matched repo's row, else a waiting one, else the newest. */
function pickHandoff(rows: HandoffState[], repo: string | null): HandoffState | null {
  if (rows.length === 0) return null;
  const newest = [...rows].sort((a, b) => b.since.localeCompare(a.since));
  return rows.find((r) => sameRepo(r.repo, repo)) ?? newest.find((r) => isWaiting(r.status.trim().toLowerCase())) ?? newest[0]!;
}

export function captureTrail(c: CaptureDetail): TrailStep[] {
  const w = c.where;
  const applications = [...c.applications]
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((a) => ({ ...a, commit: a.commit ? a.commit.slice(0, 7) : null }));
  const applied = applications.length > 0;

  const matched: TrailStep = !w
    ? { key: "matched", state: "todo", title: "Matched", text: "Not matched to your code yet.", fit: null, repo: null, files: [], also: [] }
    : {
        key: "matched", state: "done", title: "Matched", fit: w.fit, repo: w.repo, files: w.files, also: (w.also ?? []).map((a) => a.repo),
        text: w.repo ? null : "Nothing in your code repos fits it yet.",
      };

  const row = pickHandoff(c.handoffs ?? [], w?.repo ?? null);
  const shown = handoffStatus(row);
  const waiting = !!row && isWaiting(row.status.trim().toLowerCase());
  const handed: TrailStep = row
    ? { key: "handed", state: waiting && !applied ? "current" : "done", title: "Handed off", date: row.since || null, text: shown.text, handoff: row }
    : applied
      ? { key: "handed", state: "skipped", title: "Handed off", text: "Applied without a handoff.", handoff: null }
      : { key: "handed", state: "todo", title: "Handed off", text: w?.repo ? "Not handed off yet." : null, handoff: null };

  return [
    { key: "captured", state: "done", title: "Captured", date: c.date || null, text: c.coreIdea },
    matched,
    handed,
    applied
      ? { key: "applied", state: "done", title: "Applied", date: applications[0]!.date, text: null, applications }
      : { key: "applied", state: "todo", title: "Applied", text: "Shows the commit once your coding agent uses it.", applications: [] },
  ];
}
