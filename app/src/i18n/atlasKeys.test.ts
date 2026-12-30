import { describe, expect, it } from "vitest";
import { buildResources } from "./resources";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources();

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

const cn = flatten((zhCN as unknown as { atlas: Dict }).atlas);
const enAll = flatten((en as unknown as { atlas: Dict }).atlas);
const tw = flatten((zhTW as unknown as { atlas: Dict }).atlas);
const ph = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

describe("atlas locale strings", () => {
  it("en and zh-TW have the exact same key set as zh-CN", () => {
    expect(Object.keys(enAll).sort()).toEqual(Object.keys(cn).sort());
    expect(Object.keys(tw).sort()).toEqual(Object.keys(cn).sort());
  });

  for (const [name, m] of [["en", enAll], ["zh-TW", tw]] as const) {
    it(`${name}: non-empty values and matching placeholders`, () => {
      for (const [k, v] of Object.entries(m)) {
        expect(v.trim(), `${name} ${k} empty`).not.toBe("");
        expect(ph(v), `${name} ${k} placeholders`).toEqual(ph(cn[k]));
      }
    });
  }
});
