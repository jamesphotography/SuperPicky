import { describe, expect, it } from "vitest";
import type { DaySummary } from "../api";
import { initialDayPlaces, needsPlace, resolveDayPlace } from "./dayPlaces";

const day = (o: Partial<DaySummary>): DaySummary => ({
  date: "2026-12-08",
  photos: 10,
  missingGps: 0,
  unknownGps: 0,
  suggested: null,
  ...o,
});

describe("dayPlaces", () => {
  it("needsPlace is missingGps > 0", () => {
    expect(needsPlace(day({ missingGps: 0 }))).toBe(false);
    expect(needsPlace(day({ missingGps: 3 }))).toBe(true);
  });
  it("omits days with no missing GPS", () => {
    expect(initialDayPlaces([day({ suggested: [1, 2] })])).toEqual({});
  });
  it("uses suggested when present, none otherwise", () => {
    const r = initialDayPlaces([
      day({ date: "2026-12-08", missingGps: 2, suggested: [-33.5, 151.2] }),
      day({ date: "2026-12-09", missingGps: 4 }),
    ]);
    expect(r).toEqual({
      "2026-12-08": { kind: "suggested", lat: -33.5, lon: 151.2 },
      "2026-12-09": { kind: "none" },
    });
  });
});

describe("resolveDayPlace", () => {
  const old = { id: "a", name: "Old", lat: 1, lon: 2 };
  const edited = { id: "a", name: "New", lat: 3, lon: 4 };
  it("uses the edited place", () => {
    expect(resolveDayPlace({ kind: "place", place: old }, [edited])).toEqual({ kind: "place", place: edited });
  });
  it("keeps the snapshot when deleted", () => {
    expect(resolveDayPlace({ kind: "place", place: old }, [])).toEqual({ kind: "place", place: old });
  });
  it("leaves none/suggested alone", () => {
    expect(resolveDayPlace({ kind: "none" }, [edited])).toEqual({ kind: "none" });
    const s = { kind: "suggested" as const, lat: 1, lon: 2 };
    expect(resolveDayPlace(s, [edited])).toEqual(s);
  });
});
