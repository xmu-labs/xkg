import { test, expect, signIn, WORST_CAPTURE, WORST_ME, WORST_REPO, openSettings } from "./fixtures";

// Framing and copy (2026-10-24 review): say what xkg does, and show the next step.

const TAGLINE = "Learn it once. Your AI applies it.";
const FILE_URL = "https://github.com/ola/xkg-knowledge/blob/main/inbox/" + WORST_CAPTURE.filename;

test("the home says how it works, and its page description is the tagline", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await expect(page.getByText("Nothing saved yet. Paste a link, a doc or notes below, and xkg saves what's worth keeping.")).toBeVisible();
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", TAGLINE);
});

test("the capture screen has no helper line under the composer", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await expect(page.getByText(/Paste a link or a note|Paste anything you want your AI to know/)).toHaveCount(0);
  await expect(page.getByLabel("Content to capture")).toHaveAttribute("placeholder", /^Paste a link/);
});

test("login uses the same tagline", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText(TAGLINE, { exact: true })).toBeVisible();
});

test("a fresh capture says it was captured and opens its page", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/capture", (r) => r.fulfill({ json: { ...WORST_CAPTURE, fileUrl: FILE_URL } }));
  await page.goto("/");
  await page.getByLabel("Content to capture").fill("x");
  await page.getByRole("button", { name: "Capture", exact: true }).tap();
  const card = page.getByTestId("just-captured");
  await expect(card.getByRole("status")).toContainText("Just captured");
  await expect(card.getByRole("link", { name: "Open" })).toHaveAttribute("href", `/knowledge/${WORST_CAPTURE.filename.replace(/\.md$/, "")}`);
});

test("a failed capture says what failed and what to do", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/capture", (r) => r.fulfill({ status: 503, body: "upstream down" }));
  await page.goto("/");
  await page.getByLabel("Content to capture").fill("x");
  await page.getByRole("button", { name: "Capture", exact: true }).tap();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("Couldn't capture that. Try again in a moment.");
});

test("a page xkg couldn't read says why, saves nothing and keeps the link (XKG-116)", async ({ page }) => {
  await signIn(page);
  const reason = "This site blocks automated readers, so xkg couldn't read the page. Nothing was saved. Paste the page's text instead.";
  await page.route("**/api/capture", (r) => r.fulfill({ status: 422, json: { error: reason } }));
  await page.goto("/");
  const input = page.getByLabel("Content to capture");
  await input.fill("https://example.com/register/webinar");
  await page.getByRole("button", { name: "Capture", exact: true }).tap();
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveText(reason);
  await expect(page.getByTestId("just-captured")).toHaveCount(0);
  await expect(input).toHaveValue("https://example.com/register/webinar");
});

test("Settings gives the connector URL for Claude and ChatGPT on the web", async ({ page, baseURL }) => {
  await signIn(page);
  await page.goto("/");
  await openSettings(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText(`${baseURL}/api/mcp`, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Copy URL" })).toBeVisible();
});

// protects: XKG-199, chat apps get one optional line to paste so the briefing starts in every chat; fails_when: the line shows as a required step, or the line, its Copy button or an app's place is missing; no_claim: each app obeys it
test("Settings offers one optional always-on line to paste into any chat app", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  await page.goto("/");
  await openSettings(page);
  const dialog = page.getByRole("dialog");
  const tip = dialog.getByText("Optional: brief me in every chat", { exact: true });
  await expect(tip).toBeVisible();
  await expect(dialog.getByText(/call the xkg briefing tool/)).toBeHidden();
  await tip.click();
  await expect(dialog.getByText(/call the xkg briefing tool/)).toBeVisible();
  for (const app of ["ChatGPT", "Grok", "Claude", "Gemini"]) await expect(dialog.getByText(`${app}:`, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Copy line" }).click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/call the xkg briefing tool/);
});

test("the Capture label doesn't animate on page load", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  const label = page.getByRole("button", { name: "Capture", exact: true }).locator("[data-label]");
  await expect(label).toHaveCSS("animation-name", "none");
});

test("with reduced motion Settings fades instead of sliding", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page);
  await page.goto("/");
  await openSettings(page);
  const panel = page.getByRole("dialog");
  await expect(panel).toBeVisible();
  const t = await panel.evaluate((el) => {
    const s = getComputedStyle(el);
    return { property: s.transitionProperty, duration: s.transitionDuration, transform: s.transform };
  });
  expect(t).toEqual({ property: "opacity", duration: "0.2s", transform: "none" });
});

test("Settings says where captures are stored and links to the repo", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await openSettings(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Captures are saved in", { exact: true })).toBeVisible();
  const link = dialog.getByRole("link", { name: WORST_REPO });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `https://github.com/${WORST_REPO}`);
});

test("Settings leaves out the repo row before onboarding", async ({ page }) => {
  await signIn(page, { ...WORST_ME, knowledgeRepo: null });
  await page.goto("/");
  await openSettings(page);
  await expect(page.getByRole("dialog").getByText("Captures are saved in")).toHaveCount(0);
});
