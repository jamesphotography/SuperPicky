import { describe, expect, it } from "vitest";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";

// Read straight from disk: the Tailwind plugin would transform a ?raw import.
const styles: string = readFileSync(new URL("./styles.css", import.meta.url), "utf8");

/** Keeps the UI on the shared tokens: font tokens, ICON sizes, semantic colours. */

const raw = (m: Record<string, unknown>) => m as Record<string, string>;
const sources = raw(import.meta.glob("./**/*.tsx", { query: "?raw", import: "default", eager: true }));
const files = Object.keys(sources).filter((f) => !f.endsWith(".test.tsx"));

const RULES: { name: string; re: RegExp }[] = [
  { name: "hand-written text-[Npx] (use a text-* token)", re: /text-\[\d+px\]/ },
  { name: "numeric icon size={N} (use ICON.*)", re: /\bsize=\{\d/ },
  {
    name: "raw Tailwind palette colour (use warning/success/info/danger or theme tokens)",
    re: /\b(text|bg|border|ring|fill|stroke|from|to)-(amber|emerald|sky|red|orange|green|yellow|blue|rose|lime|teal|cyan|indigo|violet|purple|pink|slate|gray|zinc|neutral|stone)-\d/,
  },
  { name: "hex colour (use a CSS variable)", re: /#[0-9a-fA-F]{3,8}\b/ },
  // Layout sizes in a class must scale with the interface size: use rem.
  // Allowed: corner radii, and the title bar's inset for the macOS window
  // buttons (pl-[78px]), which the OS draws at a fixed size.
  {
    name: "px inside an arbitrary Tailwind value (use rem)",
    re: /(?<![\w-])(?!rounded-|pl-\[78px\])[\w-]+-\[[^\]\s]*\d+px[^\]\s]*\]/,
  },
];

describe("style guard", () => {
  for (const rule of RULES) {
    it(`no ${rule.name}`, () => {
      const hits: string[] = [];
      for (const f of files) {
        const lines = sources[f].split("\n");
        lines.forEach((line: string, i: number) => {
          if (rule.re.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`);
        });
      }
      expect(hits).toEqual([]);
    });
  }

  // 各处的 px-* 会盖掉基础样式的右内边距，箭头就压在文字上。
  // px-* on a select would override the base padding and put the arrow over the text.
  it("a select always keeps room for its arrow", () => {
    const rule = /\n {2}select \{([\s\S]*?)\n {2}\}/.exec(styles)?.[1] ?? "";
    expect(rule).toMatch(/padding-right: [\d.]+rem !important;/);
  });

  it("@theme font sizes are all rem", () => {
    const theme = /@theme\s*\{([\s\S]*?)\n\}/.exec(styles)?.[1] ?? "";
    const sizes = [...theme.matchAll(/--text-[\w-]+:\s*([^;]+);/g)].map((m) => m[1].trim());
    expect(sizes.length).toBeGreaterThan(0);
    for (const s of sizes) expect(s).toMatch(/rem$/);
  });
});
