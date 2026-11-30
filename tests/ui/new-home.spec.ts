import { test, expect, signIn, openSettings, WORST_CAPTURE } from "./fixtures";
import type { Page } from "@playwright/test";

// "Try the new layout" (XKG-244): captures are the home, each row says how
// far it got, the paste box is a bottom bar, and a fresh capture shows on top.
// Off by default; the switch lives in Settings and is kept per browser.

const LONG = "2026-10-24-why-retrieval-augmented-generation-pipelines-fail-in-production-a-field-guide.md";
const CAPTURES = [
  { date: "2026-10-28", slug: "llm-memory", filename: "2026-10-28-llm-memory.md", status: "inbox", summary: "Memory goes into the prompt, so keep it small.", tags: ["llm"], type: "article",
    progress: { step: "handoff", repo: "o/app", status: "pending", since: "2026-10-28", fit: "Strong fit" } },
  { date: "2026-10-24", slug: "rag", filename: LONG, status: "inbox", summary: "Most failures come from retrieval, not generation. https://northwind-industries-holdings.example.com/blog/2026/10/retrieval-augmented-generation-evaluation-harness", tags: [], type: "podcast-episode-transcript",
    progress: null },
  { date: "2026-10-20", slug: "routing", filename: "2026-10-20-routing.md", status: "applied", summary: "Route model calls by cost.", tags: ["llm"], type: "post",
    progress: { step: "applied", commit: "3f9a2c1", repo: "o/app" } },
  { date: "2026-10-10", slug: "old", filename: "2026-10-10-old.md", status: "archived", summary: "An old post.", tags: [], type: "post", progress: null },
];
const WEEKS = [{ weekStart: "2026-10-26", applied: 3, withCommit: 2 }];

async function open(page: Page, { on = true } = {}) {
  await signIn(page);
  if (on) await page.addInitScript(() => localStorage.setItem("xkg-new-layout", "1"));
  await page.route("**/api/captures", (r) => r.fulfill({ json: { captures: CAPTURES } }));
  await page.route("**/api/apply-stats", (r) => r.fulfill({ json: { weeks: WEEKS } }));
  await page.goto("/");
}

test("it is off by default, and Settings turns it on for this browser", async ({ page }) => {
  await open(page, { on: false });
  await expect(page.getByRole("textbox", { name: "Title" })).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Captures" })).toHaveCount(0);
  await openSettings(page);
  const layout = page.getByRole("group", { name: "Layout" });
  await expect(layout.getByRole("button", { name: "Current" })).toHaveAttribute("aria-pressed", "true");
  await layout.getByRole("button", { name: "New" }).tap();
  // The menu closes, then the home switches.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "Captures" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("tablist", { name: "Captures" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("xkg-new-layout"))).toBe("1");
});

