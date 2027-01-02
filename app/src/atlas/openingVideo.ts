/**
 * 把开场动画导出成 MP4：逐帧画到画布上，交给系统自带的 H.264 编码器（WebCodecs），再封装成文件。
 * 不经过选片引擎，Mac 和 Windows 走同一套代码。
 *
 * Exports the opening as an MP4: every frame is drawn on a canvas, encoded by the system's own H.264
 * encoder (WebCodecs) and put into a file. The culling engine takes no part; both systems share this code.
 */
import type { TFunction } from "i18next";
import type { Language } from "../i18n";
import appIcon from "../assets/app-icon.png";
import { speciesName, type FamilyNode, type Opening, type OrderNode, type RegionInfo } from "./atlasApi";
import { loadImage, type Pictures } from "./openingPictures";
import { countUp, outC, seg, TIME } from "./openingPlan";
import { OpeningScene } from "./openingScene";
import { freshText, openingOrderName, photoDetails, totalsText } from "./openingText";

export type VideoShape = "landscape" | "portrait";
export const VIDEO_SIZE: Record<VideoShape, [number, number]> = { landscape: [1920, 1080], portrait: [1080, 1920] };
export const FPS = 30;
const BITRATE = 16_000_000;
/** 树长齐后再停这么久，来得及看清数字和署名 / The finished tree stays this long, to read the numbers and the credit. */
export const HOLD = 2.6;
/** 第一帧就要看得见大片：各平台拿它当封面 / The lead is visible from the first frame, which sites use as the cover. */
const LEAD_IN = 0.7;

export interface VideoOptions {
  shape: VideoShape;
  /** 写出开场照片的地点和日期 / Show where and when the lead was taken. */
  details: boolean;
  /** 结尾的软件署名 / The app's name at the end. */
  credit: boolean;
}

export interface VideoSource {
  opening: Opening;
  orders: OrderNode[];
  families: FamilyNode[];
  regions: readonly RegionInfo[];
  pictures: Pictures;
  icon: HTMLImageElement | null;
  lang: Language;
  t: TFunction;
  font: string;
}

export const APP_NAME: Record<Language, string> = {
  "zh-CN": "慧眼选鸟 SuperPicky",
  "zh-TW": "慧眼選鳥 SuperPicky",
  en: "SuperPicky",
};

export const loadIcon = () => loadImage(appIcon).catch(() => null);
export const videoFrames = (seconds: number) => Math.ceil(seconds * FPS);

