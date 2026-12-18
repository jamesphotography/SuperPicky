import { describe, expect, it } from "vitest";
import { formatCoords, parseCoords } from "./coords";

describe("parseCoords", () => {
  it("parses decimal pairs", () => {
    expect(parseCoords("-25.90163, 139.35084")).toEqual({ lat: -25.90163, lon: 139.35084 });
    expect(parseCoords("-25.90163，139.35084")).toEqual({ lat: -25.90163, lon: 139.35084 });
    expect(parseCoords("  -25.90163 139.35084 ")).toEqual({ lat: -25.90163, lon: 139.35084 });
  });
  it("parses Google Maps urls", () => {
    expect(parseCoords("https://www.google.com/maps/@-25.9016,139.3508,15z")).toEqual({
      lat: -25.9016,
      lon: 139.3508,
    });
    expect(
      parseCoords("https://www.google.com/maps/place/X/@-25.9,139.3,17z/data=!3d-25.90163!4d139.35084"),
    ).toEqual({ lat: -25.90163, lon: 139.35084 });
  });
  it("parses DMS", () => {
    const a = parseCoords(`25°54'05.9"S 139°21'03.0"E`)!;
    expect(a.lat).toBeCloseTo(-25.901639, 5);
    expect(a.lon).toBeCloseTo(139.350833, 5);
    const b = parseCoords("40°26′46″N 79°58′56″W")!;
    expect(b.lat).toBeCloseTo(40.446111, 5);
    expect(b.lon).toBeCloseTo(-79.982222, 5);
  });
  it("rejects invalid input", () => {
    for (const s of ["91, 10", "10, 181", "abc", ""]) expect(parseCoords(s)).toBeNull();
  });
});

describe("formatCoords", () => {
  it("uses 5 decimals", () => {
    expect(formatCoords(-25.901633, 139.350843)).toBe("-25.90163, 139.35084");
  });
});
