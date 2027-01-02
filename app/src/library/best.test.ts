import { beforeEach, describe, expect, it, vi } from "vitest";
import { figure, findSpecies, isUnsure, ownStars, librarySpeciesName, savedSort, saveSort, splitPath } from "./best";
import { bestThumbUrl, type LibrarySpecies } from "./libraryApi";

const species = (key: string, cn: string | null, en: string | null, zhTw: string | null = null): LibrarySpecies => ({
  key, classId: null, cn, zhTw, en, photos: 1, folders: 1,
});

describe("best photos", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
    });
  });

  it("remembers the sort and ignores an unknown one", () => {
    expect(savedSort()).toBe("score");
    saveSort("newest");
    expect(savedSort()).toBe("newest");
    localStorage.setItem("bestPhotosSort", "gone");
    expect(savedSort()).toBe("score");
  });

  it("names a species in the user's language, falling back to what there is", () => {
    const s = species("id:1", "笑翠鸟", "Laughing Kookaburra", "笑翠鳥");
    expect([librarySpeciesName(s, "zh-CN"), librarySpeciesName(s, "zh-TW"), librarySpeciesName(s, "en")]).toEqual([
      "笑翠鸟", "笑翠鳥", "Laughing Kookaburra",
    ]);
    expect(librarySpeciesName(species("name:x", "某鸟", null), "en")).toBe("某鸟");
    expect(librarySpeciesName(species("", null, null), "en")).toBe("");
  });

  it("finds species by either name", () => {
    const all = [species("a", "笑翠鸟", "Laughing Kookaburra"), species("b", "灰隼", "Grey Falcon"), species("", null, null)];
    expect(findSpecies(all, " FALCON ").map((s) => s.key)).toEqual(["b"]);
    expect(findSpecies(all, "翠").map((s) => s.key)).toEqual(["a"]);
    expect(findSpecies(all, "")).toHaveLength(3);
  });

  it("asks to check unsure names only when the user has not set them", () => {
    expect(isUnsure({ speciesConf: 68, speciesLocked: false })).toBe(true);
    expect(isUnsure({ speciesConf: 68, speciesLocked: true })).toBe(false);
    expect(isUnsure({ speciesConf: 80, speciesLocked: false })).toBe(false);
    expect(isUnsure({ speciesConf: null, speciesLocked: false })).toBe(false);
  });

  it("shows the figure the list is sorted by", () => {
    const p = { score: 1.04, sharpness: 569.6, aesthetics: 6.23 };
    expect([figure(p, "score"), figure(p, "sharpness"), figure(p, "aesthetics"), figure(p, "newest")]).toEqual(["100", "570", "6.2", "100"]);
    expect(figure({ ...p, score: -0.1, sharpness: null }, "sharpness")).toBe("");
    expect(figure({ ...p, score: -0.1 }, "score")).toBe("0");
    expect([ownStars({ rating: 4 }, "score"), ownStars({ rating: 3 }, "score"), ownStars({ rating: 4 }, "sharpness")]).toEqual([true, false, false]);
    expect(ownStars({ rating: 0 }, "rating")).toBe(true);
  });

  it("splits Mac and Windows paths", () => {
    expect(splitPath("/a/鸟/b.NEF")).toEqual({ dir: "/a/鸟", name: "b.NEF" });
    expect(splitPath("D:\\a\\b.NEF")).toEqual({ dir: "D:\\a", name: "b.NEF" });
  });

  it("puts the bird's place into the picture's address", () => {
    const at = { path: "/a/b.NEF", bbox: "0.1,0.1,0.2,0.2", head: null };
    expect(bestThumbUrl(at)).toMatch(/\/best\/[\w-]+\/[\w-]+$/);
    expect(bestThumbUrl(at)).not.toBe(bestThumbUrl({ ...at, bbox: null }));
  });
});
