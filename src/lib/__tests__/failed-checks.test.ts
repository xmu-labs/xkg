import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

/**
 * A check of the captures ends in one of four results: empty library, nothing
 * fits, partly checked, or check failed. A failed check must never read as one
 * of the first two.
 *
 * Every test calls the real MCP route. Only the network (GitHub and the model
 * provider) and the database are faked.
 *
 * Not covered: how a real model ranks.
 */

/** What the database was asked to write: the statement and its values. */
const writes: Array<{ text: string; values: unknown[] }> = [];

vi.mock("@/lib/sql", () => ({
  sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    writes.push({ text: strings.join("?"), values });
    return { rows: [], rowCount: 0 };
  },
}));
vi.mock("@/lib/db", () => ({
  getUserByApiKey: async () => ({ id: 7, github_token: "t", github_repo: "o/r", llm_api_key: "k", llm_provider: "openai" }),
  getUserById: async () => null,
  ensureSurfaceEventTable: async () => {},
  ensureSetupStepTable: async () => {},
  ensureHandoffEventTable: async () => {},
  ensureSpendTable: async () => {},
  codeMapPaths: async () => null,
  codeMapRepos: async () => [],
}));

beforeAll(() => {
  process.env.SESSION_SECRET = "test-secret-for-failed-checks";
});

const { POST } = await import("@/app/api/mcp/route");
const { captureKey } = await import("@/lib/apply-events");
const { forgetRecordedSteps } = await import("@/lib/setup-steps");
const { renderHandoffs } = await import("@/lib/handoffs");

const HANDOFF = renderHandoffs([
  { capture: "inbox/2026-10-21-a.md", repo: "acme/app", kind: "code", files: [], fit: "strong", status: "pending", since: "2026-10-28", source: "auto" },
]);

const A = "inbox/2026-10-21-a.md";
const B = "applied/2026-10-22-b.md";
const HEADER = "| Date | Capture | Summary | Tags | Source |\n|---|---|---|---|---|\n";
const rowFor = (path: string) => `| 2026-10-21 | [x](${path}) | About ${path.slice(-4, -3)} | t | text |`;
const INDEX = `${HEADER}${rowFor(A)}\n${rowFor(B)}\n`;
const capture = (name: string) =>
  `# Capture ${name}\n\n## Core idea\nIdea ${name}.\n\n## Key takeaways\n- Takeaway ${name}\n\n## Quotes\n_none_\n`;
const RULES = "## t\n- Keep it small\n";
/** One GitHub file: its text, an HTTP error, a dropped connection, or a file too big to be returned. */
type File = string | { status: number; html?: boolean } | "drop" | "too-big";

let files: Record<string, File>;
let repoStatus: number | "drop";
/** The model's answers, in order; the last one repeats. A number is the provider's HTTP error. */
let answers: Array<string | number>;
let modelCalls: Array<{ user: string; maxTokens: number }>;
let githubReads: string[];
let githubSignals: Array<AbortSignal | null | undefined>;

const picks = (...list: Array<[string, unknown]>) => JSON.stringify(list.map(([filename, score]) => ({ filename, score, reason: "why" })));

function githubFile(path: string): Response {
  const file = files[path];
  if (file === undefined) return Response.json({ message: "Not Found" }, { status: 404 });
  if (file === "drop") throw new TypeError("fetch failed");
  if (file === "too-big") return Response.json({ sha: "s", size: 2_000_000, content: "", encoding: "none" });
  if (typeof file === "object") {
    return file.html
      ? new Response("<html>unavailable</html>", { status: file.status })
      : Response.json({ message: "no" }, { status: file.status });
  }
  return Response.json({ sha: "s", size: Buffer.byteLength(file), content: Buffer.from(file).toString("base64") });
}

