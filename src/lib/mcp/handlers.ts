/**
 * MCP tool handlers.
 *
 * Every handler has the same shape — `(user, args) => Promise<string>` — and
 * is deliberately free of HTTP concerns: no NextRequest/NextResponse, no
 * status codes, no transport helpers. That keeps them importable from tests,
 * which is why they live here rather than inside the route. Before this split
 * they were module-private in `app/api/mcp/route.ts`, so the only way to
 * assert anything about them was to read the route as text and grep it.
 *
 * Dispatch goes through the HANDLERS registry at the bottom rather than a
 * switch, so adding a tool means one schema entry in ./tools and one registry
 * entry here, and the `Record<ToolName, ...>` type makes a mismatch between
 * the two a compile error instead of a runtime "Unknown tool".
 */

import { after } from "next/server";
import type { User } from "@/lib/db";
import { env } from "@/lib/env";
import { githubGet, githubPut, githubDelete, readFile, readFileStrict, updateIndexEntry, appendToIndex, repoStatus } from "@/lib/github";
import { recordApplyEvent } from "@/lib/apply-events";
import { recordSurfaceEvents, recordWhereEvent } from "@/lib/surface-events";
import { consumeQuota, refundQuota } from "@/lib/rate-limit";
import { renderEvidenceSection, renderSourceSection, sourceFrontmatter } from "@/lib/evidence";
import { extractCapture, formatDate, buildIndexRow, rankByRelevance, generateApplicationSuggestions, generatePlan, detectSourceType, filterByDateRange, paginate, pageFooter, matchIndexRows, llmSettings, frontmatterUseItWhen, type LlmUsage } from "@/lib/llm";
import { failureLine, stepTimer, timingLine } from "@/lib/capture-timing";
import { llmErrorLink, llmErrorMessage, CheckFailedError, checkFailedMessage, githubReadMessage, noneOpenedMessage } from "@/lib/friendly-error";
import { linkCapture } from "@/lib/linking";
import { matchCapture, whereLine, writeWhereSection } from "@/lib/where";
import { appendHandoffLog, queueStrongFit } from "@/lib/handoffs";
import { appliedHandoff, closeHandoff, closedNote, fillApply, outcomeOf, recordAnswer, revertedOn, unknownOutcome, unknownOutcomeReply, type Closed } from "@/lib/handoff-outcomes";
import { HANDOFFS_UNCHECKED, handoffMention, handoffNote, handoffOffer, handoffRows, knownRepos } from "@/lib/handoff-offer";
import { repoName } from "@/lib/code-repos";
import { applyStats, archiveCapture, checkCapture, clampWeeks, deleteCapture, inboxPage, parseIndexRows, type LinkCheck } from "@/lib/captures";
import { briefingCandidate, formatBriefing, inboxBriefing, listsCaptures, lostNote, selectRanked } from "@/lib/briefing";
import { LEDGER_PATH, appendLedgerRow, ledgerHasCommit, markReverted } from "@/lib/ledger";
import { synthesizeTopic } from "@/lib/synthesis";
import { saveNewCapture } from "@/lib/capture-file";
import { recordSetupStep } from "@/lib/setup-steps";
import type { ExtractedCapture, RelevanceResult } from "@/lib/types";
import { NoCoreIdeaError, noCoreIdeaAgentMessage } from "@/lib/empty-capture";
import type { ToolName } from "./tools";

