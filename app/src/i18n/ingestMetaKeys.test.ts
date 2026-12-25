import { describe, expect, it } from "vitest";
import { buildResources } from "./resources";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources("superpicky");

type Dict = { [k: string]: string | Dict };

function flatten(o: Dict, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[p] = v;
    else Object.assign(out, flatten(v, p));
  }
  return out;
}
const pick = (d: unknown) => flatten((d as { ingest: { meta: Dict } }).ingest.meta);
const cn = pick(zhCN);
const enM = pick(en);
const tw = pick(zhTW);
const ph = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

describe("ingest.meta locale strings", () => {
  it("has keys", () => expect(Object.keys(cn).length).toBeGreaterThan(20));
  it("en and zh-TW have the same keys as zh-CN", () => {
    expect(Object.keys(enM).sort()).toEqual(Object.keys(cn).sort());
    expect(Object.keys(tw).sort()).toEqual(Object.keys(cn).sort());
  });
  for (const [name, m] of [["en", enM], ["zh-TW", tw]] as const) {
    it(`${name}: non-empty, same placeholders`, () => {
      for (const [k, v] of Object.entries(m)) {
        expect(v.trim(), `${name} ${k}`).not.toBe("");
        expect(ph(v), `${name} ${k}`).toEqual(ph(cn[k]));
      }
    });
  }
});
