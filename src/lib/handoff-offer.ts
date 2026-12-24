/**
 * The session-start offer: captures waiting in HANDOFFS.md for the repo the
 * agent is in, as one static text for every agent. It is what `briefing`
 * returns first when given `repo`, and what `xkg session-start` prints, so
 * pull and push give the same words.
 *
 *   HANDOFFS.md ──> offerable ──> expire (offered on 3 days, no answer) ──> formatOffer
 *                                                      │
 *                                     handoff_events (offered) + surface_events (handoff)
 *
 * The spec the agent writes stays in the code repo (.xkg/handoffs/), never in
 * xkg. Nothing here may tell the agent to send it.
 */

import type { User } from "./db";
import { codeMapPaths, codeMapRepos } from "./db";
import { readFile } from "./github";
import { formatDate } from "./llm";
import { captureName, HANDOFFS_PATH, parseHandoffs, setHandoffStatus, type HandoffRow } from "./handoffs";
import { offerDays, recordHandoffEvent, recordOffers } from "./handoff-events";
import { recordSurfaceEvents } from "./surface-events";
import { PROVENANCE } from "./where";

/** Captures listed per offer; the count line gives the total. */
export const MAX_OFFERED = 3;
/** Days a waiting capture is offered without an answer before it stops. */
export const EXPIRE_AFTER_DAYS = 3;

type OfferUser = Pick<User, "id" | "github_token" | "github_repo">;

const FIT: Record<string, string> = { strong: "Strong fit", possible: "Possible fit" };

export interface OfferItem {
  capture: string;
  title: string;
  fit: string;
  /** `moved`: no longer in the repo's current map. */
  files: { path: string; moved: boolean }[];
}

/** Rows waiting in this repo: pending, or snoozed until today or earlier. Strong fits first, then oldest. */
export function offerable(rows: HandoffRow[], repo: string, today: string): HandoffRow[] {
  const waiting = (r: HandoffRow) =>
    r.status === "pending" || (r.status.startsWith("snoozed:") && r.status.slice("snoozed:".length) <= today);
  return rows
    .filter((r) => r.repo.toLowerCase() === repo.toLowerCase() && waiting(r))
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(b.r.fit === "strong") - Number(a.r.fit === "strong") || a.r.since.localeCompare(b.r.since) || a.i - b.i)
    .map(({ r }) => r);
}

/**
 * Rows offered on EXPIRE_AFTER_DAYS earlier days since they last started
 * waiting: when queued, or when a snooze ended. `days` is keyed by capture name.
 */
export function expiredRows(rows: HandoffRow[], days: Map<string, string[]>, today: string): HandoffRow[] {
  return rows.filter((r) => {
    const snoozedUntil = r.status.startsWith("snoozed:") ? r.status.slice("snoozed:".length) : "";
    const from = snoozedUntil > r.since ? snoozedUntil : r.since;
    return (days.get(captureName(r.capture)) ?? []).filter((d) => d >= from && d < today).length >= EXPIRE_AFTER_DAYS;
  });
}

