/** 没有收进生命树的照片，也能做分享卡和影集：把选片记录和拍摄信息整理成它们认的样子，按快速导出的裁剪取图。
 *  什么都不写进生命树。
 *  Cards and reels of photos that are not in the Tree of Life: their culling records and shooting data in
 *  the form those expect, and the picture cropped as Quick Export would. Nothing is written to the tree. */
import type { FileInfo, SuperPickyRecord } from "../api";
import { croppedDimensions, inscribedScale, type CropSpec } from "../export/cropMath";
import type { ArtworkItem, SpeciesInfo } from "./atlasApi";

/** 成片大图的长边，和生命树里的一样 / Long edge of the picture, as for works in the tree. */
export const SHARE_EDGE = 2048;
const MOST_SOURCE = 8192;

export interface SharePlace {
  countryCode: string | null;
  stateCode: string | null;
}

/** 按这个顺序查鸟种：选片记录的英文名、中文名，再到文件标题 / Names to look the species up by, best first. */
export function speciesNames(record: SuperPickyRecord | null, title: string | null): string[] {
  const names = [record?.speciesEn, record?.speciesCn].flatMap((n) => n?.trim() || []);
  return names.length ? names : [title?.trim() ?? ""].filter(Boolean);
}

/** 图鉴里查不到、但选片记录里有名字的鸟：只写名字 / A recorded bird the atlas does not list: its name only. */
export function unlistedSpecies(record: SuperPickyRecord | null): SpeciesInfo | null {
  const en = record?.speciesEn?.trim() || null;
  const zh = record?.speciesCn?.trim() || null;
  if (!en && !zh) return null;
  return {
    classId: 0, en: en ?? zh!, zh, zhTw: null, sci: null, orderSci: null, orderZh: null, familySci: null,
    familyZh: null, familyEn: null, genus: null, genusZh: null, iocSort: null, iucn: null,
  } as SpeciesInfo;
}

const trim1 = (n: number) => n.toFixed(1).replace(/\.0$/, "");

/** `id` 用照片在文件夹里的序号 / The photo's index in the folder serves as `id`. */
export function shareItem(
  id: number,
  path: string,
  info: FileInfo | null,
  species: SpeciesInfo | null,
  place: SharePlace | null,
): ArtworkItem {
  const name = path.split(/[\\/]/).pop() ?? path;
  return {
    id,
    fileRel: path,
    absPath: null,
    origFilename: name,
    fileExt: name.split(".").pop() ?? "",
    fileSize: info?.fileSize ?? 0,
    width: info?.width ?? null,
    height: info?.height ?? null,
    classId: species?.classId ?? 0,
    species,
    shotAt: info?.taken ?? null,
    archivedAt: "",
    lat: null,
    lon: null,
    country: place?.countryCode ?? null,
    region: place?.stateCode ?? null,
    placeNote: null,
    camera: info?.model ?? info?.make ?? null,
    lens: info?.lens ?? null,
    focalMm: info?.focalLength || null,
    aperture: info?.fNumber ? `f/${trim1(info.fNumber)}` : null,
    shutter: info?.exposure && info.exposure !== "0" ? `${info.exposure}s` : null,
    iso: info?.iso || null,
    isFlying: false,
    rating: 0,
    caption: null,
    tags: [],
    isCover: false,
  };
}

/** 要读多大的图，裁完才够清楚 / How large a picture to read for the kept part to stay sharp. */
export function sourceEdge(photoW: number, photoH: number, crop: CropSpec): number {
  const kept = croppedDimensions(photoW, photoH, crop);
  const long = Math.max(kept.w, kept.h);
  if (!long) return SHARE_EDGE;
  return Math.min(MOST_SOURCE, Math.round((Math.max(photoW, photoH) * SHARE_EDGE) / long));
}

/** 裁剪后的画布多大、从哪里起画；和 `quick_export.rs` 的裁剪是同一块。
 *  Size of the cropped canvas and where the photo starts on it: the same part as `quick_export.rs` cuts. */
export function cropPlan(photoW: number, photoH: number, crop: CropSpec, edge: number) {
  const kept = croppedDimensions(photoW, photoH, crop);
  const scale = Math.min(1, edge / Math.max(kept.w, kept.h));
  const k = inscribedScale(photoW, photoH, crop.angleDeg);
  return {
    w: Math.max(1, Math.round(kept.w * scale)),
    h: Math.max(1, Math.round(kept.h * scale)),
    scale,
    left: (photoW * (1 - k)) / 2 + crop.x * photoW * k,
    top: (photoH * (1 - k)) / 2 + crop.y * photoH * k,
  };
}

export function cropPicture(img: HTMLImageElement, crop: CropSpec): HTMLCanvasElement | null {
  const [pw, ph] = [img.naturalWidth, img.naturalHeight];
  if (!pw || !ph) return null;
  const at = cropPlan(pw, ph, crop, SHARE_EDGE);
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [at.w, at.h];
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.imageSmoothingQuality = "high";
  g.scale(at.scale, at.scale);
  g.translate(pw / 2 - at.left, ph / 2 - at.top);
  g.rotate((crop.angleDeg * Math.PI) / 180);
  g.drawImage(img, -pw / 2, -ph / 2);
  return canvas;
}
