import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import type { User } from "../db";
import type { LlmProvider } from "../types";

/**
 * Every "Use it when" line says which model and which prompt wrote it, on all
 * three paths that write one. Only the model provider, GitHub and the account
 * services are faked; extraction, the file writers and the readers are real.
 *
 * Fixtures are synthetic: never copy real captures into this public repo.
 */

const ASKED = "asked-model";
const ANSWERED = "asked-model-2026-01-01";
const LINE = "Use it when shared work keeps getting dropped because nobody is responsible for it.";

/** What the provider says about the model; undefined leaves the field out. */
let reported: unknown = ANSWERED;
let extractedLine: unknown = LINE;
let backfillAnswer: unknown = LINE;
let modelCalls = 0;

const extraction = () => JSON.stringify({
  slug: "alerts-need-owner", inferredTitle: "Alert ownership", inferredType: "notes",
  coreIdea: "Alerts need a named owner.", takeaways: [], quotes: [], tags: ["alerts"],
  lowConfidence: false, use_it_when: extractedLine, claims: [],
});
const answerFor = (system: string) => (system.startsWith("You index") ? JSON.stringify({ use_it_when: backfillAnswer }) : extraction());

vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
  modelCalls++;
  const body = JSON.parse(init.body);
  if (new URL(String(url)).hostname === "generativelanguage.googleapis.com") {
    const text = answerFor(body.systemInstruction.parts[0].text);
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], modelVersion: reported }));
  }
  const content = answerFor(body.messages[0].content);
  return new Response(JSON.stringify({ choices: [{ message: { content } }], model: reported }));
});

vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (req: { system: Array<{ text: string }> }) => {
        modelCalls++;
        return { content: [{ type: "text", text: answerFor(req.system[0]!.text) }], model: reported };
      },
    };
  },
}));

const files = new Map<string, string>();
vi.mock("@/lib/github", () => ({
  githubGet: async (_t: string, _r: string, dir: string) => {
    const names = [...files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => ({ name: p.slice(dir.length + 1) }));
    return names.length ? { ok: true, status: 200, data: names } : { ok: false, status: 404, data: null };
  },
  readFileStrict: async (_t: string, _r: string, path: string) => (files.has(path) ? { content: files.get(path)!, sha: "s" } : null),
  readFile: async () => null,
  githubPut: async (_t: string, _r: string, path: string, content: string) => { files.set(path, content); },
  githubDelete: vi.fn(),
  appendToIndex: vi.fn(),
  updateIndexEntry: vi.fn(),
}));

const user = { id: 7, llm_api_key: "k", github_token: "t", github_repo: "o/r", llm_provider: "openai", llm_model: ASKED, llm_effort: null } as unknown as User;
vi.mock("@/lib/session", () => ({ getSession: async () => user }));
vi.mock("@/lib/llm-spend", () => ({ withSpendMeter: (_id: number, fn: () => unknown) => fn(), recordSpend: async () => {} }));
vi.mock("@/lib/rate-limit", () => ({ consumeQuota: async () => ({ allowed: true, limit: 60, resetIn: 0, windowKey: "w" }), refundQuota: vi.fn() }));
vi.mock("@/lib/setup-steps", () => ({ recordSetupStep: vi.fn() }));
vi.mock("@/lib/where", async (orig) => ({ ...(await orig<typeof import("../where")>()), matchCapture: async () => null }));
vi.mock("@/lib/linking", () => ({ linkCapture: vi.fn() }));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: vi.fn() }));

const { POST } = await import("@/app/api/capture/route");
const { handleCapture } = await import("../mcp/handlers");
const { extractCapture } = await import("../llm");
const { parseCaptureFile } = await import("../capture-detail");
const { promptVersion } = await import("../line-writer");
const { backfillPage, pacing } = await import("../use-it-when-backfill");
vi.spyOn(pacing, "pause").mockResolvedValue();

beforeEach(() => {
  files.clear();
  reported = ANSWERED;
  extractedLine = LINE;
  backfillAnswer = LINE;
  modelCalls = 0;
});

const NOTE = "some notes about who owns an alert";

async function webCapture(): Promise<string> {
  const res = await POST(new NextRequest("https://xkg.test/api/capture", { method: "POST", body: JSON.stringify({ content: NOTE }) }));
  expect(res.status).toBe(200);
  return saved();
}

async function agentCapture(): Promise<string> {
  await handleCapture(user, { content: NOTE });
  return saved();
}

const saved = () => [...files.entries()].find(([p]) => p.startsWith("inbox/"))![1];
const frontmatterRows = (file: string) => file.slice(4, file.indexOf("\n---", 4)).split(/\r?\n/);
const writerRows = (file: string) => frontmatterRows(file).filter((r) => /^(use_it_when|line_model|line_prompt):/.test(r));
const FRESH = [`use_it_when: ${LINE}`, `line_model: openai/${ANSWERED}`, "line_prompt: extract-24d43dc0"];

/** A capture saved before lines existed; `extra` rows go into its frontmatter. */
function older(extra = ""): string {
  return `---\ndate: 2026-10-01\nsource: A\ntype: notes\nstatus: inbox\nlowConfidence: false\n${extra}source_sha256: abc\n---\n\n# A\n\n## Core idea\nEvery alert needs one named owner.\n\nline_model: text in the body stays\n\n## Links to memory\n_none yet_\n`;
}