export async function handleCapture(user: User, args: { content: string; title?: string }): Promise<string> {
  if (!user.llm_api_key) throw new Error(`API key not configured. Complete onboarding at ${env.appUrl}/onboard`);
  if (!user.github_repo) throw new Error("Knowledge repo not configured");

  // Same ceiling as the web route, and the same identifier, so the two paths
  // share one budget. This is the likelier abuse path: a stolen MCP key reaches
  // capture directly, and every call spends the owner's LLM credits.
  const quota = await consumeQuota(`capture:user:${user.id}`);
  if (!quota.allowed) {
    throw new Error(
      `Rate limit reached (${quota.limit} captures/hour). Try again in ${Math.ceil(quota.resetIn / 60)} minute(s).`,
    );
  }

  const timer = stepTimer();
  const llm = llmSettings(user);
  let usage: LlmUsage | null = null;
  const sourceType = detectSourceType(args.content);
  let capture: ExtractedCapture;
  try {
    capture = await extractCapture(user.llm_api_key, args.content, args.title, llm, { onUsage: (u) => { usage = u; } });
  } catch (err) {
    timer.mark("extract");
    // Nothing was extracted or saved, so the try doesn't count against the hour.
    try {
      await refundQuota(`capture:user:${user.id}`, quota.windowKey);
    } catch {
      // The refund is a courtesy; the error is what the agent needs.
    }
    console.info(JSON.stringify(failureLine("mcp", timer, llm, usage, false, err)));
    // The model found nothing to save: tell the agent what to send instead (XKG-116).
    if (err instanceof NoCoreIdeaError) throw new Error(noCoreIdeaAgentMessage(sourceType === "url"));
    // An agent can't show a link, so a key with no credits gets the billing URL in the sentence.
    const link = llmErrorLink(err, llm.provider);
    if (link) throw new Error(`${llmErrorMessage(err, llm.provider)} Billing page: ${link.url}`);
    throw err;
  }
  timer.mark("extract");
  // Runs alongside writing the file; never throws.
  const matching = matchCapture(user, capture);

  const date = formatDate();
  const stem = `${date}-${capture.slug}`;

  // Compact Markdown for MCP: no raw capture section, but the checked source
  // text is kept so the evidence quotes can be re-checked later.
  const evidence = renderEvidenceSection(capture);
  const markdown = [
    `---`,
    `date: ${date}`,
    `source: ${capture.inferredTitle}`,
    `type: ${capture.inferredType}`,
    `source_type: ${sourceType}`,
    `tags: ${capture.tags.join(", ")}`,
    `status: inbox`,
    `lowConfidence: ${capture.lowConfidence}`,
    ...frontmatterUseItWhen(capture),
    ...sourceFrontmatter(capture),
    `---`,
    ``,
    `# ${capture.inferredTitle}`,
    ``,
    `## Core idea`,
    capture.coreIdea,
    ``,
    `## Key takeaways`,
    ...capture.takeaways.map((t) => `- ${t}`),
    ``,
    `## Quotes`,
    capture.quotes.length > 0
      ? capture.quotes.map((q) => `> "${q}"`).join("\n\n")
      : "_none_",
    ``,
    `## Applied to`,
    capture.appliedTo ?? "_not immediately obvious_",
    ``,
    ...(evidence ? [evidence] : []),
    // Before the source text, so auto-linking edits this section and never a
    // heading that happens to appear inside the stored source.
    `## Links to memory`,
    `_none yet_`,
    ``,
    renderSourceSection(capture),
  ].join("\n");

  // A taken name (same source twice in a day, or a shared short name) gets -2, -3, ….
  const filename = await saveNewCapture(user.github_token, user.github_repo, stem, markdown);
  await recordSetupStep(user.id, "capture");
  const path = `inbox/${filename}`;
  timer.mark("save");

  // Same as the web route: one retry from a fresh read, and never a second row.
  const row = buildIndexRow(date, capture, filename, sourceType);
  await appendToIndex(user.github_token, user.github_repo, row, `capture: update index for ${filename}`);
  timer.mark("index");

  const where = await matching;
  timer.mark("match");
  const line = where ? whereLine(where) : null;
  if (where) await recordWhereEvent(user.id, path, where, line !== null);
  // A Strong fit the agent was told about waits for the next coding session in that repo.
  const waitingIn = line && where ? await queueStrongFit(user, path, where, date) : null;
  timer.mark("queue");

  // Append inbox count as a nudge
  // The capture is saved by now, so a failed or slow count must not turn into an error.
  const inboxRes = await githubGet<Array<{ name: string }>>(user.github_token, user.github_repo, "inbox").catch(() => null);
  const inboxCount = inboxRes?.ok && inboxRes.data
    ? inboxRes.data.filter((f) => f.name.endsWith(".md")).length
    : 0;
  timer.mark("inbox");
  timer.answered();

  // The agent doesn't need links or the section to go on, so they're written
  // after the answer. Both edit the capture file, so one at a time: linking
  // first, then the section.
  const { github_token: token, github_repo: repo } = user;
  after(async () => {
    try {
      const indexFile = await readFile(token, repo, "INDEX.md");
      if (indexFile) await linkCapture(token, repo, capture, filename, "inbox", indexFile.content);
    } catch {
      // Linking is best-effort
    }
    timer.mark("link");
    if (where) await writeWhereSection(token, repo, path, where);
    timer.mark("where");
    console.info(JSON.stringify(timingLine("mcp", timer, llm, usage, false, capture)));
  });

  let result = `Captured: ${capture.inferredTitle}\nFile: ${path}\nTags: ${capture.tags.join(", ")}`;
  if (line) result += `\n${line}`;
  if (waitingIn) result += `\nQueued for your next coding session in ${waitingIn}.`;
  if (inboxCount > 0) {
    result += `\n\n---\n📬 You have ${inboxCount} item(s) in your inbox. Use search with status inbox to review them.`;
  }
  return result;
}

export async function handleListInbox(
  user: User,
  args: { since?: string; until?: string; offset?: number; limit?: number } = {},
): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  const res = await githubGet<Array<{ name: string }>>(user.github_token, user.github_repo, "inbox");
  if (!res.ok || !res.data) return "Inbox is empty.";
  // Sort by name (date-prefixed → chronological) for a stable paging order.
  const allMd = res.data.filter((f) => f.name.endsWith(".md")).sort((a, b) => a.name.localeCompare(b.name));
  if (allMd.length === 0) return "Inbox is empty.";

  const filtered = filterByDateRange(allMd, args.since, args.until);
  if (filtered.length === 0) {
    return `No captures in inbox match the given date range (${allMd.length} total in inbox).`;
  }

  // Page through filtered results; only the current page is read for summaries.
  const page = paginate(filtered, args.offset ?? 0, args.limit ?? 10);
  if (page.items.length) await recordSetupStep(user.id, "shown");
  const summaries = await Promise.all(
    page.items.map(async (f, i) => {
      const n = page.offset + i + 1;
      const file = await readFile(user.github_token, user.github_repo!, `inbox/${f.name}`);
      if (!file) return `${n}. ${f.name}\n   (could not read)`;

      const fmMatch = file.content.match(/^---\n([\s\S]*?)\n---/);
      const fm = fmMatch?.[1] ?? "";
      const source = fm.match(/^source:\s*(.+)$/m)?.[1] ?? "Unknown";
      const type = fm.match(/^type:\s*(.+)$/m)?.[1] ?? "unknown";
      const tags = fm.match(/^tags:\s*(.+)$/m)?.[1] ?? "";

      const coreMatch = file.content.match(/## Core idea\n([\s\S]*?)(?=\n##|$)/);
      const coreIdea = coreMatch?.[1]?.trim().slice(0, 120) ?? "";

      return `${n}. ${f.name}\n   Source: ${source}\n   Type: ${type} | Tags: ${tags}\n   Core idea: ${coreIdea}`;
    }),
  );

  return `${page.total} capture(s) in inbox:\n\n${summaries.join("\n\n")}${pageFooter(page, "list_inbox")}`;
}

export async function handleSearch(
  user: User,
  args: SearchArgs,
): Promise<string> {
  return searchIndex(user, args, "search");
}

type SearchArgs = { query?: string; tag?: string; status?: string; since?: string; until?: string; offset?: number; limit?: number };

