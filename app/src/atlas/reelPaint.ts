/**
 * 影集视频的画法，预览和导出共用；坐标一律按成片尺寸写。只拿得到要写的字，拿不到坐标和地点备注。
 * Paints a photo reel, for the preview and the export alike; every coordinate is in exported pixels.
 * It is handed the words to print and never sees coordinates or place notes.
 */
import { placeShot, reelAt, reelSeconds, type ReelMoment, type ReelStyle } from "./reel";
import { wrapName, type Rect, type SingleWords } from "./shareCard";
import { Pen, type Picture, type TextLook, type TextStyle } from "./shareCardPaint";
import { VIDEO_SIZE, type VideoFrames, type VideoShape } from "./videoEncode";

export interface ReelShot {
  photo: Picture;
  words: SingleWords;
}
/** 空的都不画 / Whatever is blank is left out. */
export interface ReelLook extends TextLook {
  style: ReelStyle;
  title: string;
  /** 标题下面的一行 / The line below the title. */
  subtitle: string;
  author: string;
  appName: string;
}

interface Ink {
  ground: string;
  ink: string;
  soft: string;
  accent: string;
}
const INK: Record<ReelStyle, Ink> = {
  cinema: { ground: "#0c0c0c", ink: "#f6f2ea", soft: "rgba(246,242,234,.82)", accent: "#e2a15c" },
  gallery: { ground: "#efece6", ink: "#1b1a18", soft: "#77726a", accent: "#b4472e" },
  guide: { ground: "#1c2a24", ink: "#ece3cf", soft: "#a3ab93", accent: "#dd9a5b" },
  quick: { ground: "#0c0c0c", ink: "#14130f", soft: "#ffffff", accent: "#ffd83d" },
};

