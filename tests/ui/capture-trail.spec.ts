import { test, expect, signIn } from "./fixtures";
import type { Page } from "@playwright/test";

// The new layout's capture page (XKG-245): the capture's trail from learned
// to applied, with the rest of the file folded below. Off = today's page.

const LONG_URL = "https://northwind-industries-holdings.example.com/blog/2026/10/retrieval-augmented-generation-evaluation-harness-open-source-release";
const NAME = "2026-11-30-why-rag-fails";
const DETAIL = {
  filename: `${NAME}.md`, status: "inbox", title: `Why RAG pipelines fail in production ${LONG_URL}`, date: "2026-11-30", type: "blog",
  tags: ["llm"], url: LONG_URL, lowConfidence: false, useItWhen: "Use it when search answers look wrong.",
  coreIdea: "Most failures come from retrieval, not generation.",
  takeaways: ["Measure recall@k before tuning prompts.", "<script>window.pwned = true</script>"], quotes: [],
  advice: null,
  where: {
    fit: "Strong fit", repo: "northwind/retrieval-augmented-generation-evaluation-harness",
    files: [{ path: "packages/retrieval-augmented-generation-evaluation-harness/src/pipelines/production/retrievalRecallAtKEvaluator.ts", why: "measures `recallAtK`", impact: "recall is checked before prompts" }],
    also: [{ repo: "northwind/web", fit: "Possible fit" }], note: "",
  },
  evidence: [{ label: "Core idea", quotes: ["Retrieval failed first. (s3)"] }],
  applications: [], links: [], handoffs: [{ repo: "northwind/retrieval-augmented-generation-evaluation-harness", status: "pending", since: "2026-11-30" }],
  fileUrl: `https://github.com/o/k/blob/main/inbox/${NAME}.md`,
};

async function open(page: Page, capture: Record<string, unknown> = DETAIL, { on = true } = {}) {
  await signIn(page);
  if (on) await page.addInitScript(() => localStorage.setItem("xkg-new-layout", "1"));
  await page.route("**/api/captures/read?*", (r) => r.fulfill({ json: { capture } }));
  await page.route("**/api/captures", (r) => r.fulfill({ json: { captures: [] } }));
  await page.route("**/api/apply-stats", (r) => r.fulfill({ json: { weeks: [] } }));
  await page.goto(`/knowledge/${NAME}`);
}

test("opening a capture shows its trail: captured, matched, handed off, applied", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Why RAG pipelines fail");
  await expect(page.getByText("Use it when search answers look wrong.")).toBeVisible();
  const steps = page.getByTestId("trail").locator(":scope > li");
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(0)).toHaveAttribute("data-state", "done");
  await expect(steps.nth(0)).toContainText("Captured · Nov 30");
  await expect(steps.nth(0)).toContainText("Most failures come from retrieval");
  await expect(steps.nth(1)).toContainText("Matched · Strong fit in northwind/retrieval-augmented-generation-evaluation-harness");
  await expect(steps.nth(1)).toContainText("recall is checked before prompts");
  await expect(steps.nth(1)).toContainText("Also fits: northwind/web (Possible fit)");
  await expect(steps.nth(2)).toHaveAttribute("data-state", "current");
  await expect(steps.nth(2)).toContainText("Sent to your coding agent on Nov 30");
  await expect(steps.nth(3)).toHaveAttribute("data-state", "todo");
  await expect(steps.nth(3)).toContainText("Shows the commit once your coding agent uses it.");
  // The old cards are gone; takeaways and evidence are folded.
  await expect(page.getByTestId("apply-it")).toHaveCount(0);
  await expect(page.getByText("Measure recall@k before tuning prompts.")).toBeHidden();
  await page.getByText("2 takeaways").tap();
  await expect(page.getByText("Measure recall@k before tuning prompts.")).toBeVisible();
  await expect(page.getByText("<script>window.pwned = true</script>")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { pwned?: boolean }).pwned)).toBeUndefined();
  // Back goes to the home, which is the captures list in the new layout.
  await expect(page.getByRole("link", { name: "← Your knowledge" })).toHaveAttribute("href", "/");
});

