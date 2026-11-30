import { describe, it, expect } from "vitest";
import { rowStatus } from "@/lib/row-status";

/** The one status line each capture row shows in the new layout. */
describe("rowStatus", () => {
  // protects: nothing happened yet means no line; fails_when: an empty status shows; no_claim: progress rules
  it("is null with no progress", () => {
    expect(rowStatus(null)).toBeNull();
  });

  // protects: applied names the commit and repo when known; fails_when: a missing commit prints "null"; no_claim: ledger parsing
  it.each([
    [{ step: "applied", commit: "3f9a2c1", repo: "o/app" }, "commit 3f9a2c1 in o/app"],
    [{ step: "applied", commit: "3f9a2c1", repo: null }, "commit 3f9a2c1"],
    [{ step: "applied", commit: null, repo: "o/app" }, "in o/app"],
    [{ step: "applied", commit: null, repo: null }, null],
  ] as const)("applied: %j", (progress, detail) => {
    expect(rowStatus(progress)).toEqual({ label: "Applied", detail, tone: "done", commit: progress.commit });
  });

  const handoff = (status: string, fit = "Strong fit") => ({ step: "handoff" as const, repo: "o/app", status, since: "2026-11-28", fit });

  // protects: each handoff state reads in plain words with its tone; fails_when: a state falls through to the wrong label; no_claim: the capture page's wording (handoff-status tests)
  it.each([
    ["pending", "Handed off", "Strong fit in o/app, waiting for your next coding session", "waiting"],
    ["snoozed:2026-12-05", "Snoozed", "You said later. Asked again after Dec 5 in o/app", "waiting"],
    ["expired", "No answer", "Offered 3 times in o/app", "waiting"],
    ["declined", "Not a fit", "You said it's not a fit for o/app", "muted"],
    ["done", "Done", "Already done in o/app", "done"],
    ["dead", "Not offered", "Turned down twice in o/app", "muted"],
  ])("%s", (status, label, detail, tone) => {
    expect(rowStatus(handoff(status))).toEqual({ label, detail, tone, commit: null });
  });

  // protects: a handoff without a fit still reads; fails_when: the line starts with " in"; no_claim: none
  it("drops the fit when there is none", () => {
    expect(rowStatus(handoff("pending", "—"))?.detail).toBe("In o/app, waiting for your next coding session");
  });
});