/** `tool` is the name the paging footer tells the caller to call again. */
async function searchIndex(user: User, args: SearchArgs, tool: string): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  const existing = await readFile(user.github_token, user.github_repo, "INDEX.md");
  if (!existing) return "No captures yet.";

  const lines = existing.content
    .split("\n")
    .filter((l) => l.startsWith("|") && !l.startsWith("| Date") && !l.startsWith("|---"));

  // Hard filters first: tag membership, then the date window (the row's
  // leading date column drives filterByDateRange via a synthetic `name`).
  const tag = args.tag?.toLowerCase();
  const tagged = tag ? lines.filter((l) => l.toLowerCase().includes(tag)) : lines;
  // Each row links its capture by folder, so the folder is its status.
  const status = typeof args.status === "string" && STATUSES.has(args.status) ? args.status : null;
  const filed = status ? tagged.filter((l) => l.includes(`](${status}/`)) : tagged;
  const dated = filed.map((row) => ({ name: (row.match(/\|\s*(\d{4}-\d{2}-\d{2})/)?.[1] ?? "") + " " + row, row }));
  const inScope = filterByDateRange(dated, args.since, args.until).map((m) => m.row);

  // Then rank by query tokens (OR + relevance). An empty query lists all.
  const query = args.query ?? "";
  const matches = matchIndexRows(inScope, query);

  if (matches.length === 0) {
    const scope = args.since || args.until ? " in the given date range" : "";
    const what = query.trim() ? `matches for "${query.trim()}"` : "captures";
    return `No ${what}${scope}.`;
  }

  const page = paginate(matches, args.offset ?? 0, args.limit ?? 20);
  if (page.items.length) await recordSetupStep(user.id, "shown");
  const header = query.trim() ? `${page.total} match(es):` : `${page.total} capture(s):`;
  // A capture already handed off says so, so the AI doesn't check its fit again (XKG-189).
  const handoffs = await handoffRows(user);
  const today = formatDate();
  const items = page.items.map((row) => {
    const name = row.match(/\]\((?:inbox|applied|archived)\/([^)]+)\)/)?.[1];
    const note = name ? handoffNote(handoffs, name, today) : null;
    return note ? `${row}\n  ↳ ${note}` : row;
  });
  return `${header}\n${items.join("\n")}${pageFooter(page, tool)}`;
}

const STATUSES = new Set(["inbox", "applied", "archived"]);

/** A capture file, as opposed to RULES.md, a saved plan or another file in the knowledge repo. */
const CAPTURE_PATH = /^(inbox|applied|archived)\/[^/]+\.md$/;

export async function handleReadCapture(user: User, args: { filename: string }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  // RULES.md sits at the repo root; a bare capture name means the inbox.
  const path = args.filename.includes("/") || args.filename === "RULES.md" ? args.filename : `inbox/${args.filename}`;
  const file = await readFile(user.github_token, user.github_repo, path);
  if (!file) return `File not found: ${path}. Use search to find it.`;
  if (!CAPTURE_PATH.test(path)) return file.content;
  await recordSetupStep(user.id, "shown");
  const note = handoffNote(await handoffRows(user), path, formatDate());
  return note ? `${file.content.trimEnd()}\n\n---\nxkg: this capture was ${note}.` : file.content;
}

/** Appended wherever xkg suggests a capture, so the agent closes the loop after committing. */
export const APPLY_HINT =
  "When you commit a change that applies a capture, add the trailer `xkg-capture: <filename>` to the commit message, then call `apply_capture` with the filename and the commit sha (`git rev-parse HEAD`). xkg counts each capture and commit once.";

/** Longest reason kept from applied_note: one line, so it can't add sections to the capture. */
const NOTE_MAX = 200;

/**
 * Records that a capture was applied. The first time, it moves the capture from
 * inbox/ to applied/. Applying an already-applied capture adds another entry to
 * its application log, so each commit it drives is counted.
 */