describe.each([["a web capture", webCapture], ["an agent capture", agentCapture]] as const)("%s", (_name, capture) => {
  it("records what wrote its line, with one model call", async () => {
    const file = await capture();
    expect(writerRows(file)).toEqual(FRESH);
    expect(parseCaptureFile(file).lineWriter).toEqual({ model: `openai/${ANSWERED}`, prompt: "extract-24d43dc0" });
    expect(modelCalls).toBe(1);
  });

  it.each([
    ["no line", null],
    ["a line over 25 words", `Use it when ${"very ".repeat(25)}long.`],
  ])("writes no writer fields for %s", async (_what, line) => {
    extractedLine = line;
    expect(writerRows(await capture())).toEqual([]);
  });

  it.each([
    ["a row of its own", "x\nstatus: applied"],
    ["a space", "two words"],
    ["not text", 42],
    ["empty", ""],
    ["500 characters", "m".repeat(500)],
    ["missing", undefined],
  ])("saves the requested model when the reported name is %s", async (_what, name) => {
    reported = name;
    const file = await capture();
    expect(writerRows(file)[1]).toBe(`line_model: openai/${ASKED}`);
    expect(file).not.toContain("status: applied");
  });
});

describe("the model that answered", () => {
  const PROVIDERS: LlmProvider[] = ["anthropic", "openai", "google", "openrouter", "xai", "deepseek", "mistral", "groq"];

  it.each(PROVIDERS)("is recorded for %s", async (provider) => {
    reported = "maker/some-model:free";
    const capture = await extractCapture("k", NOTE, undefined, { provider, model: ASKED });
    expect(capture.lineWriter).toEqual({ model: `${provider}/maker/some-model:free`, prompt: "extract-24d43dc0" });
  });
});

describe("Add lines", () => {
  const run = () => backfillPage(user, { limit: 5 });

  it("records what wrote the line and changes nothing else", async () => {
    files.set("inbox/a.md", older());
    await run();
    const out = files.get("inbox/a.md")!;
    expect(writerRows(out)).toEqual([`use_it_when: ${LINE}`, `line_model: openai/${ANSWERED}`, "line_prompt: backfill-42faf847"]);
    expect(parseCaptureFile(out).lineWriter).toEqual({ model: `openai/${ANSWERED}`, prompt: "backfill-42faf847" });
    expect(out.replace(`use_it_when: ${LINE}\nline_model: openai/${ANSWERED}\nline_prompt: backfill-42faf847\n`, "")).toBe(older());
  });

  it("records who said there is nothing reusable", async () => {
    files.set("inbox/a.md", older());
    backfillAnswer = "none";
    await run();
    expect(writerRows(files.get("inbox/a.md")!)).toEqual(["use_it_when: none", `line_model: openai/${ANSWERED}`, "line_prompt: backfill-42faf847"]);
  });

  it.each([["LF", "\n"], ["CRLF", "\r\n"]])("replaces old writer fields left without a line (%s)", async (_what, eol) => {
    files.set("inbox/a.md", older("line_model: openai/old\nline_prompt: extract-00000000\n").replaceAll("\n", eol));
    await run();
    const fresh = `use_it_when: ${LINE}\nline_model: openai/${ANSWERED}\nline_prompt: backfill-42faf847\n`;
    expect(files.get("inbox/a.md")).toBe(older(fresh).replaceAll("\n", eol));
  });

  it("makes no call on a second run", async () => {
    files.set("inbox/a.md", older());
    await run();
    await run();
    expect(modelCalls).toBe(1);
  });
});

describe("reading a capture", () => {
  const read = (rows: string) => parseCaptureFile(older(rows)).lineWriter;
  const line = `use_it_when: ${LINE}\n`;

  it("reads what wrote the line", () => {
    expect(read(`${line}line_model: openai/m\nline_prompt: extract-1a2b3c4d\n`)).toEqual({ model: "openai/m", prompt: "extract-1a2b3c4d" });
  });

  it("reads an older line as unknown", () => {
    expect(read(line)).toEqual({ model: "unknown", prompt: "unknown" });
  });

  it.each([
    ["line_model: openai/m\n", { model: "openai/m", prompt: "unknown" }],
    ["line_model:\nline_prompt: extract-1a2b3c4d\n", { model: "unknown", prompt: "extract-1a2b3c4d" }],
  ])("keeps what a partial record has: %j", (rows, expected) => {
    expect(read(line + rows)).toEqual(expected);
  });

  it.each(["", "line_model: openai/m\nline_prompt: extract-1a2b3c4d\n", "use_it_when: none\nline_model: openai/m\n"])(
    "has no writer without a line: %j",
    (rows) => { expect(read(rows)).toBeNull(); },
  );
});

describe("the prompt version", () => {
  it("changes with the prompt's text", () => {
    expect(promptVersion("extract", "a")).toBe("extract-ca978112");
    expect(promptVersion("extract", "a ")).not.toBe("extract-ca978112");
  });
});
