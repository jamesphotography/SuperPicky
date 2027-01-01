import { describe, expect, it } from "vitest";
import type { EngineSettingSection } from "./api";
import { conditionHolds, encodeValue, pageSections, snapToStep, valuesOf } from "./engineSettings";

const sections: EngineSettingSection[] = [
  {
    page: "advanced", id: "rating", title: "Rating", order: 4, collapsed: false,
    fields: [
      { key: "rating_algorithm", type: "enum", value: "v2", default: "v2", label: "Algorithm" },
      { key: "rating_quota3", type: "int", value: 30, default: 30, label: "3", visible_when: { key: "rating_algorithm", equals: "v2" } },
      { key: "rating_sharpness", type: "int", value: 380, default: 380, label: "S", visible_when: { key: "rating_algorithm", equals: "v1" } },
      { key: "future", type: "color", value: "#fff", default: "#fff", label: "F" },
    ],
  },
  {
    page: "common", id: "culling", title: "Culling", order: 1, collapsed: false,
    fields: [{ key: "flight_check", type: "bool", value: true, default: false, label: "Flight" }],
  },
  {
    page: "common", id: "empty", title: "Empty", order: 0, collapsed: false,
    fields: [{ key: "x", type: "color", value: 1, default: 1, label: "X" }],
  },
];

describe("engine settings rendering rules", () => {
  it("collects values and evaluates conditions", () => {
    const v = valuesOf(sections);
    expect(v.rating_algorithm).toBe("v2");
    expect(conditionHolds(undefined, v)).toBe(true);
    expect(conditionHolds({ key: "rating_algorithm", equals: "v1" }, v)).toBe(false);
    expect(conditionHolds({ key: "rating_algorithm", in: ["v1", "v2"] }, v)).toBe(true);
  });

  it("keeps visible renderable fields of one page, ordered, dropping empty sections", () => {
    const v = valuesOf(sections);
    expect(pageSections(sections, "advanced", v)[0].fields.map((f) => f.key)).toEqual(["rating_algorithm", "rating_quota3"]);
    expect(pageSections(sections, "common", v).map((s) => s.id)).toEqual(["culling"]);
  });

  it("encodes values for config set", () => {
    expect(encodeValue({ type: "enum" }, "v2")).toBe("v2");
    expect(encodeValue({ type: "bool" }, false)).toBe("false");
    expect(encodeValue({ type: "float" }, 4.8)).toBe("4.8");
    expect(encodeValue({ type: "string_list" }, ["canon", "dng"])).toBe('["canon","dng"]');
    expect(encodeValue({ type: "country_region" }, { country: "CA", region: null })).toBe('{"country":"CA","region":null}');
    expect(encodeValue({ type: "country_region" }, null)).toBe("null");
  });

  it("snaps slider values to the step", () => {
    expect(snapToStep(4.8000000001, { type: "float", min: 0, step: 0.1 })).toBe(4.8);
    expect(snapToStep(523, { type: "int", min: 300, step: 10 })).toBe(520);
    expect(snapToStep(0.505, { type: "float", min: 0.3, step: 0.01 })).toBe(0.51);
  });
});
