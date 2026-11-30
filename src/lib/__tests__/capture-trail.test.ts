import { describe, it, expect } from "vitest";
import { captureTrail, type TrailStep } from "@/lib/capture-trail";
import type { CaptureDetail } from "@/lib/capture-detail";

/** The four steps a capture page shows in the new layout: Captured, Matched, Handed off, Applied. */

const base: CaptureDetail = {
  title: "Why RAG fails", date: "2026-11-30", type: "blog", tags: [], url: null, lowConfidence: false, useItWhen: null,
  coreIdea: "Retrieval, not generation.", takeaways: [], quotes: [], advice: null, where: null, evidence: [],
  applications: [], links: [], filename: "2026-11-30-rag.md", status: "inbox", fileUrl: "https://github.com/o/k/blob/main/inbox/x.md",
};
const where = { fit: "Strong fit", repo: "o/app", files: [{ path: "src/search.ts", why: "builds the query", impact: "recall is checked first" }], also: [{ repo: "o/web", fit: "Possible fit" }], note: "" };

describe("captureTrail", () => {
  // protects: a fresh capture with no code repos has one done step and three to come; fails_when: empty steps read as done; no_claim: wording elsewhere
  it("starts with Captured done and the rest to come", () => {
    const t = captureTrail(base);
    expect(t.map((s) => [s.key, s.state])).toEqual([["captured", "done"], ["matched", "todo"], ["handed", "todo"], ["applied", "todo"]]);
    expect(t[0]).toMatchObject({ title: "Captured", date: "2026-11-30", text: "Retrieval, not generation." });
    expect(t[3]!.text).toBe("Shows the commit once your coding agent uses it.");
  });

  // protects: a match names fit, repo and files with why and impact; fails_when: the repo or a file is lost; no_claim: where matching
  it("shows the match with its files", () => {
    const m = captureTrail({ ...base, where })[1]!;
    expect(m).toMatchObject({ state: "done", title: "Matched", fit: "Strong fit", repo: "o/app", files: where.files, also: ["o/web"] });
  });

  // protects: a checked capture with no fit says so instead of looking unchecked; fails_when: No clear fit reads as todo; no_claim: none
  it("says when nothing fits", () => {
    const m = captureTrail({ ...base, where: { ...where, fit: "No clear fit", repo: null, files: [], also: [] } })[1]!;
    expect(m).toMatchObject({ state: "done", fit: "No clear fit", repo: null, text: "Nothing in your code repos fits it yet." });
  });

  // protects: a waiting handoff is the current step with the card's wording; fails_when: a pending handoff reads as finished; no_claim: handoff-status wording
  it("puts a waiting handoff as the current step", () => {
    const h = captureTrail({ ...base, where, handoffs: [{ repo: "o/app", status: "pending", since: "2026-11-30" }] })[2]!;
    expect(h).toMatchObject({ state: "current", date: "2026-11-30", text: "Sent to your coding agent on Nov 30. It asks you at your next session in o/app." });
  });

  // protects: the best repo's handoff shows first; fails_when: an "also fits" repo's row hides the main one; no_claim: repo scope
  it("prefers the matched repo's handoff", () => {
    const rows = [{ repo: "o/web", status: "declined", since: "2026-11-29" }, { repo: "o/app", status: "snoozed:2026-12-05", since: "2026-11-30" }];
    expect(captureTrail({ ...base, where, handoffs: rows })[2]!.text).toMatch(/^You said later/);
  });

  // protects: a declined handoff is finished, not current; fails_when: it waits forever; no_claim: none
  it("marks a declined handoff done", () => {
    expect(captureTrail({ ...base, where, handoffs: [{ repo: "o/app", status: "declined", since: "2026-11-29" }] })[2]!.state).toBe("done");
  });

  // protects: applied lists every application, newest first, with short commits; fails_when: the full sha or the order is wrong; no_claim: ledger
  it("lists the applications", () => {
    const applications = [
      { date: "2026-11-20", commit: "3f9a2c1d00", target: "src/search.ts", note: null, outcome: null },
      { date: "2026-11-25", commit: null, target: null, note: "by hand", outcome: "worked" },
    ];
    const a = captureTrail({ ...base, where, applications })[3] as Extract<TrailStep, { key: "applied" }>;
    expect(a.state).toBe("done");
    expect(a.date).toBe("2026-11-25");
    expect(a.applications).toEqual([
      { date: "2026-11-25", commit: null, target: null, note: "by hand", outcome: "worked" },
      { date: "2026-11-20", commit: "3f9a2c1", target: "src/search.ts", note: null, outcome: null },
    ]);
  });

  // protects: applied with no handoff still closes the handoff step; fails_when: an applied capture says "not handed off"; no_claim: none
  it("skips past the handoff when it was applied without one", () => {
    const t = captureTrail({ ...base, applications: [{ date: "2026-11-25", commit: "abc1234", target: null, note: null, outcome: null }] });
    expect(t[2]).toMatchObject({ state: "skipped", text: "Applied without a handoff." });
  });
});
