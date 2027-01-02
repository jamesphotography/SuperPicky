/**
 * 影集视频的画法，预览和导出共用；坐标一律按成片尺寸写。只拿得到要写的字，拿不到坐标和地点备注。
 * Paints a photo reel, for the preview and the export alike; every coordinate is in exported pixels.
 * It is handed the words to print and never sees coordinates or place notes.
 */
import { placeShot, reelAt, reelSeconds } from "./reel";
import { wrapName, type SingleWords } from "./shareCard";
import { Pen, type Picture, type TextLook, type TextStyle } from "./shareCardPaint";
import { VIDEO_SIZE, type VideoFrames, type VideoShape } from "./videoEncode";

export interface ReelShot {
  photo: Picture;
  words: SingleWords;
}
/** 空的都不画 / Whatever is blank is left out. */
export interface ReelLook extends TextLook {
  title: string;
  author: string;
  appName: string;
}

const PAPER = "#f6f2ea";
const SOFT = "rgba(246,242,234,.82)";
const ACCENT = "#e2a15c";

/** 缩到很小再放大就是模糊；WebKit 的画布没有模糊滤镜。分两步放大，才看不出格子。
 *  Shrunk and blown up again it is blurred: canvases in WebKit have no blur filter. Two steps up keep
 *  the squares from showing. */
const soft = new WeakMap<Picture, HTMLCanvasElement>();
function softened(img: Picture): HTMLCanvasElement {
  const done = soft.get(img);
  if (done) return done;
  const step = (from: Picture, edge: number) => {
    const k = edge / Math.max(img.width, img.height);
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * k));
    c.height = Math.max(1, Math.round(img.height * k));
    const g = c.getContext("2d");
    if (g) {
      g.imageSmoothingQuality = "high";
      g.drawImage(from, 0, 0, c.width, c.height);
    }
    return c;
  };
  const out = step(step(step(img, 256), 18), 160);
  soft.set(img, out);
  return out;
}

