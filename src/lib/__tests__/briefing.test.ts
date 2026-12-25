import { describe, it, expect } from "vitest";
import { briefingCandidate, formatBriefing, listsCaptures, lostNote, selectRanked } from "../briefing";

/**
 * The briefing hands the agent captures that may fit the current work. xkg
 * never sees the user's code, so the text must not name code files: only the
 * agent, which can open them, decides where a capture applies.
 *
 * Not covered: whether the ranker picks good candidates, or whether a given
 * agent follows the task. Those need a real session.
 */

const INDEX = [
  "| 2026-10-20 | Server instructions | inbox/2026-10-20-server-instructions.md | Send setup on connect | mcp |",
  "| 2026-10-21 | Fewer tools | inbox/2026-10-21-fewer-tools.md | Agents pick better from 5 tools than 17 | mcp |",
  "| 2026-10-22 | Dedup | applied/2026-10-22-dedup.md | Hash content before saving | data |",
].join("\n");

function capture(title: string, core: string, takeaways: string[], appliedTo = "Use it in src/lib/foo.ts") {
  return `---
date: 2026-10-20
status: inbox
---

# ${title}

## Core idea
${core}

## Key takeaways
${takeaways.map((t) => `- ${t}`).join("\n")}

## Quotes
> quote

## Applied to
${appliedTo}

## Links to memory
_none yet_
`;
}

const FEWER = briefingCandidate(
  "inbox/2026-10-21-fewer-tools.md",
  0.82,
  "The repo is an MCP server with many tools",
  capture("Fewer tools", "Agents choose better from a short tool list.", ["Merge read tools", "Keep names verbs", "Drop rare tools", "A fourth point"]),
);
const INSTR = briefingCandidate(
  "inbox/2026-10-20-server-instructions.md",
  0.64,
  "Recent commits touch MCP setup",
  capture("Server instructions", "Tell the agent how to set up on connect.", ["Keep it short"]),
);

describe("briefingCandidate", () => {
  it("reads the title, main idea and the first 3 key points", () => {
    expect(FEWER).toEqual({
      filename: "inbox/2026-10-21-fewer-tools.md",
      score: 0.82,
      reason: "The repo is an MCP server with many tools",
      title: "Fewer tools",
      coreIdea: "Agents choose better from a short tool list.",
      keyPoints: ["Merge read tools", "Keep names verbs", "Drop rare tools"],
    });
  });

  it("falls back to the filename when a capture has none of the usual sections", () => {
    const c = briefingCandidate("inbox/2026-01-01-hand-note.md", 0.5, "why", "just a hand-written note");
    expect(c.title).toBe("2026-01-01-hand-note");
    expect(c.coreIdea).toBe("");
    expect(c.keyPoints).toEqual([]);
  });

  // Regression: ISSUE-001 — a capture saved with Windows line endings lost its main idea and key points
  // Found by /qa on 2026-10-28
  it("reads a capture saved with Windows line endings", () => {
    const c = briefingCandidate("inbox/a.md", 0.5, "why", capture("T", "Core.", ["one", "two"]).replace(/\n/g, "\r\n"));
    expect(c.title).toBe("T");
    expect(c.coreIdea).toBe("Core.");
    expect(c.keyPoints).toEqual(["one", "two"]);
  });

  it("cuts long text so the briefing stays small in the agent's context", () => {
    const c = briefingCandidate("inbox/a.md", 0.5, "why", capture("T", "x".repeat(1000), ["y".repeat(500)]));
    expect(c.coreIdea.length).toBeLessThanOrEqual(400);
    expect(c.coreIdea.endsWith("…")).toBe(true);
    expect(c.keyPoints[0]!.length).toBeLessThanOrEqual(200);
  });
});