/** 一段文字，可以拆成几行 / A piece of text, which may take several lines. */
interface Row extends Omit<TextStyle, "room"> {
  text: string;
  lines?: number;
  /** 与上一段的距离 / Distance from the row above. */
  gap?: number;
  /** 字后面垫的底色 / A strip of colour behind the words. */
  tape?: string;
}
/** 每行占字号的多少 / Height of a line, as a share of its size. */
const LEAD = 1.2;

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
  private readonly ink: Ink;
  /** 装裱的两种：照片放进画面里，不铺满 / The two mounted styles keep the photo inside the frame. */
  private readonly mounted: boolean;
  /** 断行要试很多种，同样的字只断一次 / Breaking lines tries many ways, so each text is broken only once. */
  private readonly broken = new Map<string, string[]>();

  constructor(
    canvas: HTMLCanvasElement,
    private readonly shots: readonly ReelShot[],
    shape: VideoShape,
    private readonly look: ReelLook,
    private readonly density = 1,
  ) {
    [this.w, this.h] = VIDEO_SIZE[shape];
    this.tall = shape === "portrait";
    this.ink = INK[look.style];
    this.mounted = look.style === "gallery" || look.style === "guide";
    canvas.width = Math.round(this.w * density);
    canvas.height = Math.round(this.h * density);
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no 2d canvas");
    this.p = new Pen(g, this.w, this.h, look);
    this.seconds = reelSeconds(shots.length, look.style);
  }

  draw(t: number) {
    const { g } = this.p;
    g.setTransform(this.density, 0, 0, this.density, 0, 0);
    g.globalAlpha = 1;
    g.imageSmoothingQuality = "high";
    const now = reelAt(t, this.shots.length, this.look.style);
    if (this.look.style === "gallery") this.gallery(now);
    else if (this.look.style === "guide") this.guide(now);
    else this.screen(now);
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

  private shadow(color: string, blur: number, down = 0) {
    const { g } = this.p;
    g.shadowColor = color;
    // 阴影不跟着画布缩放，要自己乘 / Shadows ignore the canvas scale.
    g.shadowBlur = blur * this.density;
    g.shadowOffsetY = down * this.density;
  }

  // ---- 文字 / Words

  private lines(row: Row, room: number): string[] {
    if (!row.text) return [];
    const key = `${row.size}|${room}|${row.text}`;
    const known = this.broken.get(key);
    if (known) return known;
    const style = { ...row, room, size: this.p.scaled(row.size) };
    const out = wrapName(row.text, row.lines ?? 1, (s) => this.p.measureAt(s, style) <= room);
    this.broken.set(key, out);
    return out;
  }

  /** 从上往下排几段字，空的不占地方；`up` 时 y 是最下面。返回占了哪一段高度。
   *  Stacks rows from y down, or up to y with `up`; blank ones take no room. Returns the height used. */
  private stack(rows: readonly Row[], x: number, y: number, room: number, up = false): { top: number; bottom: number } {
    const { p } = this;
    const full = rows.map((row) => ({ row, lines: this.lines(row, room), lead: p.scaled(row.size) * LEAD })).filter((r) => r.lines.length);
    const tall = full.reduce((sum, { row, lines, lead }, i) => sum + lead * lines.length + (i ? (row.gap ?? 0) : 0), 0);
    const top = up ? y - tall : y;
    let at = top;
    full.forEach(({ row, lines, lead }, i) => {
      if (i) at += row.gap ?? 0;
      for (const line of lines) {
        const style: TextStyle = { ...row, room };
        if (row.tape) {
          const fit = p.measure(line, style);
          const wide = p.measureAt(fit.text, { ...style, size: fit.size });
          p.fill(row.tape, { x: x - 20, y: at, w: wide + 40, h: lead + 1 });
        }
        p.text(line, x, at + lead * 0.8, style);
        at += lead;
      }
    });
    return { top, bottom: top + tall };
  }

  private heading(size: number, lines: number, over: Partial<Row> = {}): Row[] {
    const { look, ink } = this;
    return [
      { text: look.title, size, color: ink.ink, serif: true, weight: 600, lines, ...over },
      { text: look.subtitle, size: 34, color: ink.soft, gap: 22, align: over.align },
    ];
  }

  private words(w: SingleWords, size: number, lines: number, over: Partial<Row> = {}): Row[] {
    const { ink } = this;
    const { align } = over;
    return [
      { text: w.name, size, color: ink.ink, serif: true, weight: 600, lines, ...over },
      { text: w.otherName, size: 38, color: ink.soft, serif: this.look.style !== "quick", gap: 10, align },
      { text: [w.date, w.place].filter(Boolean).join("  ·  "), size: 32, color: ink.soft, gap: 12, align },
    ];
  }

  // ---- 银幕和快闪：照片占满画面 / Cinema and quick cuts: the photo takes the whole frame

  private screen(now: ReelMoment) {
    const { p, ink, tall } = this;
    const { g } = p;
    const quick = this.look.style === "quick";
    for (const s of now.shots) {
      // 快闪一切过来先略大，马上收住 / A quick cut lands a little large and settles at once.
      const into = quick ? 1 - 0.85 * (1 - (1 - Math.min(1, s.into * 2.4)) ** 3) : s.into;
      this.layer(s.alpha, () => this.fullPhoto(this.shots[s.index].photo, into));
    }
    // 下面一直压暗一点，字才看得清；不跟着字淡入淡出，免得画面一闪一闪
    // The lower part stays a little darker for the words, whether they show or not, so nothing flickers.
    const shade = g.createLinearGradient(0, this.h * 0.58, 0, this.h);
    shade.addColorStop(0, "rgba(0,0,0,0)");
    shade.addColorStop(1, "rgba(0,0,0,.62)");
    p.fill(shade);
    const x = tall ? 84 : 110;
    const room = tall ? this.w - x - 170 : this.w * 0.62;
    // 竖屏让开平台的按钮 / Clear of the platforms' buttons in portrait.
    const bottom = tall ? this.h * 0.85 : this.h - 80;
    const { caption } = now;
    if (quick) {
      this.progress(now);
      const big = { serif: false, weight: 700, tape: ink.accent } as const;
      if (caption) this.layer(caption.alpha, () => this.stack(this.words(this.shots[caption.index].words, tall ? 92 : 84, 2, big), x, bottom, room, true));
      this.layer(now.title, () => this.stack(this.heading(tall ? 116 : 120, 3, big), x, bottom, room, true));
      return;
    }
    if (caption) {
      this.layer(caption.alpha, () => {
        this.shadow("rgba(0,0,0,.55)", 18);
        const { top, bottom: end } = this.stack(this.words(this.shots[caption.index].words, tall ? 78 : 68, 2), x, bottom, room, true);
        if (end > top) p.fill(ink.accent, { x: x - 30, y: top + 8, w: 5, h: end - top - 12 });
      });
    }
    this.layer(now.title, () => {
      if (!this.look.title) return;
      p.fill("rgba(8,8,8,.28)");
      this.shadow("rgba(0,0,0,.55)", 30);
      // 鸟多半在中间，标题竖屏放上面、横屏放下面 / Birds are mostly in the middle: the title goes above in portrait, below in landscape.
      const rows = this.heading(tall ? 104 : 112, 2, { align: "center" });
      const box = this.stack(rows, this.w / 2, tall ? this.h * 0.14 : this.h * 0.89, this.w * 0.84, !tall);
      p.fill(ink.accent, { x: this.w / 2 - 44, y: box.bottom + 20, w: 88, h: 5 });
    });
  }

  private fullPhoto(img: Picture, into: number) {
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

  /** 顶上一排小格，放到第几张就亮到第几格 / A row of marks at the top, lit as far as the reel has got. */
  private progress(now: ReelMoment) {
    const n = this.shots.length;
    const { index, into } = now.shots[now.shots.length - 1];
    const [x, y, gap] = [this.tall ? 64 : 110, this.tall ? this.h * 0.065 : 56, 8];
    const w = (this.w - 2 * x - gap * (n - 1)) / n;
    for (let i = 0; i < n; i++) {
      const at = { x: x + i * (w + gap), y, w, h: 6 };
      this.p.fill("rgba(255,255,255,.35)", at);
      const lit = i < index ? 1 : i === index && !now.title ? into : 0;
      if (lit) this.p.fill(this.ink.accent, { ...at, w: w * lit });
    }
  }

  // ---- 画展和图鉴：照片装裱起来，字在照片外面 / Gallery and field guide: the photo is mounted, the words beside it

  /** 照片放在哪里，字从哪里开始；高低按这张照片自己排 / Where a photo and its words go, balanced for that photo. */
  private mount(img: Picture, beside: boolean): { photo: Rect; x: number; y: number; room: number } {
    const { p, w, h, tall } = this;
    const fit = (bw: number, bh: number) => {
      const k = Math.min(bw / img.width, bh / img.height);
      return [img.width * k, img.height * k];
    };
    if (beside) {
      const [room, gap] = [470, 80];
      const [pw, ph] = fit(w - 220 - room - gap, h - 200);
      const x = (w - pw - gap - room) / 2;
      const photo = { x, y: (h - ph) / 2, w: pw, h: ph };
      return { photo, x: x + pw + gap, y: photo.y + ph, room };
    }
    const label = p.scaled(tall ? 290 : 190);
    const gap = tall ? 60 : 34;
    const [from, to] = tall ? [170, h * 0.855] : [70, h - 50];
    const [pw, ph] = fit(w - (tall ? 160 : 300), Math.min(tall ? 940 : 720, to - from - gap - label));
    const top = from + (to - from - ph - gap - label) / 2;
    const x = (w - pw) / 2;
    // 字从照片左边起；居中的字另算 / Words start at the photo's left edge; centred ones have their own middle.
    const side = this.look.style === "gallery" ? x : tall ? 80 : 150;
    return { photo: { x, y: top, w: pw, h: ph }, x: side, y: top + ph + gap, room: w - side - (tall ? 80 : 150) };
  }

  /** 第一张的字要等标题走了才出来，最后一张的要在片尾前走 / The first words wait for the title and the last leave before the end. */
  private wallWords(now: ReelMoment, { index, into }: { index: number; into: number }): number {
    if (now.title > 0) return 0;
    const edge = (index === 0 && into < 0.6) || (index === this.shots.length - 1 && into > 0.4);
    return edge ? (now.caption?.index === index ? now.caption.alpha : 0) : 1;
  }

  /** 白墙上一张接一张，镜头横着走过去 / Photos along a white wall, with the camera walking past them. */
  private gallery(now: ReelMoment) {
    const { p, ink, w, tall } = this;
    const { g } = p;
    p.fill(ink.ground);
    // 墙面上亮下暗，像有顶灯 / Lighter above, as if lit from the ceiling.
    const light = g.createLinearGradient(0, 0, 0, this.h);
    light.addColorStop(0, "rgba(255,255,255,.55)");
    light.addColorStop(0.55, "rgba(255,255,255,0)");
    light.addColorStop(1, "rgba(70,58,38,.14)");
    p.fill(light);
    const gone = now.shots.length > 1 ? now.shots[1].alpha : 0;
    now.shots.forEach((s, i) => {
      const { photo, words } = this.shots[s.index];
      const at = this.mount(photo, !tall);
      g.save();
      g.translate(now.shots.length > 1 ? (i === 0 ? -gone : 1 - gone) * w : 0, 0);
      g.save();
      this.shadow("rgba(50,42,28,.38)", 44, 20);
      p.fill("#000", at.photo);
      g.restore();
      g.drawImage(photo, at.photo.x, at.photo.y, at.photo.w, at.photo.h);
      const write = (rows: Row[]) => {
        const box = this.stack(rows, at.x, at.y, at.room, !tall);
        if (box.bottom > box.top && !tall) p.fill(ink.accent, { x: at.x, y: box.top - 30, w: 56, h: 5 });
      };
      this.layer(this.wallWords(now, s), () => write(this.words(words, tall ? 74 : 60, tall ? 2 : 3)));
      if (s.index === 0) this.layer(now.title, () => write(this.heading(tall ? 92 : 76, tall ? 2 : 3)));
      g.restore();
    });
  }

  /** 墨绿的书页，细框，一切居中 / Pages of a dark green book: a fine frame and everything centred. */
  private guide(now: ReelMoment) {
    const { p, ink, w, h, tall } = this;
    const { g } = p;
    p.fill(ink.ground);
    const edge = tall ? 40 : 28;
    g.strokeStyle = "rgba(221,154,91,.55)";
    g.lineWidth = 2;
    g.strokeRect(edge, edge, w - 2 * edge, h - 2 * edge);
    g.strokeRect(edge + 10, edge + 10, w - 2 * edge - 20, h - 2 * edge - 20);
    const on = now.shots[now.shots.length - 1].alpha;
    now.shots.forEach((s, i) => {
      const { photo } = this.shots[s.index];
      const r = this.mount(photo, false).photo;
      // 两张大小不同，旧的要同时淡出 / The two differ in size, so the old one fades out meanwhile.
      this.layer(now.shots.length > 1 ? (i === 0 ? 1 - on : on) : 1, () => {
        p.fill(ink.ink, { x: r.x - 10, y: r.y - 10, w: r.w + 20, h: r.h + 20 });
        g.drawImage(photo, r.x, r.y, r.w, r.h);
      });
    });
    const write = (index: number, rows: Row[]) => {
      const at = this.mount(this.shots[index].photo, false);
      this.stack(rows, w / 2, at.y, at.room);
    };
    const { caption } = now;
    const align = "center" as const;
    if (caption) {
      this.layer(caption.alpha, () => {
        const number: Row = { text: `No. ${caption.index + 1}`, size: 28, color: ink.accent, serif: true, italic: true, align };
        const [name, other, rest] = this.words(this.shots[caption.index].words, tall ? 70 : 56, tall ? 2 : 1, { align, gap: 0 });
        // 横屏高度不够，后两行并成一行 / Landscape is short of height, so the last two share a line.
        const tail = tall ? [other, rest] : [{ ...rest, text: [other.text, rest.text].filter(Boolean).join("  ·  ") }];
        write(caption.index, [number, name, ...tail]);
      });
    }
    this.layer(now.title, () => write(0, this.heading(tall ? 88 : 72, tall ? 2 : 1, { align })));
  }

  private signature() {
    const { p, look, ink } = this;
    if (!look.author && !look.appName) return;
    const quick = look.style === "quick";
    p.fill(quick ? ink.accent : this.mounted ? ink.ground : "rgba(8,8,8,.62)");
    if (look.style === "cinema") this.shadow("rgba(0,0,0,.55)", 20);
    const room = this.w * 0.8;
    const align = "center" as const;
    const y = this.h * 0.5;
    const color = ink.ink;
    const top: Row = { text: look.author, size: quick ? 84 : 64, color, serif: !quick, weight: quick ? 700 : 400, lines: 2, align };
    const author = this.stack([top], this.w / 2, y, room, true);
    if (look.author && look.appName) p.fill(quick ? color : ink.accent, { x: this.w / 2 - 30, y: y + 20, w: 60, h: 4 });
    this.stack([{ text: look.appName, size: 32, color: quick ? color : ink.soft, align }], this.w / 2, author.bottom + 44, room);
  }
}