test("an applied capture shows its commit and closes the trail", async ({ page }) => {
  await open(page, { ...DETAIL, status: "applied", handoffs: [{ ...DETAIL.handoffs[0], status: "applied" }],
    applications: [{ date: "2026-12-01", commit: "3f9a2c1d4e5f", target: "src/lib/search.ts", note: null, outcome: "worked" }] });
  const steps = page.getByTestId("trail").locator(":scope > li");
  await expect(steps.nth(2)).toHaveAttribute("data-state", "done");
  await expect(steps.nth(3)).toHaveAttribute("data-state", "done");
  await expect(steps.nth(3)).toContainText("Applied · Dec 1");
  await expect(steps.nth(3)).toContainText("commit 3f9a2c1 · src/lib/search.ts · worked");
});

test("a capture not handed off yet offers Hand off in the trail", async ({ page }) => {
  const sent: unknown[] = [];
  await page.route("**/api/handoffs", (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ json: { status: "pending" } }); });
  await open(page, { ...DETAIL, handoffs: [] });
  const handed = page.getByTestId("trail").locator(":scope > li").nth(2);
  await expect(handed).toHaveAttribute("data-state", "todo");
  await handed.getByRole("button", { name: "Hand off to your coding agent" }).tap();
  await expect(handed).toContainText("Sent to your coding agent");
  expect(sent).toEqual([{ filename: `inbox/${NAME}.md`, repo: DETAIL.where.repo }]);
});

test("with nothing matched, the trail says so", async ({ page }) => {
  await open(page, { ...DETAIL, where: { fit: "No clear fit", repo: null, files: [], also: [], note: "" }, handoffs: [] });
  const steps = page.getByTestId("trail").locator(":scope > li");
  await expect(steps.nth(1)).toContainText("Matched · No clear fit");
  await expect(steps.nth(1)).toContainText("Nothing in your code repos fits it yet.");
  await expect(page.getByRole("button", { name: "Hand off to your coding agent" })).toHaveCount(0);
});

// Regression: Codex review on PR #220 — the advice was lost when nothing matched
test("with nothing matched, the capture's advice still shows", async ({ page }) => {
  await open(page, { ...DETAIL, advice: "Add a recall check to the eval suite.", where: null, handoffs: [] });
  await expect(page.getByTestId("trail").locator(":scope > li").nth(1)).toContainText("Add a recall check to the eval suite.");
});

// Regression: Codex review on PR #220 — the card showed the main repo while the step showed another repo's handoff
test("the handoff card shows the repo the trail step is about", async ({ page }) => {
  await open(page, { ...DETAIL, handoffs: [{ repo: "northwind/web", status: "pending", since: "2026-11-29" }] });
  const handed = page.getByTestId("trail").locator(":scope > li").nth(2);
  await expect(handed).toHaveAttribute("data-state", "current");
  await expect(handed.getByTestId("handoff-chip")).toHaveText("Sent");
  await expect(handed.getByRole("combobox", { name: "Repo to hand off to" })).toHaveValue("northwind/web");
});

// Regression: Codex review on PR #220 — applying by hand removed Hand off
test("a capture applied without a handoff can still be handed off", async ({ page }) => {
  await open(page, { ...DETAIL, status: "applied", handoffs: [],
    applications: [{ date: "2026-12-01", commit: "3f9a2c1d4e5f", target: null, note: null, outcome: null }] });
  const handed = page.getByTestId("trail").locator(":scope > li").nth(2);
  await expect(handed).toHaveAttribute("data-state", "skipped");
  await expect(handed).toContainText("Applied without a handoff.");
  await expect(handed.getByRole("button", { name: "Hand off to your coding agent" })).toBeVisible();
});

test("archive from the trail page goes back home", async ({ page }) => {
  await page.route("**/api/captures/archive", (r) => r.fulfill({ json: { ok: true } }));
  await open(page);
  await page.getByRole("button", { name: "Archive" }).tap();
  await expect(page).toHaveURL(/\/$/);
});

test("with the switch off, the capture page is today's", async ({ page }) => {
  await open(page, DETAIL, { on: false });
  await expect(page.getByTestId("apply-it")).toBeVisible();
  await expect(page.getByTestId("trail")).toHaveCount(0);
});

test("the trail doesn't scroll sideways at 320 px", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("trail")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