export async function handleApplyCapture(
  user: User,
  args: {
    filename: string; applied_note?: string; target_file?: string; outcome?: string; plan_file?: string; commit_sha?: string;
    repo?: string; reason?: string; confidence?: string; files?: string[];
  },
  ctx: ToolContext = {},
): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (args.commit_sha !== undefined && !/^[0-9a-f]{7,40}$/i.test(args.commit_sha)) {
    return `commit_sha must be a git commit hash (7 to 40 hex characters), got: ${args.commit_sha}`;
  }
  // declined, done, later and reverted are answers to a handoff, never an apply
  const outcome = outcomeOf(args.outcome);
  if (outcome && outcome !== "applied") return recordAnswer(user, { ...args, outcome });
  // Free text is an older client describing an apply, which always came with a commit.
  // Without one it's a word xkg doesn't know yet: refuse it rather than count an apply.
  const unknown = unknownOutcome(args.outcome);
  if (unknown && !args.commit_sha) return unknownOutcomeReply(unknown);
  const filename = args.filename.replace(/^(?:inbox|applied)\//, "");
  const note = args.applied_note?.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) || undefined;
  const inboxPath = `inbox/${filename}`;
  const appliedPath = `applied/${filename}`;
  const inboxFile = await readFile(user.github_token, user.github_repo, inboxPath);
  const file = inboxFile ?? await readFile(user.github_token, user.github_repo, appliedPath);
  if (!file) return `File not found: ${inboxPath} or ${appliedPath}. Use search to find it.`;
  const today = new Date().toISOString().split("T")[0]!;

  // A handoff waiting for this capture is done once it's applied
  const handoff = await appliedHandoff(user, filename, args, today);

  // The server's count, for the apply metric across users. The repo stays the record.
  // Safe to repeat: the same capture and commit is counted once.
  const recordEvent = async (): Promise<string> => {
    try {
      await recordApplyEvent({ userId: user.id, filename, commit: args.commit_sha, harness: ctx.harness ?? "unknown", hasWhy: Boolean(note) });
      return "";
    } catch (err) {
      console.error(`apply_events insert failed for user ${user.id}:`, err instanceof Error ? err.message : err);
      return " (not counted on the server)";
    }
  };

  // The git post-commit hook and the agent may both report the same commit; count it once.
  // The server still hears the repeat, so the agent's name and reason join the hook's report.
  if (args.commit_sha && !inboxFile) {
    const ledger = await readFile(user.github_token, user.github_repo, LEDGER_PATH);
    if (ledger && ledgerHasCommit(ledger.content, filename, args.commit_sha)) {
      // A repeat fills in what the first report's log line left out, and is about the repo that line names.
      // If the first report came without the repo, there's no line yet: this one logs the apply.
      const logged = await fillApply(user, appliedPath, file, args);
      const open = logged && !args.repo ? await appliedHandoff(user, filename, { ...args, repo: logged.repo }, today) : handoff;
      let closed: Closed | null = null;
      if (open) {
        try {
          const content = logged?.content ?? appendHandoffLog(file.content, open.line);
          if (!logged) await githubPut(user.github_token, user.github_repo, appliedPath, content, `handoff: applied ${filename}`, file.sha);
          closed = await closeHandoff(user, appliedPath, content, open, true, today);
        } catch (err) {
          console.error("[handoff] close failed:", err instanceof Error ? err.message : err);
          closed = { closed: false, status: open.row.status, failed: true };
        }
      }
      return `Already recorded: ${filename} (${args.commit_sha.slice(0, 7)})${await recordEvent()}${closedNote(open, closed)}${logged?.note ?? ""}`;
    }
  }

  let content = file.content.replace(/^status:\s*inbox$/m, "status: applied");
  if (note && inboxFile) {
    content = content.replace(
      /## Applied to\n[\s\S]*?(?=\n##|$)/,
      `## Applied to\n${note}`,
    );
  }

  // Add application log
  const logLines = [`- **Applied:** ${today}`];
  if (args.commit_sha) logLines.push(`- **Commit:** ${args.commit_sha}`);
  if (args.target_file) logLines.push(`- **Target:** ${args.target_file}`);
  if (note) logLines.push(`- **Note:** ${note}`);
  if (args.plan_file) logLines.push(`- **Plan:** ${args.plan_file}`);
  logLines.push(`- **Outcome:** ${args.outcome ?? "_pending_"}`);

  if (content.includes("## Application log\n")) {
    // Applied before: add this entry at the end of the existing log
    content = content.replace(/(## Application log\n[\s\S]*?)\n*(?=\n## |$)/, `$1\n\n${logLines.join("\n")}\n`);
  } else {
    // Insert application log before "Links to memory" or at the end
    const appLogSection = `\n## Application log\n${logLines.join("\n")}\n`;
    if (content.includes("## Links to memory")) {
      content = content.replace("## Links to memory", `${appLogSection}\n## Links to memory`);
    } else {
      content = content.trimEnd() + `\n${appLogSection}`;
    }
  }
  if (handoff) content = appendHandoffLog(content, handoff.line);

  const commitRef = args.commit_sha ? ` (${args.commit_sha.slice(0, 7)})` : "";
  const recordInLedger = async (): Promise<string> => {
    try {
      const ledger = await readFile(user.github_token, user.github_repo!, LEDGER_PATH);
      const row = { date: today, capture: filename, commit: args.commit_sha, target: args.target_file };
      const appended = appendLedgerRow(ledger?.content ?? null, row);
      // The hook's reports can arrive out of order: a revert logged before this apply marks its row now
      const revertDate = args.commit_sha ? revertedOn(file.content, args.commit_sha) : null;
      const updated = revertDate ? (markReverted(appended, filename, args.commit_sha!, revertDate) ?? appended) : appended;
      await githubPut(user.github_token, user.github_repo!, LEDGER_PATH, updated, `ledger: ${filename}${commitRef}`, ledger?.sha);
      return "";
    } catch {
      return ` (not counted in ${LEDGER_PATH}: the ledger write failed)`;
    }
  };

  if (!inboxFile) {
    await githubPut(user.github_token, user.github_repo, appliedPath, content, `apply again: ${filename}${commitRef}`, file.sha);
    const notes = (await recordInLedger()) + (await recordEvent());
    const closed = handoff ? await closeHandoff(user, appliedPath, content, handoff, Boolean(args.commit_sha), today) : null;
    return `Applied again: ${appliedPath}${commitRef}${notes}${closedNote(handoff, closed)}`;
  }

  await githubPut(user.github_token, user.github_repo, appliedPath, content, `apply: ${filename}${commitRef}`);
  await githubDelete(user.github_token, user.github_repo, inboxPath, file.sha, `apply: remove ${filename} from inbox`);
  await updateIndexEntry(user.github_token, user.github_repo, filename, "apply");
  const ledgerNote = (await recordInLedger()) + (await recordEvent());
  const closed = handoff ? await closeHandoff(user, appliedPath, content, handoff, Boolean(args.commit_sha), today) : null;

  // Trigger re-synthesis for the capture's tags (best-effort)
  if (user.llm_api_key) {
    try {
      const tagsMatch = content.match(/^tags:\s*(.+)$/m);
      if (tagsMatch?.[1]) {
        const tags = tagsMatch[1].split(",").map((t) => t.trim()).filter(Boolean);
        const indexFile = await readFile(user.github_token, user.github_repo, "INDEX.md");
        if (indexFile && tags.length > 0) {
          // Re-synthesize the first tag (limit API calls)
          await synthesizeTopic(user.llm_api_key, user.github_token, user.github_repo, tags[0]!, indexFile.content, llmSettings(user));
        }
      }
    } catch {
      // Re-synthesis is best-effort
    }
  }

  return `Applied: ${filename} → ${appliedPath}${commitRef}${ledgerNote}${closedNote(handoff, closed)}`;
}

/** The apply metric: captures applied per week, and how many came with a commit. */
export async function handleApplyStats(user: User, args: { weeks?: number }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  const weeks = clampWeeks(args.weeks);
  const stats = await applyStats(user, weeks);
  if (!stats) return `No captures applied yet. Each apply_capture call adds a row to ${LEDGER_PATH}.`;

  const applied = stats.reduce((n, w) => n + w.applied, 0);
  const withCommit = stats.reduce((n, w) => n + w.withCommit, 0);
  const lines = stats.map((w) => `- Week of ${w.weekStart}: ${w.applied} applied, ${w.withCommit} with a commit`);
  return `Captures applied, last ${weeks} week${weeks === 1 ? "" : "s"} (weeks start on Monday):\n${lines.join("\n")}\n\nTotal: ${applied} applied, ${withCommit} with a commit.`;
}

export async function handleArchiveCapture(user: User, args: { filename: string }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (!(await archiveCapture(user, args.filename))) return `File not found: inbox/${args.filename}. It may have already been processed.`;
  return `Archived: ${args.filename} → archived/${args.filename}`;
}

export async function handleDeleteCapture(user: User, args: { filename: string }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (!(await deleteCapture(user, args.filename))) return `File not found: inbox/${args.filename}. It may have already been deleted.`;
  return `Deleted: ${args.filename}`;
}

/**
 * Runs one step of a capture check. Any failure becomes an error that says the
 * check didn't finish, so the agent never reads it as "nothing fits". The log
 * keeps the error's name, kind and status, never its message, which may quote
 * private text.
 */
async function checked<T>(user: User, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    const { name, status, kind } = (err ?? {}) as { name?: string; status?: number; kind?: string };
    const detail = [kind, status && `HTTP ${status}`].filter(Boolean).join(", ");
    console.error(`[recall] check failed: ${name ?? "unknown"}${detail ? ` (${detail})` : ""}`);
    throw new CheckFailedError(checkFailedMessage(err, llmSettings(user).provider), status);
  }
}

