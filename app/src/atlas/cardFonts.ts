/**
 * 让画布用上用户自己装的字体。网页控件不让页面按名字用它们，所以把文件读进来注册。
 * Lets the canvas use fonts the user installed. The WebView hides them from pages that name them, so
 * their files are read and registered here.
 */
import { atlasCardFont } from "./atlasApi";
import { faceAlias } from "./shareCard";

/** 一个文件里带着所有粗细 / One file that carries every weight. */
export function isVariable(file: ArrayBuffer): boolean {
  const view = new DataView(file);
  if (view.byteLength < 12) return false;
  for (let i = 0, at = 12; i < view.getUint16(4) && at + 16 <= view.byteLength; i++, at += 16) {
    if (view.getUint32(at) === 0x66766172) return true; // "fvar"
  }
  return false;
}

const ready = new Map<string, Promise<void>>();

async function register(name: string) {
  const [regular, bold] = await Promise.all([atlasCardFont(name, false), atlasCardFont(name, true)]);
  const alias = faceAlias(name);
  // 两次给的是同一个，说明没有单独的粗体 / The same file twice means there is no separate bold.
  const faces = isVariable(regular)
    ? [new FontFace(alias, regular, { weight: "100 900" })]
    : regular.byteLength === bold.byteLength
      ? [new FontFace(alias, regular)]
      : [new FontFace(alias, regular, { weight: "400" }), new FontFace(alias, bold, { weight: "700" })];
  await Promise.all(faces.map((f) => f.load()));
  faces.forEach((f) => document.fonts.add(f));
}

/** 读好才能画；读不了就抛错，下次再试 / Resolves once it can be painted with; a failure may be tried again. */
export function loadOwnFont(name: string): Promise<void> {
  let job = ready.get(name);
  if (!job) {
    job = register(name);
    ready.set(name, job);
    job.catch(() => ready.delete(name));
  }
  return job;
}
