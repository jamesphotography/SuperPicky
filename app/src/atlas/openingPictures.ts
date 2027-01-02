/** 开场动画用的照片：地址和读取 / The photos of the opening: where they are and how they are read. */
import { atlasThumbUrl, type OpeningPhoto } from "./atlasApi";

export const photoUrl = (p: OpeningPhoto, size: "s" | "l") =>
  p.demo ? (p.demo[size] ?? p.demo.s) : atlasThumbUrl(p.kind, p.id, size);

export const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    // 不声明跨域，画过它的画布就读不出来，没法编成视频 / Without this, a canvas it is drawn on cannot be read back into a video.
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });

export interface Pictures {
  lead: HTMLImageElement | null;
  all: Map<OpeningPhoto, HTMLImageElement>;
}

/** 一次读齐，读不到的略过 / Reads them all; the ones that cannot be read are left out. */
export async function loadPictures(photos: readonly OpeningPhoto[]): Promise<Pictures> {
  const all = new Map<OpeningPhoto, HTMLImageElement>();
  const [lead] = await Promise.all([
    loadImage(photoUrl(photos[0], "l")).catch(() => null),
    ...photos.map((p) =>
      loadImage(photoUrl(p, "s"))
        .then((img) => void all.set(p, img))
        .catch(() => {}),
    ),
  ]);
  return { lead: lead ?? null, all };
}

/** 依次试各个尺寸，都读不到就是 null / Tries each size in turn; null when none can be read. */
export async function loadWork(id: number, sizes: readonly ("s" | "m" | "l")[]): Promise<HTMLImageElement | null> {
  for (const size of sizes) {
    const img = await loadImage(atlasThumbUrl("a", id, size)).catch(() => null);
    if (img) return img;
  }
  return null;
}