/**
 * INDEX.md, or null when there is none yet. A missing index counts only when
 * the repo itself answers 200: GitHub also says 404 when access to it is gone.
 */
async function readIndex(user: User): Promise<string | null> {
  const repo = user.github_repo!;
  let file: { content: string } | null;
  try {
    file = await readFileStrict(user.github_token, repo, "INDEX.md");
  } catch (err) {
    const { status } = (err ?? {}) as { status?: number };
    throw new CheckFailedError(githubReadMessage(status, repo), status, "github");
  }
  if (file) return file.content;
  const status = await repoStatus(user.github_token, repo);
  if (status !== 200) throw new CheckFailedError(githubReadMessage(status, repo), status, "github");
  return null;
}

/** RULES.md, empty when there is none. A failed read says so instead of hiding the captures. */
async function readRules(user: User): Promise<string> {
  try {
    return (await readFileStrict(user.github_token, user.github_repo!, "RULES.md"))?.content ?? "";
  } catch {
    return "Your rules couldn't be read from GitHub this time.";
  }
}

type FoundCapture = RelevanceResult & { content: string };

/**
 * The one check behind every path: rank the index against `context`, keep the
 * picks that can be used and open the first `open` of them. One LLM call.
 *
 * null: the library is empty. `found: []`: it was checked and nothing fits.
 * Anything that couldn't be checked throws. `lost` counts the picks that were
 * unusable or couldn't be opened.
 *
 * Captures named in `exclude` leave the index before ranking, so they don't
 * use up `limit`.
 */
async function findCaptures(
  user: User,
  context: string,
  opts: { limit: number; exclude?: string[]; minScore?: number; open?: number },
): Promise<{ found: FoundCapture[]; lost: number } | null> {
  return checked(user, async () => {
    const index = await readIndex(user);
    if (index === null || !listsCaptures(index)) return null;

    // Excluded by path or by bare name; index rows link a capture as ](inbox/name.md)
    const links = (opts.exclude ?? []).map((e) => (e.includes("/") ? `](${e})` : `/${e})`));
    const excluded = (text: string) => links.some((k) => text.includes(k));
    const unseen = links.length ? index.split("\n").filter((l) => !excluded(l)).join("\n") : index;
    if (!listsCaptures(unseen)) return { found: [], lost: 0 };

    const ranked = await rankByRelevance(user.llm_api_key!, context, unseen, opts.limit, llmSettings(user));
    const fresh = ranked.filter((r) => {
      const name = (r as { filename?: unknown } | null)?.filename;
      return typeof name !== "string" || !excluded(`](${name})`);
    });
    // Checked against the full index, so a pick the caller already saw is dropped, not lost
    const { picks, lost } = selectRanked(fresh, index, opts);

    const opened = picks.slice(0, opts.open ?? opts.limit);
    const read = await Promise.all(
      opened.map(async (r) => {
        const file = await readFile(user.github_token, user.github_repo!, r.filename).catch(() => null);
        return file?.content.trim() ? { ...r, content: file.content } : null;
      }),
    );
    const found = read.filter((c): c is FoundCapture => c !== null);
    const missing = lost + opened.length - found.length;
    if (missing) console.error(`[recall] ${missing} pick(s) not opened`);
    if (!found.length && missing) throw new CheckFailedError(noneOpenedMessage(missing), undefined, "none-opened");
    return { found, lost: missing };
  });
}

const EMPTY_LIBRARY = "No captures yet. Use the capture tool to build your knowledge base.";

