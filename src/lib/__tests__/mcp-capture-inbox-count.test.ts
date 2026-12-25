import { describe, it, expect, vi } from "vitest";
import type { User } from "../db";

/**
 * The capture tool counts the inbox after it has saved the capture. If that
 * read fails or times out, the capture is still saved, so the answer must say
 * so: an error here makes the agent save the same thing again.
 */

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("../rate-limit", () => ({ consumeQuota: async () => ({ allowed: true }), refundQuota: vi.fn() }));
vi.mock("../llm", async (orig) => ({
  ...(await orig<typeof import("../llm")>()),
  extractCapture: async () => ({
    slug: "note", inferredTitle: "Note", inferredType: "note", tags: [], coreIdea: "Idea.",
    takeaways: ["One"], quotes: [], appliedTo: null, lowConfidence: false,
  }),
}));
vi.mock("../capture-file", () => ({ saveNewCapture: async () => "2026-10-29-note.md" }));
vi.mock("../where", () => ({ matchCapture: async () => null, whereLine: () => null, writeWhereSection: vi.fn() }));
vi.mock("../setup-steps", () => ({ recordSetupStep: vi.fn() }));
vi.mock("../github", () => ({
  githubGet: async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); },
  githubPut: vi.fn(), githubDelete: vi.fn(), readFile: vi.fn(), readFileStrict: vi.fn(),
  appendToIndex: vi.fn(), updateIndexEntry: vi.fn(), GitHubReadError: class extends Error {},
}));

const { handleCapture } = await import("../mcp/handlers");
const user = { id: 1, github_token: "t", github_repo: "o/r", llm_api_key: "k", llm_provider: "openai" } as unknown as User;

describe("capture when the inbox can't be counted", () => {
  it("still reports the saved capture", async () => {
    const text = await handleCapture(user, { content: "a note" });
    expect(text).toContain("File: inbox/2026-10-29-note.md");
    expect(text).not.toContain("in your inbox");
  });
});
