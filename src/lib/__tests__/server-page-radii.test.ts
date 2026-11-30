import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// XKG-240: the server-rendered sign-in pages use the web app's corner scale:
// 8px for notes and code, 12px for buttons and fields, 16px for cards.
const SCALE = new Set(["8px", "12px", "16px"]);
const PAGES = ["src/app/api/cli-login/approve/route.ts", "src/app/api/oauth/authorize/route.ts"];

describe("server-rendered sign-in pages", () => {
  for (const page of PAGES) {
    it(`${page} keeps corners on the app's scale`, () => {
      const source = readFileSync(join(process.cwd(), page), "utf8");
      const radii = [...source.matchAll(/border-radius:\s*([^;"]+)/g)].map((m) => m[1].trim());
      expect(radii.length).toBeGreaterThan(0);
      expect(radii.filter((r) => !SCALE.has(r))).toEqual([]);
    });
  }
});
