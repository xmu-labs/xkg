import { NextRequest, NextResponse } from "next/server";
import { readFile, readFileStrict } from "@/lib/github";
import { parseIndexRows } from "@/lib/captures";
import { fail, githubFailure, repoUser } from "@/lib/captures-route";
import { HANDOFFS_PATH, parseHandoffs } from "@/lib/handoffs";
import { LEDGER_PATH } from "@/lib/ledger";
import { progressByCapture } from "@/lib/capture-progress";

const STATUSES = new Set(["inbox", "applied", "archived"]);

/**
 * The captures page list: INDEX.md rows, newest first, optionally one folder,
 * each with how far it got (from HANDOFFS.md and APPLIED.md, one read each).
 * GET /api/captures?status=inbox
 *
 * Only INDEX.md must load: when the side files can't be read, rows come back
 * with no progress instead of the list failing.
 */
export async function GET(req: NextRequest): Promise<NextResponse> {
  try {
    const user = await repoUser();
    if (user instanceof NextResponse) return user;
    const [index, handoffs, ledger] = await Promise.all([
      readFileStrict(user.github_token, user.github_repo!, "INDEX.md"),
      readFile(user.github_token, user.github_repo!, HANDOFFS_PATH).catch(() => null),
      readFile(user.github_token, user.github_repo!, LEDGER_PATH).catch(() => null),
    ]);
    const rows = index ? parseIndexRows(index.content) : [];
    const status = req.nextUrl.searchParams.get("status");
    const picked = status && STATUSES.has(status) ? rows.filter((r) => r.status === status) : rows;
    const captures = progressByCapture(picked, handoffs ? parseHandoffs(handoffs.content).rows : [], ledger?.content ?? null);
    return NextResponse.json({ captures });
  } catch (err) {
    const github = githubFailure(err);
    if (github) return github;
    return fail(500, `[captures] ${err instanceof Error ? err.message : "Failed to list captures"}`);
  }
}
