import { describe, expect, it } from "vitest";
import type { EngineCountryList } from "./api";
import {
  countryDisplayName,
  filterCountries,
  locationPair,
  normalizeCountryList,
  otherCountries,
  parseBirdIdLocation,
  promoteCountryInShortlist,
} from "./birdidLocation";

const SAMPLE_LIST: EngineCountryList = {
  auto_label: "自动（GPS）",
  shortlist: [
    { code: "CN", name: "中国", has_regions: true },
    { code: "AU", name: "澳大利亚", has_regions: true },
  ],
  countries: [
    { code: "AU", name: "澳大利亚", has_regions: true },
    { code: "CN", name: "中国", has_regions: true },
    { code: "CR", name: "哥斯达黎加", has_regions: false },
    { code: "NZ", name: "新西兰", has_regions: false },
  ],
};

describe("birdidLocation", () => {
  it("parses birdid_location values and drops orphan regions", () => {
    expect(parseBirdIdLocation(null)).toEqual({ country: null, region: null });
    expect(parseBirdIdLocation({ country: "cn", region: "cn-53" })).toEqual({
      country: "CN",
      region: "CN-53",
    });
    expect(parseBirdIdLocation({ country: null, region: "CN-53" })).toEqual({
      country: null,
      region: null,
    });
    expect(parseBirdIdLocation("not-an-object")).toBeNull();
  });

  it("serializes locationPair for config set", () => {
    expect(locationPair("cn", "cn-53")).toEqual([
      "birdid_location",
      '{"country":"CN","region":"CN-53"}',
    ]);
    expect(locationPair(null, "CN-53")).toEqual([
      "birdid_location",
      '{"country":null,"region":null}',
    ]);
  });

  it("promotes newly picked countries to the front of shortlist and keeps existing ones in place", () => {
    const promoted = promoteCountryInShortlist(SAMPLE_LIST, "NZ");
    expect(promoted.shortlist.map((c) => c.code)).toEqual(["NZ", "CN", "AU"]);

    // Picking an already-shortlisted country leaves shortlist order untouched.
    expect(promoteCountryInShortlist(promoted, "AU")).toBe(promoted);
    expect(promoteCountryInShortlist(promoted, null)).toBe(promoted);
    expect(promoteCountryInShortlist(promoted, "ZZ")).toBe(promoted);

    // Respects maxShortlist cap.
    const capped = promoteCountryInShortlist(promoted, "CR", 3);
    expect(capped.shortlist.map((c) => c.code)).toEqual(["CR", "NZ", "CN"]);
  });

  it("filters countries by localized name or ISO code and excludes shortlist in otherCountries", () => {
    expect(filterCountries(SAMPLE_LIST.countries, "新西").map((c) => c.code)).toEqual(["NZ"]);
    expect(filterCountries(SAMPLE_LIST.countries, "cr").map((c) => c.code)).toEqual(["CR"]);
    expect(filterCountries(SAMPLE_LIST.countries, "  ").length).toBe(4);
    expect(otherCountries(SAMPLE_LIST).map((c) => c.code)).toEqual(["CR", "NZ"]);
  });

  it("resolves display names from shortlist or full list with code fallback", () => {
    expect(countryDisplayName(SAMPLE_LIST, "NZ")).toBe("新西兰");
    expect(countryDisplayName(SAMPLE_LIST, "CN")).toBe("中国");
    expect(countryDisplayName(SAMPLE_LIST, "XX")).toBe("XX");
    expect(countryDisplayName(SAMPLE_LIST, null)).toBeNull();
  });

  it("normalizes engine shortlist string codes into EngineCountry objects", () => {
    const normalized = normalizeCountryList({
      auto_label: "自动检测 (GPS)",
      shortlist: ["CN", "AU", "CN", "UNKNOWN"],
      countries: SAMPLE_LIST.countries,
    });
    expect(normalized?.shortlist).toEqual([
      { code: "CN", name: "中国", has_regions: true },
      { code: "AU", name: "澳大利亚", has_regions: true },
    ]);
    expect(normalizeCountryList(null)).toBeNull();
  });
});