test("each row says how far its capture got, and the tabs filter", async ({ page }) => {
  await open(page);
  await expect(page.getByText("3 applied this week")).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Captures" });
  await expect(tabs.getByRole("tab", { name: "All 3" })).toHaveAttribute("aria-selected", "true");
  const list = page.getByTestId("capture-list");
  await expect(list.getByRole("listitem")).toHaveCount(3);
  const statuses = list.getByTestId("row-status");
  await expect(statuses).toHaveText([
    "Handed off · Strong fit in o/app, waiting for your next coding session",
    "Applied · commit 3f9a2c1 in o/app",
  ]);
  await expect(list.getByText("Podcast episode transcript · Oct 24")).toBeVisible();

  await tabs.getByRole("tab", { name: "Applied 1" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByRole("link", { name: "Route model calls by cost." })).toHaveAttribute("href", "/knowledge/2026-10-20-routing");

  await tabs.getByRole("tab", { name: "Archived" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list.getByText("An old post.")).toBeVisible();
});

test("the row menu archives, and deletes after a confirm", async ({ page }) => {
  const calls: Array<{ url: string; body: unknown }> = [];
  await page.route("**/api/captures/archive", (r) => { calls.push({ url: "archive", body: r.request().postDataJSON() }); return r.fulfill({ json: { ok: true } }); });
  await page.route("**/api/captures/delete", (r) => { calls.push({ url: "delete", body: r.request().postDataJSON() }); return r.fulfill({ json: { ok: true } }); });
  await open(page);
  const list = page.getByTestId("capture-list");
  await list.getByRole("button", { name: "More actions for Memory goes into the prompt, so keep it small." }).tap();
  await page.getByRole("menuitem", { name: "Archive" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await page.getByRole("tab", { name: "Archived" }).tap();
  await expect(list.getByText("Memory goes into the prompt, so keep it small.")).toBeVisible();

  await page.getByRole("tab", { name: /^All/ }).tap();
  await list.getByRole("button", { name: /^More actions for Most failures/ }).tap();
  await page.getByRole("menuitem", { name: "Delete" }).tap();
  expect(calls.filter((c) => c.url === "delete")).toHaveLength(0);
  await list.getByRole("button", { name: "Delete for good" }).tap();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  expect(calls).toEqual([
    { url: "archive", body: { filename: "2026-10-28-llm-memory.md" } },
    { url: "delete", body: { filename: LONG } },
  ]);
  // Applied captures have no menu: nothing to archive or delete there.
  await expect(list.getByRole("button", { name: /More actions/ })).toHaveCount(0);
});

test("a capture from the bottom bar shows on top with Hand off and Open", async ({ page }) => {
  const FRESH = { ...WORST_CAPTURE, filename: "2026-10-29-why-rag-fails.md" };
  let listed = 0;
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem("xkg-new-layout", "1"));
  await page.route("**/api/apply-stats", (r) => r.fulfill({ json: { weeks: WEEKS } }));
  await page.route("**/api/captures", (r) => {
    listed++;
    const fresh = { date: "2026-10-24", slug: "rag", filename: FRESH.filename, status: "inbox", summary: "RAG", tags: [], type: "blog", progress: null };
    return r.fulfill({ json: { captures: listed > 1 ? [fresh, ...CAPTURES] : CAPTURES } });
  });
  await page.route("**/api/capture", (r) => r.fulfill({ json: FRESH }));
  await page.goto("/");
  await expect(page.getByTestId("capture-list").getByRole("listitem")).toHaveCount(3);
  await page.getByRole("textbox", { name: "Content to capture" }).fill("https://example.com/post");
  await page.getByRole("button", { name: "Capture" }).tap();

  const card = page.getByTestId("just-captured");
  await expect(card.getByRole("status")).toHaveText("Just captured · Podcast episode transcript");
  await expect(card.getByRole("heading", { name: /Why RAG pipelines fail/ })).toBeVisible();
  await expect(card.getByText("Strong fit")).toBeVisible();
  await expect(card.getByRole("button", { name: "Hand off to your coding agent" })).toBeVisible();
  await expect(card.getByRole("link", { name: "Open" })).toHaveAttribute("href", `/knowledge/${encodeURIComponent(FRESH.filename.replace(/\.md$/, ""))}`);
  await expect(page.getByRole("textbox", { name: "Content to capture" })).toHaveValue("");
  // The list refreshed, and the fresh capture isn't listed twice.
  await expect.poll(() => listed).toBe(2);
  await expect(page.getByTestId("capture-list").getByRole("listitem")).toHaveCount(3);
});

// Regression: Codex review on PR #219 — the second capture kept the first one's handoff state
test("a second capture gets its own Hand off, not the first one's", async ({ page }) => {
  const first = { ...WORST_CAPTURE, filename: "2026-10-29-first.md", handoff: { repo: WORST_CAPTURE.where.repo, since: "2026-10-29" } };
  const second = { ...WORST_CAPTURE, filename: "2026-10-29-second.md" };
  const answers = [first, second];
  await page.route("**/api/capture", (r) => r.fulfill({ json: answers.shift() }));
  await open(page);
  const box = page.getByRole("textbox", { name: "Content to capture" });
  const card = page.getByTestId("just-captured");
  await box.fill("one");
  await page.getByRole("button", { name: "Capture" }).tap();
  await expect(card.getByTestId("handoff-chip")).toHaveText("Sent");
  await box.fill("two");
  await page.getByRole("button", { name: "Capture" }).tap();
  await expect(card.getByRole("link", { name: "Open" })).toHaveAttribute("href", "/knowledge/2026-10-29-second");
  await expect(card.getByRole("button", { name: "Hand off to your coding agent" })).toBeVisible();
  await expect(card.getByTestId("handoff-chip")).toHaveCount(0);
});

test("a failed capture says why and keeps what was pasted", async ({ page }) => {
  await page.route("**/api/capture", (r) => r.fulfill({ status: 500, json: { error: "Model unavailable" } }));
  await open(page);
  await page.getByRole("textbox", { name: "Content to capture" }).fill("some notes");
  await page.getByRole("button", { name: "Capture" }).tap();
  await expect(page.getByText("Model unavailable")).toHaveAttribute("role", "alert");
  await expect(page.getByRole("textbox", { name: "Content to capture" })).toHaveValue("some notes");
});

test("the new home offers Add lines for older captures", async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route("**/api/captures/use-it-when", async (r) => {
    const body = r.request().postDataJSON() as { estimate?: boolean };
    if (body.estimate) return r.fulfill({ json: { captures: 7, usd: 0.012, reasoning: false, scope: "7:o/r" } });
    bodies.push(body);
    return r.fulfill({ json: { written: 6, skipped: 1, none: 0, failed: 0, next: null, total: 7 } });
  });
  await open(page);
  const card = page.getByRole("region", { name: "Use it when lines" });
  await expect(card.getByText("About $0.01 on your AI key.", { exact: false })).toBeVisible();
  await card.getByRole("button", { name: "Add lines" }).tap();
  await expect(card.getByRole("status")).toHaveText("Done. 6 lines added.");
  expect(bodies).toEqual([{}]);
});

test("nothing scrolls sideways at 320 px with worst-case rows", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("capture-list").getByRole("listitem")).toHaveCount(3);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
  await expect(page.getByRole("textbox", { name: "Content to capture" })).toBeInViewport();
});