/** Waiting rows per repo (owner/name as first written), for any repo. */
export function waitingByRepo(rows: HandoffRow[], today: string): Map<string, number> {
  const counts = new Map<string, number>();
  const spelling = new Map<string, string>();
  for (const r of rows) {
    if (!offerable([r], r.repo, today).length) continue;
    const key = r.repo.toLowerCase();
    const name = spelling.get(key) ?? r.repo;
    spelling.set(key, name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

/** A row's state in words, or null for a dead row (never offered again). */
function stateOf(r: HandoffRow, today: string): string | null {
  if (r.status === "dead") return null;
  if (offerable([r], r.repo, today).length) return "waiting for the coding agent there";
  if (r.status.startsWith("snoozed:")) return `snoozed until ${r.status.slice("snoozed:".length)}`;
  return r.status === "done" ? "already done" : r.status === "expired" ? "expired, never answered" : r.status;
}

/**
 * Where a capture was handed off and how each stands, for every place that
 * lists or opens a capture (XKG-189), or null when it never was. `capture`
 * may carry its folder or not. Shown so the AI doesn't offer a new fit check
 * for a capture already handed off.
 */
export function handoffNote(rows: HandoffRow[], capture: string, today: string): string | null {
  const name = captureName(capture);
  const parts = rows
    .filter((r) => captureName(r.capture) === name)
    .map((r) => ({ repo: r.repo, state: stateOf(r, today) }))
    .filter((p): p is { repo: string; state: string } => p.state !== null)
    .map((p) => `${p.repo} (${p.state})`);
  return parts.length ? `handed off to ${parts.join(", ")}` : null;
}

/**
 * The repos the user is known to work in: every repo in HANDOFFS.md, then
 * every repo with a code map, each once. Never throws.
 */
export async function knownRepos(user: OfferUser, rows: HandoffRow[]): Promise<string[]> {
  const mapped = await codeMapRepos(user.id).catch(() => [] as string[]);
  const seen = new Set<string>();
  return [...rows.map((r) => r.repo), ...mapped].filter((repo) => {
    const key = repo.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The repo name from the `Project: <name>` line a session-start hook sends, or null. */
export function projectName(context: string): string | null {
  const name = context.match(/^\s*project:\s*(\S+)\s*$/im)?.[1];
  return name || null;
}

/**
 * One line naming what waits and where, for a caller that can't be offered a
 * handoff (a chat app, or a project name shared by two owners). `tail` says
 * what to do about it. Never records an offer, so it never counts toward expiry.
 */
export function formatWaiting(counts: Map<string, number>, tail: string): string {
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const parts = [...counts].map(([repo, n]) => `${n} in ${repo}`);
  const head = total === 1
    ? `xkg: 1 capture is waiting for the user's coding agent in ${[...counts.keys()][0]}.`
    : `xkg: ${total} captures are waiting for the user's coding agent: ${parts.join(", ")}.`;
  return `${head} ${tail}`;
}

export const HANDOFF_GUIDE = `If the user says yes, list these, let them pick one, then follow "How to hand off" below.
If they say no or don't answer, carry on; don't ask again this session.

## How to hand off
1. Call read_capture with the filename. Open every listed file that exists.
2. Write the spec to .xkg/handoffs/<capture name>.md in this repo, using the template below.
   Add ".xkg/" to .git/info/exclude if it isn't there. Never commit this file, and never send its contents to xkg.
3. Show the user the claim, the files and the checks, then ask: "Apply this now?"
4. Yes: make the change in your normal way. Add "xkg-capture: <filename>" to the commit message.
   Not now: call apply_capture with the filename, repo and outcome "later". It comes back in 7 days.
   No: call apply_capture with the filename, repo, outcome "declined" and reason (wrong-files, doesnt-fit or other).
   Already done: call apply_capture with the filename, repo and outcome "done".
   Then carry on with the user's task.

## Template
# Apply: <capture title>
capture: <filename> · repo: <owner/name> · fit: <fit> (xkg)
## Claim
One sentence: what changes in this code, and what gets better.
## Evidence
1 to 3 quotes from the capture, word for word, with its source link.
## Why here
What in the files you opened makes this apply. Name functions you actually read.
## Files and changes
| File | Change | Opened |
Every row is a file you opened. If you chose different files than xkg suggested, say why.
## Verification Checklist
- [ ] A command or test that proves it worked, with the expected result.
## Confidence
High, Medium or Low, and one line on what would change your mind.
## Not doing
What is out of scope.
`;

function filesLine(files: OfferItem["files"]): string {
  if (!files.length) return "Files: none suggested; find where it applies in this repo.";
  const here = files.filter((f) => !f.moved).map((f) => f.path);
  const gone = files.filter((f) => f.moved).map((f) => f.path);
  const parts = [
    ...(here.length ? [`${here.join(", ")} (${PROVENANCE})`] : []),
    ...(gone.length ? [`${gone.join(", ")} moved or deleted since the capture; find where it applies now.`] : []),
  ];
  return `Files: ${parts.join(". ")}`;
}

export function formatOffer(repo: string, total: number, items: OfferItem[]): string {
  const ask = total === 1
    ? `xkg: 1 capture fits this repo (${repo}). Want to see it and apply it?`
    : `xkg: ${total} captures fit this repo (${repo}). Want to see them and apply one?`;
  const list = items
    .map((it, i) => `${i + 1}. ${it.title} · ${FIT[it.fit] ?? "Queued by you"} · ${it.capture}\n   ${filesLine(it.files)}\n`)
    .join("");
  return `${ask}\n\n## Waiting for you in ${repo}\n${list}\n${HANDOFF_GUIDE}`;
}

/** The capture's title and where it is now (inbox/ or applied/), or null when it's gone. */
async function findCapture(user: OfferUser, capture: string): Promise<{ path: string; title: string } | null> {
  const name = captureName(capture);
  for (const path of [capture, `inbox/${name}`, `applied/${name}`].filter((p, i, all) => all.indexOf(p) === i)) {
    const file = await readFile(user.github_token, user.github_repo!, path);
    if (file) return { path, title: file.content.match(/^# (.+)$/m)?.[1]?.trim() || name.replace(/\.md$/, "") };
  }
  return null;
}

/** The rows of HANDOFFS.md, or none when it is missing or unreadable. Never throws. */
export async function handoffRows(user: OfferUser): Promise<HandoffRow[]> {
  try {
    if (!user.github_repo) return [];
    const file = await readFile(user.github_token, user.github_repo, HANDOFFS_PATH);
    return file ? parseHandoffs(file.content).rows : [];
  } catch (err) {
    console.error("[handoff] rows failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

/** Waiting handoffs per repo whose capture still exists: a deleted capture is never announced. */
async function waitingHandoffs(user: OfferUser, rows: HandoffRow[]): Promise<Map<string, number>> {
  const today = formatDate();
  const waiting = rows.filter((r) => offerable([r], r.repo, today).length);
  const present = await Promise.all(waiting.map(async (r) => ((await findCapture(user, r.capture)) ? r : null)));
  return waitingByRepo(present.filter((r): r is HandoffRow => r !== null), today);
}

const sameName = (repo: string, name: string) => repo.split("/").pop()!.toLowerCase() === name.toLowerCase();

/** Said instead of the waiting handoffs when they couldn't be looked up. It is not an offer. */
export const HANDOFFS_UNCHECKED = "Couldn't check for waiting handoffs this time.";

/**
 * What a caller without `repo` gets about waiting handoffs. With a project
 * name (a hook's `Project:` line) that exactly one known repo carries, the
 * offer itself; with a name two owners share, or no name at all (a chat app),
 * one line naming where captures wait. Known repos are every repo in
 * HANDOFFS.md, whatever its status, plus the repos with a code map: a repo
 * with nothing waiting is still a different place to be working in. Never
 * throws: a failed lookup says it couldn't check, next to the briefing.
 */
export async function handoffMention(user: OfferUser, context: string | null): Promise<string | null> {
  try {
    return await mention(user, context);
  } catch (err) {
    console.error("[handoff] mention failed:", err instanceof Error ? err.name : "unknown");
    return HANDOFFS_UNCHECKED;
  }
}

async function mention(user: OfferUser, context: string | null): Promise<string | null> {
  const rows = await handoffRows(user);
  if (!rows.length) return null;
  const name = context ? projectName(context) : null;
  // A context that names no project (free text from an agent) says nothing about the repo.
  if (context && !name) return null;
  if (!name) {
    const waiting = await waitingHandoffs(user, rows);
    return waiting.size ? formatWaiting(waiting, "Tell the user; a capture is applied from a coding session in its repo.") : null;
  }
  const mapped = await codeMapRepos(user.id).catch(() => [] as string[]);
  const known = new Set([...rows.map((r) => r.repo), ...mapped].filter((repo) => sameName(repo, name)).map((repo) => repo.toLowerCase()));
  if (known.size === 1) return handoffOffer(user, [...known][0]!);
  const waiting = new Map([...(await waitingHandoffs(user, rows))].filter(([repo]) => sameName(repo, name)));
  return waiting.size ? formatWaiting(waiting, "Call briefing again with repo set to this repo's owner/name to see them.") : null;
}

/**
 * The offer for `repo` (normalized owner/name), or null when nothing waits.
 * Rows offered on 3 earlier days with no answer are marked expired first.
 * Each shown capture is counted once a day. Never throws.
 */
export async function handoffOffer(user: OfferUser, repo: string): Promise<string | null> {
  try {
    if (!user.github_repo) return null;
    const file = await readFile(user.github_token, user.github_repo, HANDOFFS_PATH);
    if (!file) return null;
    const today = formatDate();
    let waiting = offerable(parseHandoffs(file.content).rows, repo, today);
    if (!waiting.length) return null;

    const days = await offerDays(user.id, repo, waiting.map((r) => r.capture));
    const expired = expiredRows(waiting, days, today);
    // Only rows this call expired are counted: another session may have expired (or answered) them first
    const set = expired.length ? await setHandoffStatus(user.github_token, user.github_repo, expired, "expired", today) : null;
    await Promise.all((set ?? []).map((r) => recordHandoffEvent(user.id, r.capture, repo, "expired")));
    waiting = waiting.filter((r) => !expired.includes(r));

    // Captures deleted since they were queued are left out of the list and the
    // count. Only as many are read as the list needs.
    const shown: { r: HandoffRow; at: { path: string; title: string } }[] = [];
    let gone = 0;
    for (let next = 0; shown.length < MAX_OFFERED && next < waiting.length; ) {
      const batch = waiting.slice(next, next + MAX_OFFERED - shown.length);
      next += batch.length;
      for (const { r, at } of await Promise.all(batch.map(async (r) => ({ r, at: await findCapture(user, r.capture) })))) {
        if (at) shown.push({ r, at });
        else gone++;
      }
    }
    if (!shown.length) return null;

    const paths = await codeMapPaths(user.id, repo).catch(() => null);
    const items = shown.map(({ r, at }) => ({
      capture: at.path,
      title: at.title,
      fit: r.fit,
      files: r.files.map((path) => ({ path, moved: paths !== null && !paths.has(path) })),
    }));

    const fresh = shown.filter(({ r }) => !(days.get(captureName(r.capture)) ?? []).includes(today)).map(({ at }) => at.path);
    await Promise.all([recordOffers(user.id, repo, fresh), recordSurfaceEvents(user.id, items.map((it) => it.capture), "handoff")]);
    return formatOffer(repo, waiting.length - gone, items);
  } catch (err) {
    console.error("[handoff] offer failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
