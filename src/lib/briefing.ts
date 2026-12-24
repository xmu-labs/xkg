/**
 * Session-start briefing text. xkg ranks captures against the repo's recent
 * work, but it never sees the user's code, so it only hands the agent
 * candidates: the agent, which can open the files, decides where (and whether)
 * each one applies. Nothing here may name a code file.
 */

import type { RelevanceResult } from "./types";

export interface BriefingCandidate {
  filename: string;
  score: number;
  reason: string;
  title: string;
  coreIdea: string;
  keyPoints: string[];
}

const MIN_SCORE = 0.3;
const MAX_KEY_POINTS = 3;
const CORE_IDEA_CHARS = 400;
const KEY_POINT_CHARS = 200;
const RULES_CHARS = 1500;

function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

function section(content: string, heading: string): string {
  const match = content.match(new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=\\n## |$(?![\\s\\S]))`, "m"));
  return match?.[1]?.trim() ?? "";
}

const CAPTURE_PATH = /^(inbox|applied|archived)\/[^/]+\.md$/;

/** Whether INDEX.md names any capture. A header with no rows is an empty library. */
export function listsCaptures(indexContent: string): boolean {
  return /(inbox|applied|archived)\/[^/\n|]+\.md/.test(indexContent);
}

/**
 * The ranker's picks that can be shown: a capture listed in the index, scored
 * from 0.3 (or `minScore`, if higher) to 1, best first, each once. `lost`
 * counts picks that can't be used (an unknown file, or a score that isn't a
 * number from 0 to 1), so the caller can say the list is incomplete. A pick
 * that only scored too low is not lost.
 */
export function selectRanked(
  ranked: unknown[],
  indexContent: string,
  opts: { limit: number; minScore?: number },
): { picks: RelevanceResult[]; lost: number } {
  const cutoff = Math.max(MIN_SCORE, opts.minScore ?? 0);
  const usable: RelevanceResult[] = [];
  const unusable: unknown[] = [];
  for (const entry of ranked) {
    const { filename, score, reason } = (entry ?? {}) as Partial<Record<keyof RelevanceResult, unknown>>;
    const scored = typeof score === "number" && score >= 0 && score <= 1;
    if (scored && score < cutoff) continue;
    if (scored && typeof filename === "string" && CAPTURE_PATH.test(filename) && indexContent.includes(filename)) {
      usable.push({ filename, score, reason: typeof reason === "string" ? reason : "" });
    } else {
      unusable.push(typeof filename === "string" ? filename : entry);
    }
  }
  const picks = usable
    .sort((a, b) => b.score - a.score)
    .filter((r, i, all) => all.findIndex((o) => o.filename === r.filename) === i);
  const lost = new Set(unusable.filter((u) => !picks.some((p) => p.filename === u)));
  return { picks: picks.slice(0, opts.limit), lost: lost.size };
}

/** Says a result is partial; empty when nothing was lost. */
export function lostNote(lost: number): string {
  if (!lost) return "";
  return `\n\nNote: ${lost} more ${lost === 1 ? "match" : "matches"} couldn't be opened, so this list is incomplete.`;
}

/** Reads the parts of a capture the agent needs to judge it. The capture's own "Applied to" guess is left out. */
export function briefingCandidate(filename: string, score: number, reason: string, raw: string): BriefingCandidate {
  // Captures edited on Windows can come back with CRLF line endings
  const content = raw.replace(/\r\n/g, "\n");
  const title = content.match(/^# (.+)$/m)?.[1]?.trim() || (filename.split("/").pop() ?? filename).replace(/\.md$/, "");
  const keyPoints = section(content, "Key takeaways")
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .slice(0, MAX_KEY_POINTS)
    .map((l) => cut(l.slice(2).trim(), KEY_POINT_CHARS));
  return { filename, score, reason, title, coreIdea: cut(section(content, "Core idea"), CORE_IDEA_CHARS), keyPoints };
}

function rulesSection(rules: string): string {
  const body = rules.trim();
  if (!body) return "";
  const text = body.length <= RULES_CHARS ? body : `${body.slice(0, RULES_CHARS).trimEnd()}\n… (call \`read_capture\` with RULES.md for the rest)`;
  return `\n\n## Rules\n${text}`;
}

export function formatBriefing(candidates: BriefingCandidate[], rules: string, lost = 0): string {
  if (candidates.length === 0) {
    return `xkg briefing: no capture looks related to this repo's recent work. To check every capture, call \`search\` with no query and page through the results.${lostNote(lost)}${rulesSection(rules)}`;
  }

  const n = candidates.length;
  const header = `xkg briefing: ${n} ${n === 1 ? "capture may" : "captures may"} fit this work. xkg has not seen your code, so check each one against the codebase before you suggest it.

What to do:
1. For each candidate, read the code it could touch and decide whether it applies here.
2. Keep only real matches. For each, name a file you opened and the change.
3. Show the user at most 3, best first, and ask before changing anything.
4. When you commit a change that used one, include \`xkg-capture: <filename>\` in the commit message, then call \`apply_capture\` with the filename and the commit sha.
To check every capture instead of these candidates, call \`search\` with no query and page through the results.`;

  const items = candidates.map((c, i) => {
    const lines = [
      `### ${i + 1}. ${c.title} (${c.filename}, fit ${Math.round(c.score * 100)}%)`,
      `Why it may fit: ${c.reason}`,
    ];
    if (c.coreIdea) lines.push(`Main idea: ${c.coreIdea}`);
    if (c.keyPoints.length) lines.push("Key points:", ...c.keyPoints.map((p) => `- ${p}`));
    return lines.join("\n");
  });

  return `${header}\n\n## Candidates\n\n${items.join("\n\n")}${lostNote(lost)}${rulesSection(rules)}`;
}

const INBOX_SHOWN = 5;
/** Known repos named in the chat briefing's "which repo?" line. */
const REPOS_SHOWN = 5;

/**
 * The briefing for a chat app, where there is no repo, task or project to rank
 * against: how many captures wait in the inbox and the newest few, from the
 * INDEX rows (newest first). No LLM call. `rows` is null when there's no INDEX.
 * `shown` names the listed captures, for the surface events.
 */
export function inboxBriefing(
  rows: Array<{ filename: string; status: string; summary: string }> | null,
  extra: { notes?: (filename: string) => string | null; repos?: string[] } = {},
): { text: string; shown: string[] } {
  const inbox = (rows ?? []).filter((r) => r.status === "inbox");
  if (inbox.length === 0) return { text: "xkg inbox: empty. When the user shares something worth keeping, call capture.", shown: [] };
  const listed = inbox.slice(0, INBOX_SHOWN);
  const noun = inbox.length === 1 ? "capture" : "captures";
  const line = (r: { filename: string; summary: string }) => {
    const note = extra.notes?.(r.filename);
    return `- ${r.filename}: ${r.summary}${note ? ` (${note})` : ""}`;
  };
  // A chat app has no repo: ask once instead of guessing (XKG-189).
  const known = extra.repos ?? [];
  const more = known.length > REPOS_SHOWN ? `, and ${known.length - REPOS_SHOWN} more` : "";
  const repos = known.length ? ` (${known.slice(0, REPOS_SHOWN).join(", ")}${more})` : "";
  const text = [
    `xkg inbox: ${inbox.length} ${noun} waiting. Newest first:`,
    // The filename, not the INDEX slug: it is what read_capture opens.
    ...listed.map(line),
    "",
    "Tell the user how many captures are waiting. To open one, call read_capture with its name. To find the captures that fit what the user asks about, call briefing with task set to it.",
    `Before checking where a capture applies in code, ask the user once which repo they're working in${repos}, then call briefing with repo set to it and task set to what the user wants to apply or check. If a capture is marked handed off, say it was handed off instead of checking its fit again.`,
  ].join("\n");
  return { text, shown: listed.map((r) => r.filename) };
}
