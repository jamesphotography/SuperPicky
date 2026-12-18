import { beforeEach, describe, expect, it, vi } from "vitest";
import { getIngestPrefs, resetIngestPrefs, updateIngestPrefs } from "../ingest";
import {
  deleteMetaPreset,
  deletePlace,
  duplicateMetaPreset,
  loadMetaPresets,
  loadPlaces,
  newMetaPreset,
  reloadMetadataStores,
  saveMetaPreset,
  savePlace,
  toMetaUpdate,
  toPlaceUpdate,
  getMetaPresets,
  getPlaces,
} from "./presets";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  resetIngestPrefs();
  reloadMetadataStores();
});

describe("meta presets", () => {
  it("round-trips create / modify / delete", () => {
    const p = newMetaPreset("Me");
    saveMetaPreset(p);
    expect(getMetaPresets()).toHaveLength(1);
    saveMetaPreset({ ...p, creator: "James" });
    expect(getMetaPresets()).toHaveLength(1);
    expect(getMetaPresets()[0].creator).toBe("James");
    expect(loadMetaPresets()[0].creator).toBe("James");
    deleteMetaPreset(p.id);
    expect(getMetaPresets()).toHaveLength(0);
  });
  it("duplicates with new id and suffix", () => {
    const p = { ...newMetaPreset("A"), creator: "X", keywords: ["a"] };
    const d = duplicateMetaPreset(p, " 副本");
    expect(d.id).not.toBe(p.id);
    expect(d.name).toBe("A 副本");
    expect({ ...d, id: "", name: "" }).toEqual({ ...p, id: "", name: "" });
  });
  it("clears selected preset id only when deleting it", () => {
    const a = newMetaPreset("a");
    const b = newMetaPreset("b");
    saveMetaPreset(a);
    saveMetaPreset(b);
    updateIngestPrefs({ metaPresetId: a.id });
    deleteMetaPreset(b.id);
    expect(getIngestPrefs().metaPresetId).toBe(a.id);
    deleteMetaPreset(a.id);
    expect(getIngestPrefs().metaPresetId).toBeNull();
  });
  it("falls back to empty on bad JSON and drops invalid entries", () => {
    localStorage.setItem("bv.metaPresets", "{oops");
    expect(loadMetaPresets()).toEqual([]);
    localStorage.setItem("bv.metaPresets", JSON.stringify([{ id: 5 }, { ...newMetaPreset("ok") }, null]));
    expect(loadMetaPresets()).toHaveLength(1);
  });
  it("toMetaUpdate omits empty fields", () => {
    const p = {
      ...newMetaPreset("x"),
      creator: " James ",
      copyright: "© {year} J",
      website: "https://e.com",
      keywords: [" bird ", "", "  ", "bird", "owl"],
    };
    expect(toMetaUpdate(p)).toEqual({
      creator: "James",
      rights: "© {year} J",
      contact: { url: "https://e.com" },
      keywords: ["bird", "owl"],
    });
    expect(toMetaUpdate(newMetaPreset("e"))).toEqual({});
  });
});

describe("places", () => {
  it("round-trips and maps to PlaceUpdate", () => {
    const pl = { id: "1", name: "Birdsville", lat: -25.9, lon: 139.3, countryCode: "AU" };
    savePlace(pl);
    expect(getPlaces()).toEqual([pl]);
    expect(toPlaceUpdate(pl)).toEqual({ lat: -25.9, lon: 139.3, location: "Birdsville", countryCode: "AU" });
    deletePlace("1");
    expect(getPlaces()).toEqual([]);
  });
  it("bad JSON gives empty list", () => {
    localStorage.setItem("bv.places", "nope");
    expect(loadPlaces()).toEqual([]);
  });
});
