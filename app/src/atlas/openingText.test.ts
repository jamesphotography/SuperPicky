import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";
import { buildResources } from "../i18n/resources";
import type { Opening } from "./atlasApi";
import { totalsText } from "./openingText";

const resources = Object.fromEntries(Object.entries(buildResources()).map(([lng, translation]) => [lng, { translation }]));
const opening = (n: number) => ({ artworks: n, records: n, places: n, families: n, photos: [] }) as unknown as Opening;

describe("totalsText", () => {
  it("writes one of each in the singular", async () => {
    const i18n = createInstance();
    await i18n.init({ lng: "en", resources, interpolation: { escapeValue: false } });
    const text = (n: number, lng: string) => totalsText(opening(n), 1, 1, i18n.getFixedT(lng));
    expect(text(1, "en")).toBe("1 artwork · 1 record · 1 place · 1 family");
    expect(text(2, "en")).toBe("2 artworks · 2 records · 2 places · 2 families");
    expect(text(1, "zh-CN")).toBe("1 张成片 · 1 张记录 · 1 个地区 · 1 科");
  });
});
