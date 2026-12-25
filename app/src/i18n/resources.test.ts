import { describe, expect, it } from "vitest";
import { buildResources, SHARED_TEXTS, CULLING_TEXTS } from "./resources";

/** 所有叶子键的完整路径 / Full path of every leaf key. */
function keys(node: object, prefix = ""): string[] {
  return Object.entries(node).flatMap(([k, v]) =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
  );
}

/** 英文分单复数，中文只有一种 / English has a separate singular, Chinese does not. */
const withoutPlural = (all: string[]) => [...new Set(all.map((k) => k.replace(/_(one|other)$/, "")))].sort();

const LANGS = ["en", "zh-CN", "zh-TW"] as const;

describe("texts split into shared and culling files", () => {
  it.each(LANGS)("%s: SuperPicky gets both files, groups merged key by key", (lang) => {
    const all = keys(buildResources("superpicky")[lang]).sort();
    expect(all).toEqual([...keys(SHARED_TEXTS[lang]), ...keys(CULLING_TEXTS[lang])].sort());
  });

  it("the three languages have the same keys in each file", () => {
    for (const texts of [SHARED_TEXTS, CULLING_TEXTS]) {
      const [en, zhCN, zhTW] = LANGS.map((l) => withoutPlural(keys(texts[l])));
      expect(zhCN).toEqual(en);
      expect(zhTW).toEqual(en);
    }
  });

  it("no key is written in both files", () => {
    for (const lang of LANGS) {
      const shared = new Set(keys(SHARED_TEXTS[lang]));
      expect(keys(CULLING_TEXTS[lang]).filter((k) => shared.has(k))).toEqual([]);
    }
  });

  it("the viewer gets the shared texts only", () => {
    expect(buildResources("viewer").en).toEqual(SHARED_TEXTS.en);
    expect(buildResources("viewer").en).not.toHaveProperty("spRun.gridBtn");
  });
});