/** 一段视频的画面：动画加上文字 / The pictures of one video: the animation with its words. */
export class VideoPainter {
  readonly seconds: number;
  private readonly scene: OpeningScene;
  private readonly g: CanvasRenderingContext2D;
  private readonly w: number;
  private readonly h: number;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly src: VideoSource,
    private readonly options: VideoOptions,
    density = 1,
  ) {
    const { opening, orders, families, pictures, lang, font } = src;
    [this.w, this.h] = VIDEO_SIZE[options.shape];
    this.scene = new OpeningScene(
      canvas,
      opening.photos,
      orders,
      families,
      (sci, zh) => openingOrderName(sci, zh, lang),
      font,
      // 手机上看，字要大一些 / Larger, as it will be watched on phones.
      options.shape === "portrait" ? 21 : 17,
    );
    this.scene.resize(this.w, this.h, density);
    if (pictures.lead) this.scene.setLead(pictures.lead);
    for (const [photo, img] of pictures.all) this.scene.setPicture(photo, img);
    this.seconds = this.scene.end + HOLD;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no 2d canvas");
    this.g = g;
  }

  draw(t: number) {
    const { g, scene } = this;
    scene.draw(t, t + LEAD_IN);
    const d = scene.density();
    g.setTransform(d, 0, 0, d, 0, 0);
    g.textBaseline = "alphabetic";
    g.shadowColor = "rgba(0,0,0,.65)";
    g.shadowBlur = 14 * d;
    this.caption(t);
    this.numbers(t);
    if (this.options.credit) this.credit(seg(t, scene.end - 0.5, 0.8));
    g.shadowColor = "transparent";
    g.shadowBlur = 0;
    g.globalAlpha = 1;
    g.textAlign = "left";
  }

  /** 写一行字，太长就缩小 / One line of text, made smaller when it would not fit. */
  private text(s: string, x: number, y: number, size: number, weight: number, color: string, alpha: number, room: number) {
    const { g } = this;
    g.font = `${weight} ${size}px ${this.src.font}`;
    const wide = g.measureText(s).width;
    if (wide > room) g.font = `${weight} ${(size * room) / wide}px ${this.src.font}`;
    // 不能靠透明度 0 藏字：WebKit 带阴影时照样画出来 / Alpha 0 does not hide it: with a shadow, WebKit draws it anyway.
    if (alpha > 0) {
      g.fillStyle = color;
      g.globalAlpha = alpha;
      g.fillText(s, x, y);
    }
    return Math.min(wide, room);
  }

  private get portrait() {
    return this.options.shape === "portrait";
  }

  private caption(t: number) {
    const on = seg(t, 0.15, 0.5) * (1 - seg(t, this.scene.short ? 1.9 : 1.75, 0.35));
    if (!on) return;
    const { opening, lang, regions } = this.src;
    const [lead] = opening.photos;
    const details = this.options.details ? photoDetails(lead, regions, lang) : "";
    const x = this.portrait ? 72 : 96;
    const room = this.w - 2 * x;
    // 竖屏下方常被平台的按钮盖住，往上放 / Sites cover the bottom of portrait videos with buttons, so it sits higher.
    const y = this.h * (this.portrait ? 0.82 : 0.9) + 18 * (1 - outC(seg(t, 0.15, 0.7)));
    this.g.textAlign = "left";
    this.text(speciesName(lead.species, lang), x, details ? y - 50 : y, this.portrait ? 84 : 72, 600, "#fff", on, room);
    if (details) this.text(details, x, y, this.portrait ? 36 : 30, 400, "#fff", on * 0.85, room);
  }

  private numbers(t: number) {
    const { scene } = this;
    const on = scene.short ? seg(t, 2, 0.7) : seg(t, TIME.land + 0.3, 0.6);
    if (!on) return;
    const { opening, lang, t: tr } = this.src;
    const n = scene.landed(t);
    const count = countUp(opening.species, n.spots, n.allSpots).toLocaleString();
    const unit = tr("atlas.opening.species", { count: opening.species });
    const totals = totalsText(opening, n.birds, scene.birds.length, tr);
    const fresh = freshText(opening, lang, tr);
    const x = this.portrait ? 72 : 76;
    const room = this.portrait ? this.w - 2 * x : this.w * 0.3;
    const y = this.h * (this.portrait ? 0.895 : 0.915);
    this.g.textAlign = "left";
    const size = this.portrait ? 190 : 170;
    const wide = this.text(count, x, y - 54, size, 700, "#fff", on, room);
    this.text(unit, x + wide + 20, y - 54, this.portrait ? 56 : 50, 500, "#4fd1a5", on, room);
    this.text(totals, x, y, this.portrait ? 32 : 24, 400, "#fff", on * 0.75, room);
    if (fresh) this.text(fresh, x, y + 46, this.portrait ? 28 : 22, 400, "#ffd479", seg(t, scene.end - 0.3, 0.5), room);
  }

  private credit(on: number) {
    if (!on) return;
    const { icon, lang } = this.src;
    const { g, portrait } = this;
    const x = this.w - (portrait ? 72 : 76);
    const y = this.h * (portrait ? 0.07 : 0.915);
    const size = portrait ? 38 : 32;
    g.textAlign = "right";
    const wide = this.text(APP_NAME[lang], x, y - size * 1.1, size, 600, "#fff", on, this.w / 2);
    this.text("superpicky.app", x, y, size * 0.72, 400, "#fff", on * 0.7, this.w / 2);
    if (!icon) return;
    const edge = size * 2.1;
    const left = x - wide - edge - 20;
    const top = y - size * 1.95;
    g.globalAlpha = on;
    g.save();
    g.beginPath();
    g.roundRect(left, top, edge, edge, edge * 0.22);
    g.clip();
    g.drawImage(icon, left, top, edge, edge);
    g.restore();
  }
}

/** 让界面喘口气。不用 setTimeout：窗口被盖住时它会慢到一秒一次。
 *  Lets the page breathe. Not setTimeout, which slows to once a second while the window is covered. */
const breathe = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/** 编不了 H.264 时抛出的错误 / Thrown when the system cannot encode H.264. */
export const NO_ENCODER = "video_no_encoder";

/** 编完返回整个 MP4；取消时返回 null / Resolves to the whole MP4, or null when cancelled. */
export async function encodeVideo(
  source: VideoSource,
  options: VideoOptions,
  signal: AbortSignal,
  onFrame: (done: number, total: number, canvas: HTMLCanvasElement) => void,
): Promise<ArrayBuffer | null> {
  const { BufferTarget, CanvasSource, canEncodeVideo, Mp4OutputFormat, Output } = await import("mediabunny");
  const [width, height] = VIDEO_SIZE[options.shape];
  if (!(await canEncodeVideo("avc", { width, height, bitrate: BITRATE }))) throw new Error(NO_ENCODER);
  const canvas = document.createElement("canvas");
  const painter = new VideoPainter(canvas, source, options);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const track = new CanvasSource(canvas, { codec: "avc", bitrate: BITRATE, keyFrameInterval: 2 });
  output.addVideoTrack(track, { frameRate: FPS });
  try {
    await output.start();
    const total = videoFrames(painter.seconds);
    for (let i = 0; i < total; i++) {
      if (signal.aborted) break;
      painter.draw(i / FPS);
      await track.add(i / FPS, 1 / FPS);
      onFrame(i + 1, total, canvas);
      await breathe();
    }
    if (signal.aborted) {
      await output.cancel();
      return null;
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return target.buffer;
}
