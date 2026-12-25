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

const cn = flatten((zhCN as unknown as { stats: Dict }).stats);
const enAll = flatten((en as unknown as { stats: Dict }).stats);
const tw = flatten((zhTW as unknown as { stats: Dict }).stats);
const CJK = /[㐀-鿿]/;
// Strings that are legitimately written the same in Simplified and Traditional.
const SAME_IN_TW = new Set([
  "removeRoot", "cancel", "overview.photos", "unknownRegion", "life.sortFamily", "life.sortRarity",
  "time.year", "time.lifeNew", "region.lifeNew", "detail.back", "detail.first", "detail.last",
  "detail.photos", "detail.cancel", "detail.recordReject", "new.yes", "new.reject", "new.alt", "dayCount_other", "new.first",
]);
const ph = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

// English may spell a count string as `<key>_one` + `<key>_other` even where
// zh-CN has a single form; fold those back onto the zh-CN key set.
function foldEn(m: Record<string, string>): Set<string> {
  const keys = new Set(Object.keys(m));
  const out = new Set<string>();
  for (const k of keys) {
    if (k.endsWith("_one")) continue;
    if (k.endsWith("_other")) {
      const base = k.slice(0, -6);
      out.add(k in cn || !(base in cn) ? k : base);
    } else out.add(k);
  }
  return out;
}

describe("stats locale strings", () => {
  it("en has the same key set as zh-CN (plural _one allowed)", () => {
    expect([...foldEn(enAll)].sort()).toEqual(Object.keys(cn).sort());
  });
  it("zh-TW has the same key set as zh-CN", () => {
    expect(Object.keys(tw).sort()).toEqual(Object.keys(cn).sort());
  });
  for (const [name, m] of [["en", enAll], ["zh-TW", tw]] as const) {
    it(`${name}: no empty values, same placeholders, translated`, () => {
      for (const [k, v] of Object.entries(m)) {
        expect(v.trim(), `${name} ${k} empty`).not.toBe("");
        const baseKey = k.replace(/_one$/, "_other");
        const zh = cn[k] ?? cn[baseKey] ?? cn[k.replace(/_(one|other)$/, "")];
        expect(zh, `${name} ${k} has no zh-CN counterpart`).toBeDefined();
        expect(ph(v), `${name} ${k} placeholders`).toEqual(ph(zh));
        if (name === "zh-TW" && SAME_IN_TW.has(k)) continue;
        if (CJK.test(zh)) expect(v, `${name} ${k} untranslated`).not.toBe(zh);
      }
    });
  }
});
