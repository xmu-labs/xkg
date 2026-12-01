import { test, expect, signIn, setTheme } from "./fixtures";
import type { Page } from "@playwright/test";

// XKG-95: Why and Impact for each suggested file, on the user's own model,
// shown in the Matched step of a capture's trail (XKG-248: the only layout).

const NAME = "2026-10-24-why-rag-fails";
const REPO = "aleksandra-wisniewska-kowalczyk-0123456/xkg-knowledge-retrieval-augmented-generation-evaluation-harness";
const FILES = [
  {
    path: "packages/retrieval-augmented-generation-evaluation-harness/src/pipelines/production/retrievalRecallAtKEvaluator.ts",
    why: "`retrievalRecallAtKEvaluatorWithSemanticChunkBoundaries` measures recall before prompts are tuned",
  },
  { path: "src/lib/rerank.ts" },
] as Array<{ path: string; why?: string; impact?: string; legacy?: boolean }>;
const DETAIL = {
  filename: `${NAME}.md`, status: "inbox", title: "Why RAG pipelines fail in production", date: "2026-10-24", type: "blog",
  tags: ["llm"], url: null, lowConfidence: false, useItWhen: null,
  coreIdea: "Most failures come from retrieval, not generation.", takeaways: [], quotes: [],
  advice: "Measure retrieval before tuning prompts.",
  where: { fit: "Strong fit", repo: REPO, files: FILES, also: [{ repo: "northwind/web", fit: "Possible fit" }], note: "" },
  evidence: [], applications: [], links: [], handoffs: [], fileUrl: `https://github.com/o/k/blob/main/inbox/${NAME}.md`,
};
const EXPLAINED = { files: FILES.map((f, i) => ({ path: f.path, why: `Why line ${i}`, impact: `Impact line ${i}` })) };

async function open(page: Page, where: Record<string, unknown> | null = DETAIL.where) {
  await signIn(page);
  await page.route("**/api/captures/read?*", (r) => r.fulfill({ json: { capture: { ...DETAIL, where } } }));
  await page.goto(`/knowledge/${NAME}`);
  const matched = page.getByTestId("trail").locator(":scope > li").nth(1);
  await expect(matched).toContainText("Matched");
  return matched;
}

const possible = { ...DETAIL.where, fit: "Possible fit" };

test("a Strong fit asks for Why and Impact by itself and shows them per file", async ({ page }) => {
  const bodies: unknown[] = [];
  await page.route("**/api/captures/explain", (r) => {
    bodies.push(r.request().postDataJSON());
    return r.fulfill({ json: EXPLAINED });
  });
  const step = await open(page);
  await expect(step.getByText("Impact line 1")).toBeVisible();
  await expect(step.getByText("Why line 0")).toBeVisible();
  await expect(step.getByText("Why:", { exact: true }).first()).toBeVisible();
  await expect(step.getByText("Impact:", { exact: true }).first()).toBeVisible();
  await expect(step).not.toContainText("After:");
  await expect(step.getByRole("button", { name: "Why and how" })).toHaveCount(0);
  expect(bodies).toEqual([{ name: DETAIL.filename }]);
});

