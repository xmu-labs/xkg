import { describe, it, expect } from "vitest";
import { captureProgress, progressByCapture } from "@/lib/capture-progress";
import type { CaptureRow } from "@/lib/captures";
import type { HandoffRow } from "@/lib/handoffs";

/**
 * How far each capture got, for one status line per row on the captures list:
 * applied (with the commit when APPLIED.md has one), a handoff's state, or nothing.
 */

const row = (filename: string, status: CaptureRow["status"] = "inbox"): CaptureRow => ({
  date: filename.slice(0, 10), slug: filename.slice(11, -3), filename, status, summary: "", tags: [], type: null,
});
const handoff = (capture: string, over: Partial<HandoffRow> = {}): HandoffRow => ({
  capture, repo: "o/app", kind: "code", files: ["src/a.ts"], fit: "Strong fit", status: "pending", since: "2026-11-28", source: "auto", ...over,
});
const LEDGER = `| Date | Capture | Commit | Target |
| --- | --- | --- | --- |
| 2026-11-20 | 2026-11-01-route.md | 3f9a2c1d00aa | src/router.ts |
| 2026-11-25 | 2026-11-01-route.md | 9b8c7d6e5f44 | src/router.ts |
| 2026-11-22 | 2026-11-02-nocommit.md | — | — |
`;

describe("captureProgress", () => {
  // protects: an applied capture shows its latest commit, short; fails_when: the first or full sha shows; no_claim: ledger writing (ledger tests)
  it("says applied with the newest ledger commit, shortened", () => {
    expect(captureProgress(row("2026-11-01-route.md"), [], LEDGER)).toEqual({ step: "applied", commit: "9b8c7d6", repo: null });
  });

  // Regression: Codex review on PR #218 — two applies on the same day showed the older commit
  // protects: on a date tie the later ledger row (appended last) wins; fails_when: the first row of the day shows; no_claim: time of day
  it("takes the later row when two applies share a date", () => {
    const sameDay = LEDGER + "| 2026-11-25 | 2026-11-01-route.md | aaaa111bbbb | src/router.ts |\n";
    expect(captureProgress(row("2026-11-01-route.md"), [], sameDay)).toMatchObject({ commit: "aaaa111" });
  });

  // protects: a ledger row without a commit still reads as applied; fails_when: a dash shows as a commit; no_claim: apply_capture
  it("says applied with no commit when the ledger has none", () => {
    expect(captureProgress(row("2026-11-02-nocommit.md"), [], LEDGER)).toEqual({ step: "applied", commit: null, repo: null });
  });

  // protects: the repo comes from the applied handoff row when there is one; fails_when: the repo is dropped; no_claim: handoff writing
  it("names the repo from an applied handoff", () => {
    const rows = [handoff("inbox/2026-11-01-route.md", { status: "applied" })];
    expect(captureProgress(row("2026-11-01-route.md"), rows, LEDGER)).toEqual({ step: "applied", commit: "9b8c7d6", repo: "o/app" });
  });

  // protects: a capture in applied/ with no ledger row still reads as applied; fails_when: it shows no status; no_claim: INDEX parsing
  it("says applied for a capture filed under applied/", () => {
    expect(captureProgress(row("2026-11-03-x.md", "applied"), [], null)).toEqual({ step: "applied", commit: null, repo: null });
  });

  // protects: a handoff shows its state and fit; fails_when: the folder prefix in HANDOFFS.md stops the match; no_claim: wording (handoff-status tests)
  it("gives the handoff state when it isn't applied", () => {
    const rows = [handoff("inbox/2026-11-04-rag.md")];
    expect(captureProgress(row("2026-11-04-rag.md"), rows, LEDGER)).toEqual({
      step: "handoff", repo: "o/app", status: "pending", since: "2026-11-28", fit: "Strong fit",
    });
  });

  // protects: with several repos, a waiting handoff wins over a finished one; fails_when: a declined row hides a pending one; no_claim: which repo is best (handoff scope)
  it("prefers a waiting handoff over a finished one", () => {
    const rows = [
      handoff("2026-11-04-rag.md", { repo: "o/old", status: "declined", since: "2026-11-29" }),
      handoff("2026-11-04-rag.md", { repo: "o/app", status: "snoozed:2026-12-05", since: "2026-11-20" }),
    ];
    expect(captureProgress(row("2026-11-04-rag.md"), rows, null)).toMatchObject({ step: "handoff", repo: "o/app" });
  });

  // protects: among rows of the same kind the newest wins; fails_when: an older row shows; no_claim: pruning
  it("takes the newest handoff of the same kind", () => {
    const rows = [
      handoff("2026-11-04-rag.md", { repo: "o/a", since: "2026-11-10" }),
      handoff("2026-11-04-rag.md", { repo: "o/b", since: "2026-11-27" }),
    ];
    expect(captureProgress(row("2026-11-04-rag.md"), rows, null)).toMatchObject({ repo: "o/b" });
  });

  // protects: a capture nobody acted on has no status; fails_when: another capture's row leaks in; no_claim: none
  it("is null when nothing happened yet", () => {
    expect(captureProgress(row("2026-11-05-new.md"), [handoff("2026-11-04-rag.md")], LEDGER)).toBeNull();
  });
});

describe("progressByCapture", () => {
  // protects: the list gets one entry per row in order; fails_when: rows are reordered or dropped; no_claim: the route
  it("maps every row", () => {
    const rows = [row("2026-11-05-new.md"), row("2026-11-01-route.md")];
    expect(progressByCapture(rows, [], LEDGER).map((r) => r.progress?.step ?? null)).toEqual([null, "applied"]);
  });
});
