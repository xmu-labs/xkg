import { test, expect, signIn, openMenu, WORST_REPO } from "./fixtures";
import type { Page } from "@playwright/test";

// The new layout's menu (XKG-246): one home, Rules for your AI, and what used
// to hide deep in Settings (connect, code repos, spend) under "Your AI".

const CAPTURES = [
  { date: "2026-10-28", slug: "m", filename: "2026-10-28-m.md", status: "inbox", summary: "Memory goes into the prompt.", tags: ["llm", "memory"], type: "article", progress: null },
  { date: "2026-10-20", slug: "r", filename: "2026-10-20-r.md", status: "applied", summary: "Route by cost.", tags: ["llm"], type: "post", progress: null },
];

async function open(page: Page, path = "/") {
  await signIn(page);
  await page.addInitScript(() => localStorage.setItem("xkg-new-layout", "1"));
  await page.route("**/api/code-repos", (r) => r.fulfill({ json: { repos: [{ repo: "o/app" }, { repo: "o/web" }] } }));
  await page.route("**/api/spend", (r) => r.fulfill({ json: { month: { calls: 12, tokensIn: 1000, tokensOut: 200, costUsd: 1.84, unpricedCalls: 0 }, budgetUsd: null } }));
  await page.route("**/api/captures", (r) => r.fulfill({ json: { captures: CAPTURES } }));
  await page.route("**/api/apply-stats", (r) => r.fulfill({ json: { weeks: [] } }));
  await page.goto(path);
}

test("the menu lists the home, rules and Your AI, with counts", async ({ page }) => {
  await open(page);
  await openMenu(page);
  const menu = page.getByRole("dialog");
  await expect(menu.getByRole("link", { name: "Your knowledge" })).toHaveAttribute("aria-current", "page");
  await expect(menu.getByRole("link", { name: "Rules for your AI" })).toHaveAttribute("href", "/rules");
  await expect(menu.getByText("Your AI", { exact: true })).toBeVisible();
  await expect(menu.getByRole("button", { name: "Code repos 2" })).toBeVisible();
  await expect(menu.getByRole("button", { name: "AI spend about $1.84 this month" })).toBeVisible();
  await expect(menu.getByRole("link", { name: `${WORST_REPO} ↗` })).toHaveAttribute("href", `https://github.com/${WORST_REPO}`);
  // The old Capture link is gone: capture and your knowledge are one home now.
  await expect(menu.getByRole("link", { name: "Capture", exact: true })).toHaveCount(0);
});

test("Your AI rows open Settings at their section", async ({ page }) => {
  await open(page);
  await openMenu(page);
  await page.getByRole("dialog").getByRole("button", { name: /^Code repos/ }).tap();
  await expect(page.locator("#settings-code-repos")).toBeInViewport();
  await page.getByRole("button", { name: "Back to menu" }).tap();
  await page.getByRole("dialog").getByRole("button", { name: "Connect your AI" }).tap();
  await expect(page.locator("#settings-connect")).toBeInViewport();
});

test("Rules for your AI has its own page, with tags most used first", async ({ page }) => {
  await page.route("**/api/rules", (r) => r.fulfill({ json: { topic: "llm", rules: ["Keep memory small."] } }));
  await open(page);
  await openMenu(page);
  await page.getByRole("dialog").getByRole("link", { name: "Rules for your AI" }).tap();
  await expect(page).toHaveURL(/\/rules$/);
  await expect(page.getByRole("heading", { name: "Rules for your AI", level: 1 })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Tag" })).toHaveValue("llm");
  await page.getByRole("button", { name: "Make rules" }).tap();
  await expect(page.getByText("Keep memory small.")).toBeVisible();
  await expect(page.getByRole("link", { name: "← Your knowledge" })).toHaveAttribute("href", "/");
});

test("with the switch off, the menu is today's", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await openMenu(page);
  await expect(page.getByRole("dialog").getByRole("link", { name: "Capture", exact: true })).toBeVisible();
  await expect(page.getByRole("dialog").getByText("Your AI", { exact: true })).toHaveCount(0);
});