/** The two parts of a capture that a match shows. */
function ideaAndTakeaways(content: string): { coreIdea: string; takeaways: string } {
  return {
    coreIdea: content.match(/## Core idea\n([\s\S]*?)(?=\n##)/)?.[1]?.trim() ?? "",
    takeaways: content.match(/## Key takeaways\n([\s\S]*?)(?=\n##)/)?.[1]?.trim() ?? "",
  };
}

/** A capture's score, why, idea and takeaways, as the mid-task briefing lists it. */
function matchSummary(r: FoundCapture): string {
  const { coreIdea, takeaways } = ideaAndTakeaways(r.content);
  return `### ${r.filename} (relevance: ${Math.round(r.score * 100)}%)\n**Why relevant:** ${r.reason}\n**Core idea:** ${coreIdea}\n**Takeaways:**\n${takeaways}`;
}

/** Counts what a mid-task check found as shown, and lists it. */
async function showMatches(user: User, result: { found: FoundCapture[]; lost: number }): Promise<string> {
  await recordSurfaceEvents(user.id, result.found.map((r) => r.filename), "recall");
  return result.found.map(matchSummary).join("\n\n---\n\n") + lostNote(result.lost);
}

export async function handleRecall(user: User, args: { context: string; max_results?: number }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (!user.llm_api_key) return "API key not configured.";

  const result = await findCaptures(user, args.context, { limit: Math.min(args.max_results ?? 5, 10) });
  if (!result) return EMPTY_LIBRARY;
  if (!result.found.length) return `No relevant captures found for: "${args.context}"`;
  return `Found ${result.found.length} relevant capture(s) for: "${args.context}"\n\n${await showMatches(user, result)}`;
}

export async function handleSynthesize(user: User, args: { tag: string }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (!user.llm_api_key) return "API key not configured.";

  const existing = await readFile(user.github_token, user.github_repo, "INDEX.md");
  if (!existing) return "No captures yet.";

  const result = await synthesizeTopic(user.llm_api_key, user.github_token, user.github_repo, args.tag, existing.content, llmSettings(user));

  if (result.rules.length === 0) {
    return `No captures found matching tag "${args.tag}". Use search to find available tags.`;
  }

  return `Synthesized ${result.rules.length} rule(s) for "${result.topic}" and updated RULES.md:\n\n${result.rules.map((r, i) => `${i + 1}. ${r}`).join("\n")}`;
}

export async function handleGetRules(user: User, args: { tag?: string }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";

  const file = await readFile(user.github_token, user.github_repo, "RULES.md");
  if (!file) return "No rules generated yet. Use the synthesize tool to create rules from your captures.";

  if (!args.tag) return file.content;

  // Extract the section for the requested tag
  const sectionRegex = new RegExp(
    `## ${args.tag}[^\n]*\n((?:- [^\n]+\n?)*)`,
    "im",
  );
  const match = file.content.match(sectionRegex);
  if (!match) return `No rules found for "${args.tag}". Available topics are listed in RULES.md.`;

  return `## ${args.tag}\n${match[1]}`;
}

export async function handleBriefing(
  user: User,
  args: { project_context?: string; include_rules?: boolean; repo?: string; task?: string; files?: unknown[]; exclude?: unknown[]; limit?: number; min_score?: number },
): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";

  // Captures waiting for this repo come first. With only a repo (a session-start
  // hook), that offer is all: no ranking, so no LLM call and no wait.
  const repo = typeof args.repo === "string" ? repoName(args.repo) : null;
  const task = typeof args.task === "string" ? args.task.trim() : "";
  const context = args.project_context?.trim() ?? "";
  // Without a repo the caller still hears about waiting handoffs: an old hook
  // or an agent names the project, a chat app gets a mention (XKG-129).
  const offer = repo ? await handoffOffer(user, repo) : task ? null : await handoffMention(user, context || null);
  if (!task && !context) {
    if (repo) return offer ?? `No captures are waiting for ${repo}.`;
    // Nothing to rank against, as in a chat app: show what's waiting in the inbox.
    // readIndex, so a GitHub outage is an error and never an "empty" inbox.
    const index = await readIndex(user);
    // Rows are appended, and parseIndexRows sorts by date only (stable), so
    // reversing first puts the latest capture of a day first.
    const rows = index !== null ? parseIndexRows(index.split("\n").reverse().join("\n")) : null;
    const handoffs = await handoffRows(user);
    const today = formatDate();
    const { text, shown } = inboxBriefing(rows, {
      notes: (filename) => handoffNote(handoffs, filename, today),
      repos: await knownRepos(user, handoffs),
    });
    await recordSurfaceEvents(user.id, shown, "briefing");
    return offer ? `${offer}\n\n${text}` : text;
  }
  const withOffer = (text: string) => (offer ? `${offer}\n\n${text}` : text);

  if (!user.llm_api_key) return withOffer("API key not configured.");
  try {
    return withOffer(task ? await taskBriefing(user, task, args) : await projectBriefing(user, args));
  } catch (err) {
    // A handoff that is waiting stays visible next to the failure; alone, the failure is a tool error.
    if (offer && offer !== HANDOFFS_UNCHECKED && err instanceof CheckFailedError) return withOffer(err.message);
    throw err;
  }
}

/**
 * Session-start briefing: ranks captures against the project. That is the only
 * LLM call: xkg can't see the code, so the agent decides where each one applies.
 */
async function projectBriefing(user: User, args: { project_context?: string; include_rules?: boolean }): Promise<string> {
  const result = await findCaptures(user, args.project_context!, { limit: 5 });
  if (!result) return "No captures yet. Build your knowledge base with the capture tool first.";

  const rules = args.include_rules !== false ? await readRules(user) : "";
  const shown = result.found.map((r) => briefingCandidate(r.filename, r.score, r.reason, r.content));
  await recordSurfaceEvents(user.id, shown.map((c) => c.filename), "briefing");
  return formatBriefing(shown, rules, result.lost);
}

/** Names only: anything that isn't a short one-line string, such as pasted code, is dropped. */
function names(list: unknown[] | undefined, max: number): string[] {
  return (Array.isArray(list) ? list : [])
    .filter((p): p is string => typeof p === "string" && p.length > 0 && p.length <= 512 && !/[\r\n]/.test(p))
    .slice(0, max);
}

/** Mid-task briefing: the captures that fit what the agent is doing now. */
async function taskBriefing(
  user: User,
  task: string,
  args: { project_context?: string; include_rules?: boolean; files?: unknown[]; exclude?: unknown[]; limit?: number; min_score?: number },
): Promise<string> {
  const context = [`Task: ${task}`];
  const files = names(args.files, 20);
  if (files.length) context.push(`Files: ${files.join(", ")}`);
  if (args.project_context?.trim()) context.push(`Project: ${args.project_context.trim()}`);
  const limit = Math.min(Math.max(Math.trunc(Number(args.limit) || 5), 1), 10);

  const result = await findCaptures(user, context.join("\n"), { limit, exclude: names(args.exclude, 200), minScore: Number(args.min_score) || 0 });
  if (!result) return EMPTY_LIBRARY;
  if (!result.found.length) return `No captures fit: "${task}"`;

  let rules = "";
  if (args.include_rules === true) {
    const text = (await readRules(user)).trim();
    if (text) rules = `\n\n## Rules\n${text}`;
  }
  return `${result.found.length} capture(s) may fit: "${task}". Check each one against the code before you suggest it.\n\n${await showMatches(user, result)}${rules}\n\n---\n${APPLY_HINT}`;
}

export async function handleApplyToContext(user: User, args: { task: string; stack?: string; files?: string[]; code_snippet?: string }): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (!user.llm_api_key) return "API key not configured.";

  // Build a rich task context from all provided info
  const contextParts = [`Task: ${args.task}`];
  if (args.stack) contextParts.push(`Stack: ${args.stack}`);
  if (args.files?.length) contextParts.push(`Files: ${args.files.join(", ")}`);
  if (args.code_snippet) contextParts.push(`Code:\n\`\`\`\n${args.code_snippet}\n\`\`\``);
  const taskContext = contextParts.join("\n");

  const result = await findCaptures(user, taskContext, { limit: 7 });
  if (!result) return "No captures yet.";
  if (!result.found.length) return `No relevant captures found for this task context.`;

  // Generate application suggestions; the filename lets the agent apply_capture the one it used
  const suggestions = await checked(user, () =>
    generateApplicationSuggestions(
      user.llm_api_key!,
      taskContext,
      result.found.map((c) => `File: ${c.filename}\n${c.content}`),
      llmSettings(user),
    ),
  );
  // Only once the agent gets an answer with the captures in it.
  await recordSetupStep(user.id, "shown");
  const considered = result.found.map((c) => `\`${c.filename}\``).join(", ");
  return `${suggestions}\n\n---\nCaptures considered: ${considered}${lostNote(result.lost)}\n${APPLY_HINT}`;
}

