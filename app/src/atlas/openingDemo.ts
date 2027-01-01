/** 图鉴还是空的时候播放的演示：照片随软件带，见 assets/openingDemo/README.md。
 *  The demo shown while the atlas is empty; its photos are bundled, see assets/openingDemo/README.md. */
import type { Opening, OpeningPhoto, SpeciesInfo } from "./atlasApi";

const files = import.meta.glob<string>("../assets/openingDemo/*.webp", { query: "?url", import: "default", eager: true });

export interface DemoFile {
  classId: number;
  /** 同一种鸟的第几张；0 是开场大图 / Which photo of the species; 0 is the full-screen lead. */
  nth: number;
  url: string;
}

export function demoFiles(found: Record<string, string> = files): DemoFile[] {
  return Object.entries(found).flatMap(([path, url]) => {
    const m = /\/(?:lead-(\d+)|(\d+)-(\d+))\.webp$/.exec(path);
    return m ? [{ classId: Number(m[1] ?? m[2]), nth: Number(m[3] ?? 0), url }] : [];
  });
}

/** 开场大图在最前，接着每种鸟的第一张，再是其余的 / The lead, then the first photo of each species, then the rest. */
export function buildDemo(all: readonly DemoFile[], species: readonly SpeciesInfo[]): Opening {
  const info = new Map(species.map((s) => [s.classId, s]));
  const big = all.find((f) => f.nth === 0);
  const isLead = (f: DemoFile) => f.classId === big?.classId && f.nth === 1;
  const photos = all
    .filter((f) => f.nth > 0 && info.has(f.classId))
    .sort((a, b) => Number(isLead(b)) - Number(isLead(a)) || a.nth - b.nth || a.classId - b.classId)
    .map(
      (f, i): OpeningPhoto => ({
        kind: "a",
        id: i,
        species: info.get(f.classId)!,
        shotAt: null,
        country: null,
        region: null,
        isNew: false,
        demo: { s: f.url, l: isLead(f) ? big?.url : undefined },
      }),
    );
  const shown = photos.map((p) => p.species);
  return {
    photos,
    artworks: photos.length,
    records: 0,
    species: new Set(shown.map((s) => s.classId)).size,
    families: new Set(shown.map((s) => s.familySci)).size,
    places: 0,
    newSpecies: 0,
  };
}
