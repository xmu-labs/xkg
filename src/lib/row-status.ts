/**
 * The one status line a capture row shows in the new layout, from its
 * progress (see capture-progress.ts). Pure, so the list and its tests share it.
 *
 *   applied ──> "Applied" · commit 3f9a2c1 in o/app      (done)
 *   handoff ──> "Handed off" · Strong fit in o/app, …    (waiting / done / muted)
 *   null ─────> no line
 */

import type { CaptureProgress } from "./capture-progress";
import { shortDate } from "./handoff-status";

export type RowTone = "done" | "waiting" | "muted";
export interface RowStatus {
  label: string;
  /** The rest of the line; null when there's nothing more to say. */
  detail: string | null;
  tone: RowTone;
  /** Shown in code type inside the detail. */
  commit: string | null;
}

const hasFit = (fit: string) => fit.trim() !== "" && fit.trim() !== "—";

export function rowStatus(progress: CaptureProgress): RowStatus | null {
  if (!progress) return null;
  if (progress.step === "applied") {
    const parts = [progress.commit && `commit ${progress.commit}`, progress.repo && `in ${progress.repo}`].filter(Boolean);
    return { label: "Applied", detail: parts.length ? parts.join(" ") : null, tone: "done", commit: progress.commit };
  }
  const { repo } = progress;
  const status = progress.status.trim().toLowerCase();
  const line = (label: string, detail: string, tone: RowTone): RowStatus => ({ label, detail, tone, commit: null });
  if (status === "declined") return line("Not a fit", `You said it's not a fit for ${repo}`, "muted");
  if (status === "done") return line("Done", `Already done in ${repo}`, "done");
  if (status === "dead") return line("Not offered", `Turned down twice in ${repo}`, "muted");
  if (status === "expired") return line("No answer", `Offered 3 times in ${repo}`, "waiting");
  if (status.startsWith("snoozed:")) {
    const until = shortDate(status.slice("snoozed:".length));
    return line("Snoozed", `You said later. Asked again${until ? ` after ${until}` : ""} in ${repo}`, "waiting");
  }
  const where = hasFit(progress.fit) ? `${progress.fit.trim()} in ${repo}` : `In ${repo}`;
  return line("Handed off", `${where}, waiting for your next coding session`, "waiting");
}