export async function handleGeneratePlan(
  user: User,
  args: { selected_captures: string[]; project_context: string; codebase_files?: unknown[] },
): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";
  if (!user.llm_api_key) return "API key not configured.";
  if (!args.selected_captures.length) return "No captures selected.";

  // Read selected captures in full
  const captureResults = await Promise.all(
    args.selected_captures.map(async (path) => {
      const normalised = path.includes("/") ? path : `inbox/${path}`;
      const file = await readFile(user.github_token, user.github_repo!, normalised);
      return file ? { filename: normalised, content: file.content } : null;
    }),
  );
  const selectedCaptures = captureResults.filter(
    (c): c is { filename: string; content: string } => c !== null,
  );

  if (selectedCaptures.length === 0) return "None of the specified captures could be found.";

  // xkg never reads code (github_repo is the knowledge repo, where code paths
  // don't exist). Only the paths the agent names reach the plan; anything that
  // isn't a short one-line path, such as pasted code, is dropped.
  const codebasePaths = (Array.isArray(args.codebase_files) ? args.codebase_files : [])
    .filter((p): p is string => typeof p === "string" && p.length > 0 && p.length <= 512 && !/[\r\n]/.test(p))
    .slice(0, 5);

  const planText = await generatePlan(
    user.llm_api_key,
    selectedCaptures,
    args.project_context,
    codebasePaths.length > 0 ? codebasePaths : undefined,
    llmSettings(user),
  );

  // Only once the plan built from the captures exists.
  if (selectedCaptures.some((c) => CAPTURE_PATH.test(c.filename))) await recordSetupStep(user.id, "shown");

  // Save plan to plans/ folder in knowledge repo
  const date = formatDate();
  const firstSlug = (args.selected_captures[0] ?? "plan")
    .split("/").pop()
    ?.replace(/\.md$/, "")
    .replace(/^\d{4}-\d{2}-\d{2}-/, "") ?? "plan";
  const planFilename = `${date}-plan-${firstSlug}.md`;

  try {
    await githubPut(user.github_token, user.github_repo, `plans/${planFilename}`, planText, `plan: ${planFilename}`);
  } catch {
    // Plan save is best-effort — return the plan text regardless
  }

  return `${planText}\n\n---\nPlan saved to \`plans/${planFilename}\`\n\nTo implement it in an isolated worktree with your own AI worker, run:\n\n    xkg agent --plan ${planFilename}\n\n(First time? Set your worker once: \`xkg config set agent "claude -p"\` — or "codex exec", "aider --yes --message", etc. Omit --plan to run the most recent plan.)`;
}

