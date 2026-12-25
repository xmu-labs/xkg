import { describe, it, expect, vi, afterEach } from "vitest";
import { GitHubReadError, readFile, readFileStrict } from "@/lib/github";

/**
 * A read that fails, comes back cut off or never answers must not look like a
 * missing or empty file.
 */

const reply = (res: Response) => vi.stubGlobal("fetch", vi.fn(async () => res));
const content = (text: string, size = Buffer.byteLength(text)) =>
  Response.json({ sha: "s", size, content: Buffer.from(text).toString("base64") });

afterEach(() => vi.unstubAllGlobals());

describe("readFileStrict", () => {
  it("throws when GitHub returns a size but no content (a file over 1 MB)", async () => {
    reply(Response.json({ sha: "s", size: 2_000_000, content: "", encoding: "none" }));
    await expect(readFileStrict("t", "o/r", "INDEX.md")).rejects.toMatchObject({ name: "GitHubReadError", status: 200 });
  });

  it("reads an empty file as empty", async () => {
    reply(content(""));
    await expect(readFileStrict("t", "o/r", "INDEX.md")).resolves.toEqual({ content: "", sha: "s" });
  });

  it("keeps the status of an error page that isn't JSON", async () => {
    reply(new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(readFileStrict("t", "o/r", "INDEX.md")).rejects.toMatchObject({ name: "GitHubReadError", status: 502 });
  });

  it("does not give a cut-off success answer the status that means too big", async () => {
    reply(new Response('{"sha":"s","content":"', { status: 200 }));
    const err = await readFileStrict("t", "o/r", "INDEX.md").catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(GitHubReadError);
    expect(err).toBeInstanceOf(Error);
  });
});

describe("the time limit on a read", () => {
  it("gives up after 10 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => content("x"));
    vi.stubGlobal("fetch", fetch);
    await readFile("t", "o/r", "INDEX.md");
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetch.mock.calls[0]![1].signal).toBe(timeout.mock.results[0]!.value);
    timeout.mockRestore();
  });
});