const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = new URL(String(input));
  if (url.hostname === "api.openai.com") {
    const body = JSON.parse(String(init?.body)) as { max_tokens?: number; max_completion_tokens?: number; messages: Array<{ content: string }> };
    modelCalls.push({ user: body.messages[1]!.content, maxTokens: body.max_completion_tokens ?? body.max_tokens! });
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    if (typeof answer === "number") return Response.json({ error: { message: "rejected" } }, { status: answer });
    return Response.json({ choices: [{ message: { content: answer } }] });
  }
  if (url.pathname === "/repos/o/r") {
    if (repoStatus === "drop") throw new TypeError("fetch failed");
    return Response.json(repoStatus === 200 ? { full_name: "o/r" } : { message: "Not Found" }, { status: repoStatus });
  }
  const path = decodeURIComponent(url.pathname.replace("/repos/o/r/contents/", ""));
  githubReads.push(path);
  githubSignals.push(init?.signal);
  return githubFile(path);
};

beforeEach(() => {
  writes.length = 0;
  forgetRecordedSteps();
  files = { "INDEX.md": INDEX, [A]: capture("a"), [B]: capture("b"), "RULES.md": RULES };
  repoStatus = 200;
  answers = [picks([A, 0.9], [B, 0.8])];
  modelCalls = [];
  githubReads = [];
  githubSignals = [];
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-29T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const res = await POST(
    new NextRequest("https://xkg.test/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer key", "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const data = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
  return { text: data.result.content[0]!.text, isError: data.result.isError ?? false };
}

const TASK = { task: "add retries" };
const PROJECT = { project_context: "Project: app" };
const PATHS = [
  { name: "task briefing", run: () => call("briefing", TASK) },
  { name: "project briefing", run: () => call("briefing", PROJECT) },
  { name: "recall", run: () => call("recall", { context: "add retries" }) },
  { name: "apply_to_context", run: () => call("apply_to_context", TASK) },
  { name: "vault_scan", run: () => call("vault_scan", { activity_context: "add retries" }) },
];
/** vault_scan opens only its top pick. */
const OPENS_EVERY_PICK = PATHS.filter((p) => p.name !== "vault_scan");

/** apply_to_context asks the model a second time, for its suggestions. */
const ranking = (answer: string) => [answer, "Use it here."];

const FAILED = "couldn't finish checking your captures";
const FAILURE_WORDS = /couldn't|can't|refused|Couldn't|wrong/;

async function expectFailed(run: () => Promise<{ text: string; isError: boolean }>, cause: string) {
  const out = await run();
  expect(out.isError).toBe(true);
  expect(out.text).toContain(FAILED);
  expect(out.text).toContain(cause);
  return out;
}

describe.each(PATHS)("$name", ({ run }) => {
  // SCN-1
  it.each([
    ["empty", ""],
    ["prose", "Sorry, I can't help."],
    ["cut short", '[{"filename":"inbox/2026'],
    ["an object", '{"results":[]}'],
    ["null", "null"],
  ])("an unusable model answer is a failed check: %s", async (_label, answer) => {
    answers = [answer];
    await expectFailed(run, "The AI model's answer couldn't be read");
  });

  // SCN-2
  it.each([
    [401, false, "xkg can't read your repo o/r"],
    [403, false, "GitHub refused to show your repo o/r (HTTP 403)"],
    [429, false, "(HTTP 429)"],
    [500, false, "GitHub couldn't return your captures (HTTP 500)"],
    [502, true, "GitHub couldn't return your captures (HTTP 502)"],
  ])("a GitHub error on the index is a failed check: %s, HTML %s", async (status, html, cause) => {
    files["INDEX.md"] = { status, html };
    const out = await expectFailed(run, cause);
    expect(out.text).not.toContain("No captures yet");
    expect(modelCalls).toHaveLength(0);
  });

  it("a GitHub error on the index is a failed check: dropped connection", async () => {
    files["INDEX.md"] = "drop";
    await expectFailed(run, "Couldn't reach GitHub");
    expect(modelCalls).toHaveLength(0);
  });

  // SCN-3
  it("an index too big for GitHub to return is a failed check", async () => {
    files["INDEX.md"] = "too-big";
    await expectFailed(run, "over 1 MB");
    expect(modelCalls).toHaveLength(0);
  });

  // SCN-4
  it.each([
    ["a server error", { status: 500 }],
    ["a dropped connection", "drop" as const],
    ["an empty file", ""],
  ])("no openable pick is a failed check: %s", async (_label, file) => {
    answers = ranking(picks([A, 0.9]));
    files[A] = file;
    await expectFailed(run, "picked 1 match, but xkg couldn't open it");
  });

  // SCN-6
  it.each([
    ["an empty list", "[]"],
    ["a low score", picks([A, 0.1])],
    ["an invented file with a low score", picks(["inbox/nope.md", 0.1])],
  ])("a real nothing-fits carries no failure wording: %s", async (_label, answer) => {
    answers = [answer];
    const out = await run();
    expect(out.isError).toBe(false);
    expect(out.text).not.toMatch(FAILURE_WORDS);
  });

  // SCN-7
  it.each([
    ["no index", undefined],
    ["an index with only its header", HEADER],
  ])("an empty library is not a failure and costs no model call: %s", async (_label, index) => {
    if (index === undefined) delete files["INDEX.md"];
    else files["INDEX.md"] = index;
    const out = await run();
    expect(out.isError).toBe(false);
    expect(out.text === "" || out.text.startsWith("No captures yet")).toBe(true);
    expect(modelCalls).toHaveLength(0);
  });

  // SCN-8
  const BAD: Array<[string, string]> = [
    ["an invented file", picks(["inbox/nope.md", 0.9])],
    ["a bare folder", picks(["inbox/", 0.9])],
    ["a file outside the captures", picks(["RULES.md", 0.9])],
    ["a path that climbs out", picks(["inbox/../RULES.md", 0.9])],
    ["a score in text", picks([A, "0.9"])],
    ["a score over 1", picks([A, 90])],
    ["a negative score", picks([A, -0.5])],
    ["a missing score", JSON.stringify([{ filename: A }])],
    ["entries that are not objects", "[null,3]"],
    ["an invented file beside a low score", picks(["inbox/nope.md", 0.9], [A, 0.1])],
  ];
  it.each(BAD)("a pick outside the captures is never opened: %s", async (_label, answer) => {
    answers = [answer];
    await expectFailed(run, "couldn't open");
    expect(githubReads.filter((p) => p !== "INDEX.md" && p !== "HANDOFFS.md")).toEqual([]);
  });

  // SCN-9
  it("a valid pick survives a bad one", async () => {
    answers = ranking(picks([A, 0.9], ["inbox/no.md", 0.9]));
    const out = await run();
    expect(out.isError).toBe(false);
    expect(out.text).toContain("2026-10-21-a");
    expect(out.text).toContain("1 more match couldn't be opened, so this list is incomplete.");
    expect(githubReads).not.toContain("inbox/no.md");
  });

  // SCN-12
  it.each([
    ["the repo answers 404", 404 as const, "can't read your repo o/r"],
    ["the repo check drops", "drop" as const, "Couldn't reach GitHub"],
  ])("lost repo access is not an empty library: %s", async (_label, status, message) => {
    delete files["INDEX.md"];
    repoStatus = status;
    const out = await expectFailed(run, message);
    expect(out.text).not.toContain("No captures yet");
  });

  // SCN-18
  it("a rejected key is still named", async () => {
    answers = [401];
    await expectFailed(run, "didn't accept your API key");
  });

  // SCN-19
  it("a failure leaks neither the task nor the answer", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answers = ["private-model-words"];
    for (const [name, args] of [
      ["briefing", { task: "private-task-words" }],
      ["briefing", { project_context: "private-task-words" }],
      ["recall", { context: "private-task-words" }],
      ["apply_to_context", { task: "private-task-words" }],
      ["vault_scan", { activity_context: "private-task-words" }],
    ] as const) {
      const out = await call(name, args);
      expect(out.isError).toBe(true);
      expect(out.text).not.toContain("private-");
    }
    expect(log.mock.calls.flat().join(" ")).not.toContain("private-");
    expect(log).toHaveBeenCalledWith("[recall] check failed: CheckFailedError (answer)");
  });
});

describe.each(OPENS_EVERY_PICK)("$name with one of two picks unopenable", ({ run }) => {
  // SCN-5
  it.each([
    ["a server error", { status: 500 }],
    ["a moved file", undefined],
    ["an empty file", ""],
  ])("a partly read result says what is missing: %s", async (_label, file) => {
    answers = ranking(picks([A, 0.9], [B, 0.8]));
    if (file === undefined) delete files[B];
    else files[B] = file;
    const out = await run();
    expect(out.isError).toBe(false);
    expect(out.text).toContain("2026-10-21-a");
    expect(out.text).toContain("1 more match couldn't be opened, so this list is incomplete.");
  });
});

/** The captures the database was told a channel showed. */
const shownKeys = () => writes.filter((w) => w.text.includes("INSERT INTO surface_events")).flatMap((w) => w.values[2] as string[]);

describe("what goes with a failed check", () => {
  // SCN-10
  it.each([
    ["a task", { task: "add retries", repo: "acme/app" }],
    ["project context", { project_context: "Project: app", repo: "acme/app" }],
  ])("a failed check keeps the waiting handoff: %s", async (_label, args) => {
    files["HANDOFFS.md"] = HANDOFF;
    answers = [""];
    const out = await call("briefing", args);
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/^xkg: 1 capture fits this repo \(acme\/app\)/);
    expect(out.text).toContain(FAILED);
    expect(out.text.indexOf("## Waiting for you")).toBeLessThan(out.text.indexOf(FAILED));
  });

  // SCN-11
  it("an empty suggestion is a failed step", async () => {
    answers = [picks([A, 0.9]), "  "];
    await expectFailed(() => call("apply_to_context", TASK), "The AI model's answer couldn't be read");
    expect(writes.filter((w) => w.text.includes("setup_steps") && w.values.includes("shown"))).toEqual([]);
  });

  it("a provider error on the suggestion step says which key problem it is", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) =>
      String(input).includes("openai") && ++n === 2 ? Response.json({ error: "private-body" }, { status: 401 }) : fakeFetch(input, init),
    );
    const out = await expectFailed(() => call("apply_to_context", TASK), "didn't accept your API key");
    expect(out.text).not.toContain("private-body");
  });

  // SCN-12, chat briefing
  it("lost repo access is not an empty inbox in a chat app", async () => {
    delete files["INDEX.md"];
    repoStatus = 404;
    const out = await call("briefing", {});
    expect(out.isError).toBe(true);
    expect(out.text).toContain("can't read your repo o/r");
    expect(out.text).not.toContain("inbox: empty");
  });

  it("a chat app gets a plain sentence for a GitHub outage", async () => {
    files["INDEX.md"] = { status: 502, html: true };
    const out = await call("briefing", {});
    expect(out.isError).toBe(true);
    expect(out.text).toContain("GitHub couldn't return your captures (HTTP 502)");
  });

  it.each([
    ["no pick opens", () => { delete files[A]; delete files[B]; }, "[recall] check failed: CheckFailedError (none-opened)"],
    ["GitHub refuses the index", () => { files["INDEX.md"] = { status: 500 }; }, "[recall] check failed: CheckFailedError (github, HTTP 500)"],
  ])("the log tells the kinds of failure apart: %s", async (_label, breakIt, line) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    breakIt();
    await call("recall", { context: "add retries" });
    expect(log).toHaveBeenCalledWith(line);
  });

  it("the log counts picks that couldn't be opened, without naming them", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    delete files[B];
    await call("recall", { context: "add retries" });
    expect(log).toHaveBeenCalledWith("[recall] 1 pick(s) not opened");
  });

  // A repo check that gets no clear answer is an outage, not lost access
  it("with no index, a repo check that answers 502 is not worded as lost access", async () => {
    delete files["INDEX.md"];
    repoStatus = 502;
    const out = await call("recall", { context: "add retries" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("GitHub couldn't return your captures (HTTP 502)");
    expect(out.text).not.toContain("sign in again");
  });

  it("a waiting-handoff lookup that drops does not replace the briefing with a raw error", async () => {
    files["HANDOFFS.md"] = HANDOFF;
    files[A] = "drop";
    const out = await call("briefing", {});
    expect(out.isError).toBe(false);
    expect(out.text).toContain("xkg inbox: 1 capture waiting");
    expect(out.text).toContain("Couldn't check for waiting handoffs this time.");
  });

  // The "couldn't check" line is not a handoff, so the failure stays a tool error
  it("a failed check stays an error when the handoff lookup also drops", async () => {
    files["HANDOFFS.md"] = HANDOFF;
    files[A] = "drop";
    answers = [""];
    const out = await call("briefing", { project_context: "Project: other" });
    expect(out.isError).toBe(true);
    expect(out.text).toContain(FAILED);
  });

  // SCN-15
  it.each([
    ["project briefing", PROJECT],
    ["task briefing", { ...TASK, include_rules: true }],
  ])("unreadable rules don't hide the captures: %s", async (_label, args) => {
    files["RULES.md"] = { status: 500 };
    const out = await call("briefing", args);
    expect(out.isError).toBe(false);
    expect(out.text).toContain("2026-10-21-a");
    expect(out.text).toContain("Your rules couldn't be read from GitHub this time.");
  });

  // SCN-16
  it.each([
    [1, 600],
    [5, 600],
    [7, 840],
    [10, 1200],
  ])("ten results have room to finish: limit %s", async (limit, tokens) => {
    await call("briefing", { ...TASK, limit });
    // The fake user's model is not a reasoning model, so nothing is added to the cap.
    expect(modelCalls[0]!.maxTokens).toBe(tokens);
  });

  // SCN-17
  it.each([
    ["full paths", [A, B]],
    ["file names", ["2026-10-21-a.md", "2026-10-22-b.md"]],
  ])("nothing left to check costs no model call: %s", async (_label, exclude) => {
    const out = await call("briefing", { ...TASK, exclude });
    expect(out).toEqual({ text: 'No captures fit: "add retries"', isError: false });
    expect(modelCalls).toHaveLength(0);
    expect((await call("vault_scan", { activity_context: "x", session_surfaced: exclude })).text).toBe("");
    expect(modelCalls).toHaveLength(0);
  });

  // SCN-20
  it("an unopened capture is not recorded as shown", async () => {
    files[B] = { status: 500 };
    await call("briefing", TASK);
    expect(shownKeys()).toEqual([captureKey(A)]);
  });

  it("every GitHub file read has a time limit", async () => {
    await call("briefing", PROJECT);
    expect(githubSignals.length).toBeGreaterThan(0);
    expect(githubSignals.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});

// SCN-14: the saved text was written by running these cases on the code before the change.
describe.each(PATHS)("$name with a valid answer", ({ run }) => {
  it.each([
    ["two picks", picks([A, 0.9], [B, 0.8])],
    ["one pick", picks([B, 0.7])],
    ["no picks", "[]"],
    ["a fenced list", "```json\n" + picks([A, 0.9]) + "\n```"],
  ])("valid answers read exactly as before: %s", async (_label, answer) => {
    answers = ranking(answer);
    const out = await run();
    expect({ ...out, modelCalls: modelCalls.map((c) => c.user) }).toMatchSnapshot();
  });
});