export async function handleListPlans(
  user: User,
  args: { filename?: string },
): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";

  if (args.filename) {
    const planPath = args.filename.includes("/") ? args.filename : `plans/${args.filename}`;
    const file = await readFile(user.github_token, user.github_repo, planPath);
    if (!file) return `Plan not found: ${planPath}`;
    return file.content;
  }

  const res = await githubGet<Array<{ name: string }>>(user.github_token, user.github_repo, "plans");
  if (!res.ok || !res.data) return "No plans saved yet. Use generate_plan to create one.";
  const mdFiles = res.data.filter((f) => f.name.endsWith(".md"));
  if (mdFiles.length === 0) return "No plans saved yet. Use generate_plan to create one.";

  const summaries = await Promise.all(
    mdFiles.slice(0, 20).map(async (f) => {
      const file = await readFile(user.github_token, user.github_repo!, `plans/${f.name}`);
      if (!file) return `- ${f.name}`;
      const titleMatch = file.content.match(/^# (.+)$/m);
      const title = titleMatch?.[1] ?? f.name;
      return `- **${f.name}**: ${title}`;
    }),
  );

  return `${mdFiles.length} plan(s):\n\n${summaries.join("\n")}`;
}

export async function handleVaultScan(
  user: User,
  args: { activity_context: string; session_surfaced?: string[] },
): Promise<string> {
  if (!user.github_repo) return "";
  if (!user.llm_api_key) return "";

  // A strong fit only (0.7), not one already surfaced this session, and only
  // the top one: the vault is ambient, not a flood.
  const result = await findCaptures(user, args.activity_context, {
    limit: 3,
    open: 1,
    minScore: 0.7,
    exclude: names(args.session_surfaced, Infinity),
  });
  const topMatch = result?.found[0];
  if (!result || !topMatch) return "";

  const { coreIdea, takeaways } = ideaAndTakeaways(topMatch.content);
  const firstTakeaway = takeaways.split("\n").find((l) => l.startsWith("- ")) ?? "";
  const basename = topMatch.filename.split("/").pop() ?? topMatch.filename;
  await recordSurfaceEvents(user.id, [topMatch.filename], "vault");

  return `xkg vault match (score: ${Math.round(topMatch.score * 100)}%):

**${basename.replace(/\.md$/, "")}**
${coreIdea}
${firstTakeaway}

If you apply it, filename: \`${basename}\`. ${APPLY_HINT}${lostNote(result.lost)}`;
}

export async function handleCurate(
  user: User,
  args: { filename?: string; auto_archive?: boolean; since?: string; until?: string; offset?: number; limit?: number },
): Promise<string> {
  if (!user.github_repo) return "Knowledge repo not configured.";

  async function curateFile(filename: string): Promise<LinkCheck & { archived: boolean }> {
    const result = await checkCapture(user, filename);
    let archived = false;
    if (args.auto_archive && result.status !== "ok" && result.status !== "not_found") {
      try {
        archived = await archiveCapture(user, filename);
      } catch {
        // archive best-effort
      }
    }
    return { ...result, archived };
  }

  if (args.filename) {
    const result = await curateFile(args.filename);
    const archivedNote = result.archived ? " (auto-archived)" : "";
    return `Curation: ${result.filename}\nStatus: ${result.status}${archivedNote}\nURL status: ${result.httpStatus ?? "no URL"}\nReason: ${result.reason}`;
  }

  // Scan the inbox, one page at a time (deterministic, date-sorted order).
  const inbox = await inboxPage(user, args, 20);
  if (!inbox) return "Inbox is empty.";
  const { page } = inbox;
  if (page.total === 0) {
    return `No captures in inbox match the given date range (${inbox.inInbox} total in inbox).`;
  }

  const results = await Promise.all(page.items.map((f) => curateFile(f.name)));

  const rows = results.map((r) => {
    const action = r.archived ? "archived" : r.status !== "ok" ? "flagged" : "—";
    return `| ${r.filename} | ${r.status} | ${r.httpStatus ?? "—"} | ${action} |`;
  });

  const staleCount = results.filter((r) => r.status === "stale" || r.status === "stale_and_low_confidence").length;
  const lcCount = results.filter((r) => r.status === "low_confidence" || r.status === "stale_and_low_confidence").length;
  const okCount = results.filter((r) => r.status === "ok").length;

  return `Curation report — ${results.length} file(s) checked\n\n| File | Status | URL Status | Action |\n|------|--------|------------|--------|\n${rows.join("\n")}\n\n${staleCount} stale, ${lcCount} low-confidence, ${okCount} ok.${pageFooter(page, "curate")}`;
}


// ── Dispatch registry ──

/**
 * A handler receives arguments straight off the JSON-RPC wire, so `args` is
 * unknown at this boundary and each handler asserts the shape its schema
 * declares. That mirrors what the previous switch did with a per-case cast;
 * it is not validation, and remains the natural place to add it.
 */
/** Request details a handler may use; today only the agent's name, for apply counts. */
export type ToolContext = { harness?: string };

export type ToolHandler = (user: User, args: never, ctx: ToolContext) => Promise<string>;

export const HANDLERS: Record<ToolName, ToolHandler> = {
  capture: handleCapture as ToolHandler,
  list_inbox: handleListInbox as ToolHandler,
  search: handleSearch as ToolHandler,
  search_captures: ((user: User, args: SearchArgs) => searchIndex(user, args, "search_captures")) as ToolHandler,
  read_capture: handleReadCapture as ToolHandler,
  apply_capture: handleApplyCapture as ToolHandler,
  apply_stats: handleApplyStats as ToolHandler,
  archive_capture: handleArchiveCapture as ToolHandler,
  delete_capture: handleDeleteCapture as ToolHandler,
  recall: handleRecall as ToolHandler,
  synthesize: handleSynthesize as ToolHandler,
  get_rules: handleGetRules as ToolHandler,
  briefing: handleBriefing as ToolHandler,
  apply_to_context: handleApplyToContext as ToolHandler,
  generate_plan: handleGeneratePlan as ToolHandler,
  list_plans: handleListPlans as ToolHandler,
  vault_scan: handleVaultScan as ToolHandler,
  curate: handleCurate as ToolHandler,
};