export class ReelPainter implements VideoFrames {
  readonly seconds: number;
  private readonly p: Pen;
  private readonly w: number;
  private readonly h: number;
  private readonly tall: boolean;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly shots: readonly ReelShot[],
    shape: VideoShape,
    private readonly look: ReelLook,
    private readonly density = 1,
  ) {
    [this.w, this.h] = VIDEO_SIZE[shape];
    this.tall = shape === "portrait";
    canvas.width = Math.round(this.w * density);
    canvas.height = Math.round(this.h * density);
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no 2d canvas");
    this.p = new Pen(g, this.w, this.h, look);
    this.seconds = reelSeconds(shots.length);
  }

  draw(t: number) {
    const { p } = this;
    const { g } = p;
    g.setTransform(this.density, 0, 0, this.density, 0, 0);
    g.globalAlpha = 1;
    g.imageSmoothingQuality = "high";
    const now = reelAt(t, this.shots.length);
    for (const s of now.shots) this.layer(s.alpha, () => this.photo(this.shots[s.index].photo, s.into));
    // 下面一直压暗一点，字才看得清；不跟着字淡入淡出，免得画面一闪一闪
    // The lower part stays a little darker for the words, whether they show or not, so nothing flickers.
    const shade = g.createLinearGradient(0, this.h * 0.58, 0, this.h);
    shade.addColorStop(0, "rgba(0,0,0,0)");
    shade.addColorStop(1, "rgba(0,0,0,.62)");
    p.fill(shade);
    const { caption } = now;
    if (caption) this.layer(caption.alpha, () => this.caption(this.shots[caption.index].words));
    this.layer(now.title, () => this.title());
    this.layer(now.end, () => this.signature());
  }

  /** 看不见的一点都不画：WebKit 连透明的字也会画出阴影 / Nothing unseen is painted: WebKit gives even clear words a shadow. */
  private layer(alpha: number, draw: () => void) {
    if (alpha <= 0) return;
    const { g } = this.p;
    g.save();
    g.globalAlpha = alpha;
    draw();
    g.restore();
  }

  private photo(img: Picture, into: number) {
    const { g } = this.p;
    const { rect, whole } = placeShot(img.width, img.height, this.w, this.h, into);
    if (whole) {
      const back = softened(img);
      const k = Math.max(this.w / img.width, this.h / img.height) * 1.08;
      const [w, h] = [img.width * k, img.height * k];
      g.drawImage(back, (this.w - w) / 2, (this.h - h) / 2, w, h);
      this.p.fill("rgba(8,8,8,.42)");
    }
    g.drawImage(img, rect.x, rect.y, rect.w, rect.h);
  }

  private shadow(blur: number) {
    const { g } = this.p;
    g.shadowColor = "rgba(0,0,0,.55)";
    // 阴影不跟着画布缩放，要自己乘 / Shadows ignore the canvas scale.
    g.shadowBlur = blur * this.density;
  }

  /** 长的拆成两行，再放不下才缩小 / Long words take two lines before they shrink. */
  private lines(text: string, style: TextStyle): string[] {
    const fits = (s: string) => this.p.measureAt(s, { ...style, size: this.p.scaled(style.size) }) <= style.room;
    return text ? wrapName(text, 2, fits) : [];
  }

  /** 左下角，从下往上排；竖屏让开平台的按钮 / Bottom left, stacked upwards; clear of the platforms' buttons in portrait. */
  private caption(words: SingleWords) {
    const { p, tall } = this;
    const x = tall ? 84 : 110;
    const room = tall ? this.w - x - 170 : this.w * 0.62;
    let y = tall ? this.h * 0.84 : this.h - 92;
    const bottom = y;
    this.shadow(18);
    const line = (text: string, size: number, color: string, gap: number, style: object = {}) => {
      if (!text) return;
      p.text(text, x, y, { size, color, room, ...style });
      y -= p.scaled(size) + gap;
    };
    line([words.date, words.place].filter(Boolean).join("  ·  "), tall ? 34 : 30, SOFT, 16);
    line(words.otherName, tall ? 38 : 34, SOFT, 14, { serif: true });
    const size = tall ? 78 : 68;
    const style = { size, color: PAPER, room, serif: true, weight: 600 };
    const lines = this.lines(words.name, style);
    if (!lines.length) return;
    y -= p.scaled(size * 1.12) * (lines.length - 1);
    lines.forEach((s, i) => p.text(s, x, y + p.scaled(size * 1.12) * i, style));
    p.fill(ACCENT, { x: x - 30, y: y - p.scaled(size) * 0.8, w: 5, h: bottom - y + p.scaled(size) * 0.84 });
  }

  /** 鸟多半在中间，标题竖屏放上面、横屏放下面 / Birds are mostly in the middle: the title goes above in portrait, below in landscape. */
  private title() {
    const { p, look, tall } = this;
    if (!look.title) return;
    p.fill("rgba(8,8,8,.28)");
    const size = tall ? 104 : 112;
    const style: TextStyle = { size, color: PAPER, room: this.w * 0.84, serif: true, weight: 600, align: "center" };
    const lines = this.lines(look.title, style);
    const lead = p.scaled(size * 1.16);
    const y = this.h * (tall ? 0.22 : 0.84) + (tall ? (lead * (lines.length - 1)) / 2 : 0);
    this.shadow(30);
    lines.forEach((s, i) => p.text(s, this.w / 2, y - lead * (lines.length - 1 - i), style));
    p.fill(ACCENT, { x: this.w / 2 - 44, y: y + p.scaled(56), w: 88, h: 5 });
  }

  private signature() {
    const { p, look } = this;
    if (!look.author && !look.appName) return;
    p.fill("rgba(8,8,8,.62)");
    const room = this.w * 0.8;
    const y = this.h * 0.5;
    this.shadow(20);
    const style: TextStyle = { size: 64, color: PAPER, room, serif: true, align: "center" };
    const lead = p.scaled(78);
    this.lines(look.author, style)
      .reverse()
      .forEach((s, i) => p.text(s, this.w / 2, y - lead * i, style));
    const below = look.author ? p.scaled(46) + 46 : 0;
    if (look.author && look.appName) p.fill(ACCENT, { x: this.w / 2 - 30, y: y + below * 0.42, w: 60, h: 4 });
    p.text(look.appName, this.w / 2, y + below, { size: 32, color: SOFT, room, align: "center" });
  }
}
