import { test, expect, signIn, WORST_CAPTURE } from "./fixtures";

// XKG-240: the same kind of element looks the same everywhere.

test("small uppercase labels keep their letter spacing on headings too", async ({ page }) => {
  await signIn(page);
  await page.route("**/api/captures", (r) => r.fulfill({ json: { captures: [] } }));
  await page.route("**/api/apply-stats", (r) => r.fulfill({ json: { weeks: [] } }));
  await page.route("**/api/captures/read?*", (r) => r.fulfill({ json: { capture: {
    filename: "2026-11-24-rag.md", status: "inbox", title: "RAG", date: "2026-11-24", type: "blog", tags: [], url: null, lowConfidence: false,
    coreIdea: "Retrieval first.", takeaways: ["Measure recall."], quotes: [], advice: "Add a recall check.", where: null,
    evidence: [], applications: [], fileUrl: null,
    links: [{ name: "2026-11-20-memory.md", slug: "memory", note: "Both are about context.", summary: "Keep memory small." }],
  } } }));
  await page.goto("/knowledge/2026-11-24-rag");
  const label = page.getByRole("heading", { name: "Links to memory" });
  await expect(label).toBeVisible();
  // The eyebrow utility sets 0.12em; at 11px that is 1.32px.
  expect(await label.evaluate((el) => getComputedStyle(el).letterSpacing)).toBe("1.32px");
});

test("the wordmark keeps its own tight letter spacing", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  const mark = page.getByRole("heading", { name: "xkg", level: 1 });
  const [spacing, size] = await mark.evaluate((el) => [getComputedStyle(el).letterSpacing, getComputedStyle(el).fontSize]);
  expect(parseFloat(spacing)).toBeCloseTo(-0.035 * parseFloat(size), 2);
});

test("Why and how and Hand off on a capture page share one shape", async ({ page }) => {
  await signIn(page);
  const where = { ...WORST_CAPTURE.where, fit: "Possible fit" };
  await page.route("**/api/captures/read?*", (r) => r.fulfill({ json: { capture: {
    filename: WORST_CAPTURE.filename, status: "inbox", title: "RAG", date: "2026-10-24", type: "blog", tags: [], url: null, lowConfidence: false,
    coreIdea: "Retrieval first.", takeaways: [], quotes: [], advice: null, where,
    evidence: [], applications: [], links: [], handoffs: [], fileUrl: null,
  } } }));
  await page.goto(`/knowledge/${WORST_CAPTURE.filename.replace(/\.md$/, "")}`);
  const trail = page.getByTestId("trail");
  const why = trail.getByRole("button", { name: "Why and how" });
  const handOff = trail.getByRole("button", { name: /Hand off/ });
  await expect(why).toBeVisible();
  await expect(handOff).toBeVisible();
  const look = (el: Element) => { const s = getComputedStyle(el); return [s.borderTopLeftRadius, s.borderTopColor].join(" "); };
  expect(await why.evaluate(look)).toBe(await handOff.evaluate(look));
});
