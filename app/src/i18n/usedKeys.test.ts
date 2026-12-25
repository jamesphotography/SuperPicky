import { describe, expect, it } from "vitest";
import { buildResources } from "./resources";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources("superpicky");

const sources = import.meta.glob("../**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function has(locale: unknown, key: string): boolean {
  const at = (k: string) =>
    k.split(".").reduce<unknown>((o, p) => (o && typeof o === "object" ? (o as Record<string, unknown>)[p] : undefined), locale);
  return [key, `${key}_other`].some((k) => typeof at(k) === "string" || Array.isArray(at(k)));
}

describe("translation keys", () => {
  const used = new Set<string>();
  for (const [path, text] of Object.entries(sources)) {
    if (path.includes(".test.")) continue;
    for (const m of text.matchAll(/\bt\(\s*["']([\w.]+)["']/g)) used.add(m[1]);
  }

  it.each([["en", en], ["zh-CN", zhCN], ["zh-TW", zhTW]] as const)("every key used in the code exists in %s", (_, locale) => {
    expect(used.size).toBeGreaterThan(500);
    expect([...used].filter((k) => !has(locale, k))).toEqual([]);
  });

  it("the help names the real shortcuts", () => {
    for (const l of [en, zhCN, zhTW]) {
      expect(l.tips.afPoint).toMatch(/\bA\b/);
      expect(l.tips.afPoint).not.toMatch(/\bF\b/);
      expect(l.help.featCompareDesc).toMatch(/2–6/);
      expect(l.help.featCompareDesc).not.toMatch(/\bF\b/);
      expect(l.help.featMetaDesc).toContain("⌘I");
      expect(l.help.featMetaDesc).not.toContain("⌘⇧E");
      expect(l.help.trackBrowseStep2).not.toMatch(/Space|空格|空白鍵/);
    }
  });
});