describe("selectRanked", () => {
  const FEWER_PATH = "inbox/2026-10-21-fewer-tools.md";
  const five = { limit: 5 };

  it("keeps captures scored 0.3 or more, best first, at most the limit", () => {
    const ranked = [0.9, 0.2, 0.8, 0.7, 0.6, 0.5, 0.4].map((score, i) => ({
      filename: `inbox/2026-10-0${i}-c.md`,
      score,
      reason: `r${i}`,
    }));
    const index = ranked.map((r) => `| 2026-10-01 | C | ${r.filename} | s | t |`).join("\n");
    const { picks, lost } = selectRanked(ranked, index, five);
    expect(picks.map((r) => r.score)).toEqual([0.9, 0.8, 0.7, 0.6, 0.5]);
    expect(lost).toBe(0);
  });

  it.each([
    ["an invented file", { filename: "inbox/nope.md", score: 0.9 }],
    ["a bare folder", { filename: "inbox/", score: 0.9 }],
    ["a file outside the captures", { filename: "RULES.md", score: 0.9 }],
    ["a code file", { filename: "src/lib/llm.ts", score: 0.9 }],
    ["a path that climbs out", { filename: "inbox/../RULES.md", score: 0.9 }],
    ["a score in text", { filename: FEWER_PATH, score: "high" }],
    ["a score over 1", { filename: FEWER_PATH, score: 90 }],
    ["a negative score", { filename: FEWER_PATH, score: -0.5 }],
    ["no score", { filename: FEWER_PATH }],
    ["no filename", { score: 0.9 }],
    ["null", null],
    ["a number", 3],
  ])("counts a pick it can't use as lost: %s", (_label, pick) => {
    expect(selectRanked([pick], INDEX, five)).toEqual({ picks: [], lost: 1 });
  });

  it("doesn't count a low score as lost, even for an invented file", () => {
    const ranked = [{ filename: FEWER_PATH, score: 0.1 }, { filename: "inbox/nope.md", score: 0.29 }];
    expect(selectRanked(ranked, INDEX, five)).toEqual({ picks: [], lost: 0 });
  });

  it("uses the caller's cutoff only when it is higher than 0.3", () => {
    const ranked = [{ filename: FEWER_PATH, score: 0.6 }];
    expect(selectRanked(ranked, INDEX, { limit: 5, minScore: 0.7 }).picks).toEqual([]);
    expect(selectRanked([{ filename: FEWER_PATH, score: 0.2 }], INDEX, { limit: 5, minScore: 0 }).picks).toEqual([]);
  });

  it("lists a capture once when the ranker repeats it, with its best score", () => {
    const ranked = [{ filename: FEWER_PATH, score: 0.5, reason: "a" }, { filename: FEWER_PATH, score: 0.7, reason: "b" }];
    expect(selectRanked(ranked, INDEX, five)).toEqual({ picks: [{ filename: FEWER_PATH, score: 0.7, reason: "b" }], lost: 0 });
  });

  it("counts each lost capture once, and none that is also shown", () => {
    const ranked = [
      { filename: "inbox/nope.md", score: 0.9 },
      { filename: "inbox/nope.md", score: 0.8 },
      { filename: FEWER_PATH, score: 0.7 },
      { filename: FEWER_PATH, score: "?" },
    ];
    expect(selectRanked(ranked, INDEX, five).lost).toBe(1);
  });

  it("gives a missing reason as an empty one", () => {
    expect(selectRanked([{ filename: FEWER_PATH, score: 0.5 }], INDEX, five).picks[0]!.reason).toBe("");
  });
});

describe("listsCaptures", () => {
  it("is true for an index with a capture and false for one with only its header", () => {
    expect(listsCaptures(INDEX)).toBe(true);
    expect(listsCaptures("| Date | Capture | Summary |\n|---|---|---|\n")).toBe(false);
    expect(listsCaptures("")).toBe(false);
  });
});

describe("lostNote", () => {
  it("says how many matches are missing", () => {
    expect(lostNote(0)).toBe("");
    expect(lostNote(1)).toBe("\n\nNote: 1 more match couldn't be opened, so this list is incomplete.");
    expect(lostNote(2)).toBe("\n\nNote: 2 more matches couldn't be opened, so this list is incomplete.");
  });
});

describe("formatBriefing", () => {
  const text = formatBriefing([FEWER, INSTR], "");

  it("tells the agent to check each candidate against the code before suggesting it", () => {
    expect(text).toMatch(/^xkg briefing: 2 captures may fit this work\. xkg has not seen your code/);
    expect(text).toMatch(/read the code/i);
    expect(text).toMatch(/name a file you opened/i);
    expect(text).toMatch(/at most 3/);
    expect(text).toMatch(/ask before changing anything/i);
    expect(text).toContain("xkg-capture: <filename>");
    expect(text).toContain("`apply_capture`");
    expect(text).toContain("call `search` with no query");
  });

  it("lists candidates in rank order with filename, fit, reason, main idea and key points", () => {
    expect(text.indexOf("Fewer tools")).toBeLessThan(text.indexOf("Server instructions"));
    expect(text).toContain("### 1. Fewer tools (inbox/2026-10-21-fewer-tools.md, fit 82%)");
    expect(text).toContain("Why it may fit: The repo is an MCP server with many tools");
    expect(text).toContain("Main idea: Agents choose better from a short tool list.");
    expect(text).toContain("- Drop rare tools");
    expect(text).not.toContain("A fourth point");
  });

  it("names no file except the candidates, not even the capture's own guess", () => {
    const paths = text.match(/[\w./-]+\.[a-z]{2,4}\b/g) ?? [];
    expect(paths.filter((p) => !/^(inbox|applied|archived)\/[\w.-]+\.md$/.test(p))).toEqual([]);
    expect(text).not.toContain("Applied to");
  });

  it("points to the full capture list when nothing fits", () => {
    // search lists inbox, applied and archived captures
    expect(formatBriefing([], "")).toBe(
      "xkg briefing: no capture looks related to this repo's recent work. To check every capture, call `search` with no query and page through the results.",
    );
  });

  it("adds the rules, cut to 1,500 characters with a pointer to the rest", () => {
    expect(formatBriefing([FEWER], "Short rules")).toMatch(/## Rules\nShort rules$/);
    const long = formatBriefing([FEWER], "r".repeat(3000));
    const rules = long.slice(long.indexOf("## Rules\n") + "## Rules\n".length);
    expect(rules.length).toBeLessThan(1600);
    expect(rules).toContain("call `read_capture` with RULES.md for the rest");
  });

  it("says after the candidates that the list is incomplete", () => {
    const partial = formatBriefing([FEWER], "Short rules", 1);
    expect(partial.indexOf("1 more match couldn't be opened")).toBeGreaterThan(partial.indexOf("### 1. Fewer tools"));
    expect(partial.indexOf("1 more match couldn't be opened")).toBeLessThan(partial.indexOf("## Rules"));
  });

  it("leaves the rules out when there are none", () => {
    expect(text).not.toContain("## Rules");
  });
});