// XKG-185: file names read as code: monospace on a chip background, also bare names in Why and Impact.
for (const theme of ["dark", "light"] as const) {
  test(`file names show as code chips, in the path and inside Why and Impact (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    const files = FILES.map((f, i) => ({ path: f.path, why: `Implements suggest.ts logic ${i}`, impact: `Routing in packages/llm/src/policy.ts changes ${i}` }));
    await page.route("**/api/captures/explain", (r) => r.fulfill({ json: { files } }));
    const step = await open(page);
    await expect(step.getByText("Implements", { exact: false }).first()).toBeVisible();
    for (const name of [FILES[0]!.path, "suggest.ts", "packages/llm/src/policy.ts"]) {
      const chip = step.locator("code", { hasText: name }).first();
      await expect(chip).toBeVisible();
      const [font, chipBg, pageBg, fg] = await chip.evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.fontFamily, s.backgroundColor, getComputedStyle(document.body).backgroundColor, s.color];
      });
      expect(font).toMatch(/mono/i);
      expect(chipBg).not.toBe("rgba(0, 0, 0, 0)");
      // The chip is a see-through tint: measure the color it shows over the page.
      const [r, g, b, a = 1] = chipBg!.match(/[\d.]+/g)!.map(Number);
      const under = pageBg!.match(/[\d.]+/g)!.map(Number);
      const shown = `rgb(${[r, g, b].map((v, i) => v! * a + under[i]! * (1 - a)).join(", ")})`;
      expect(contrast(fg!, shown)).toBeGreaterThanOrEqual(4.5);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test("a Possible fit asks only when you tap Why and how", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/captures/explain", (r) => {
    calls++;
    return r.fulfill({ json: EXPLAINED });
  });
  const step = await open(page, possible);
  const button = step.getByRole("button", { name: "Why and how" });
  await expect(button).toBeVisible();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(calls).toBe(0);
  await button.tap();
  await expect(step.getByText("Impact line 0")).toBeVisible();
  await expect(button).toHaveCount(0);
  expect(calls).toBe(1);
});

test("a failed Why and how says so and can be tried again", async ({ page }) => {
  let fail = true;
  await page.route("**/api/captures/explain", (r) =>
    fail ? r.fulfill({ status: 502, json: { error: "Couldn't explain these files. Try again." } }) : r.fulfill({ json: EXPLAINED }),
  );
  const step = await open(page);
  await expect(step.getByText("Couldn't explain these files.")).toBeVisible();
  // The files stay readable.
  for (const f of FILES) await expect(step.getByText(f.path)).toBeVisible();
  fail = false;
  await step.getByRole("button", { name: "Try again" }).tap();
  await expect(step.getByText("Impact line 0")).toBeVisible();
  await expect(step.getByText("Couldn't explain these files.")).toHaveCount(0);
});

test("files that already have Impact are not asked about again", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/captures/explain", (r) => {
    calls++;
    return r.fulfill({ json: EXPLAINED });
  });
  const step = await open(page, { ...DETAIL.where, files: EXPLAINED.files });
  await expect(step.getByText("Impact line 1")).toBeVisible();
  await expect(step.getByRole("button", { name: "Why and how" })).toHaveCount(0);
  expect(calls).toBe(0);
});

test("a Strong fit waits while its match is still being saved", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/captures/explain", (r) =>
    ++calls < 3 ? r.fulfill({ status: 409, json: { error: "This capture's match is still being saved." } }) : r.fulfill({ json: EXPLAINED }),
  );
  const step = await open(page);
  await expect(step.getByText("Impact line 1")).toBeVisible({ timeout: 10_000 });
  await expect(step.getByText("Couldn't explain these files.")).toHaveCount(0);
  expect(calls).toBe(3);
});

test("after a partial answer, Why and how asks again for the rest", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/captures/explain", (r) =>
    ++calls === 1 ? r.fulfill({ json: { files: EXPLAINED.files.slice(0, 1) } }) : r.fulfill({ json: EXPLAINED }),
  );
  const step = await open(page);
  await expect(step.getByText("Impact line 0")).toBeVisible();
  await step.getByRole("button", { name: "Why and how" }).tap();
  await expect(step.getByText("Impact line 1")).toBeVisible();
  expect(calls).toBe(2);
});

test("old After lines are rewritten once by themselves, even on a Possible fit", async ({ page }) => {
  let calls = 0;
  await page.route("**/api/captures/explain", (r) => {
    calls++;
    return r.fulfill({ json: EXPLAINED });
  });
  const legacy = { ...possible, files: FILES.map((f, i) => ({ path: f.path, why: `Why line ${i}`, impact: `Old edit ${i}`, legacy: true })) };
  const step = await open(page, legacy);
  await expect(step.getByText("Impact line 0")).toBeVisible();
  await expect(step.getByText("Old edit 0")).toHaveCount(0);
  await expect(step.getByRole("button", { name: "Why and how" })).toHaveCount(0);
  expect(calls).toBe(1);
});

function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => {
      const x = Number(v) / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
