/**
 * 分享卡的画法。预览和导出走同一套，只差画布大小；坐标一律按导出尺寸写。
 * 这里只拿得到要写在卡上的字，拿不到坐标和地点备注。
 *
 * Paints the share cards. The preview and the export share this code and differ only in canvas size;
 * every coordinate is in exported pixels. It is handed the words to print and never sees coordinates
 * or place notes.
 */
import {
  coverCrop,
  faceAlias,
  fitText,
  gridCells,
  ownName,
  wrapName,
  type CardShape,
  type CardSize,
  type CardTone,
  type Focus,
  type HanFace,
  type LatinFace,
  type Rect,
  type SingleStyle,
  type SingleWords,
  type YearStyle,
  type YearWords,
} from "./shareCard";

export const CARD_SIZE: Record<CardShape, [number, number]> = { portrait: [1500, 2000], landscape: [2000, 1500] };

export type Picture = HTMLImageElement | HTMLCanvasElement;

export type Card =
  | { kind: "single"; style: SingleStyle; photo: Picture; focus: Focus; swatches: string[]; /** 羽色款的底色是第几个 / Which swatch is the ground. */ ground: number; words: SingleWords }
  | { kind: "year"; style: YearStyle; photos: Picture[]; words: YearWords };

/** 字用什么字体、多大 / The faces and size of the words. */
export interface TextLook {
  /** 界面字体 / The interface font. */
  font: string;
  han: HanFace;
  latin: LatinFace;
  size: CardSize;
}

export interface CardLook extends TextLook {
  shape: CardShape;
  tone: CardTone;
  author: string;
  /** 空就不画 / Blank to omit. */
  appName: string;
}

/** 两个系统各有的字体，前面没有的自动用后面的 / Faces found on either system; a missing one gives way to the next. */
const LATIN = {
  poppins: '"Poppins"',
  palatino: '"Palatino", "Palatino Linotype", "Book Antiqua"',
  georgia: '"Georgia"',
};
const HAN = {
  sans: '"PingFang SC", "PingFang TC", "Microsoft YaHei", "Microsoft JhengHei"',
  song: '"Songti SC", "Songti TC", "Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "STZhongsong", "SimSun"',
  kai: '"Kaiti SC", "Kaiti TC", "STKaiti", "KaiTi", "DFKai-SB"',
};

const pickFace = (face: string, known: Record<string, string>): string | undefined => known[face];

/** 自己的字体缺字时，由款式的字体补上。英文字体排在前面，它没有汉字，汉字就落到后面的中文字体。
 *  The style's own faces fill in what the user's font lacks. The Latin face comes first; it has no Chinese, so Chinese falls through to the face after it. */
function family(look: TextLook, serif: boolean): string {
  const mine = [look.latin, look.han].map((f) => ownName(f)).map((n) => n && `"${faceAlias(n)}"`);
  const latin = pickFace(look.latin, LATIN) ?? (serif ? LATIN.palatino : mine[1] || look.han !== "auto" ? LATIN.poppins : null);
  const han = pickFace(look.han, HAN) ?? (serif ? HAN.song : null);
  return [mine[0], latin, mine[1], han, serif ? "serif" : look.font].filter(Boolean).join(", ");
}

const SCALE: Record<CardSize, number> = { small: 0.88, standard: 1, large: 1.2 };

interface Palette {
  paper: string;
  ink: string;
  soft: string;
  line: string;
  accent: string;
}
const PALETTE: Record<"plain" | "book" | "tree", Record<CardTone, Palette>> = {
  plain: {
    light: { paper: "#f3f1ec", ink: "#1b1a18", soft: "#77726a", line: "#cfcac0", accent: "#b4472e" },
    dark: { paper: "#141414", ink: "#f1eee8", soft: "#98938a", line: "#3a3835", accent: "#e2a15c" },
  },
  book: {
    light: { paper: "#ece3cf", ink: "#26392f", soft: "#6d745f", line: "#b3aa8d", accent: "#a8452c" },
    dark: { paper: "#1c2a24", ink: "#ece3cf", soft: "#a3ab93", line: "#4b5d50", accent: "#dd9a5b" },
  },
  tree: {
    light: { paper: "#e6ebe0", ink: "#17362a", soft: "#5c7566", line: "#b5c5b3", accent: "#1f8a5c" },
    dark: { paper: "#0c1713", ink: "#e9f3ea", soft: "#84a092", line: "#24382f", accent: "#6fe0a0" },
  },
};

type Align = "left" | "center" | "right";
export interface TextStyle {
  size: number;
  color: string;
  room: number;
  serif?: boolean;
  weight?: number;
  italic?: boolean;
  align?: Align;
  /** 字距，按字号的比例 / Letter spacing, as a share of the size. */
  track?: number;
  min?: number;
  /** 大数字、刊头这类按版面定大小的，不随文字大小变 / Sized by the layout, so the text size leaves it alone. */
  fixed?: boolean;
}

/** 画布加上几件反复要做的事 / The canvas with the few things every card needs. */
export class Pen {
  constructor(
    readonly g: CanvasRenderingContext2D,
    readonly w: number,
    readonly h: number,
    private readonly look: TextLook,
  ) {}

  /** 按选的文字大小折算，行距也要用它 / Scaled to the chosen text size; line spacing needs it too. */
  scaled(n: number) {
    return n * SCALE[this.look.size];
  }

  private face(size: number, s: TextStyle) {
    return `${s.italic ? "italic " : ""}${s.weight ?? 400} ${size}px ${family(this.look, !!s.serif)}`;
  }

  private width(text: string, size: number, s: TextStyle) {
    this.g.font = this.face(size, s);
    return this.g.measureText(text).width + (s.track ?? 0) * size * Math.max(0, [...text].length - 1);
  }

  measureAt(text: string, s: TextStyle) {
    return this.width(text, s.size, s);
  }

  measure(text: string, s: TextStyle) {
    const size = s.fixed ? s.size : this.scaled(s.size);
    return fitText(text, size, s.min ?? size * 0.55, s.room, (str, size) => this.width(str, size, s));
  }

  /** 画一行，放不下就缩小再截断；返回实际宽度 / One line, shrunk then cut to fit; returns its width. */
  text(text: string, x: number, y: number, s: TextStyle): number {
    if (!text) return 0;
    const { g } = this;
    const fit = this.measure(text, s);
    const wide = this.width(fit.text, fit.size, s);
    const left = s.align === "center" ? x - wide / 2 : s.align === "right" ? x - wide : x;
    g.fillStyle = s.color;
    g.textAlign = "left";
    g.textBaseline = "alphabetic";
    if (!s.track) {
      g.fillText(fit.text, left, y);
    } else {
      let at = left;
      for (const ch of fit.text) {
        g.fillText(ch, at, y);
        at += g.measureText(ch).width + s.track * fit.size;
      }
    }
    return wide;
  }

  fill(color: string | CanvasGradient, r: Rect = { x: 0, y: 0, w: this.w, h: this.h }) {
    this.g.fillStyle = color;
    this.g.fillRect(r.x, r.y, r.w, r.h);
  }

  rule(x1: number, y1: number, x2: number, y2: number, color: string, width = 2) {
    const { g } = this;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(x1, y1);
    g.lineTo(x2, y2);
    g.stroke();
  }

  photo(img: Picture, r: Rect, focus: Focus = { x: 0.5, y: 0.45 }) {
    const c = coverCrop(img.width, img.height, r, focus);
    this.g.imageSmoothingQuality = "high";
    this.g.drawImage(img, c.x, c.y, c.w, c.h, r.x, r.y, r.w, r.h);
  }

  clipped(path: () => void, draw: () => void) {
    const { g } = this;
    g.save();
    g.beginPath();
    path();
    g.clip();
    draw();
    g.restore();
  }
}

const PLATE_WINDOW: Record<CardShape, Rect> = {
  portrait: { x: 210, y: 190, w: 1080, h: 1120 },
  landscape: { x: 150, y: 150, w: 940, h: 1200 },
};

/** 照片被裁进哪一块；影展整张都在，没有可挪的 / Where the photo is cropped to. The gallery shows all of it. */
export function singleCell(style: Exclude<SingleStyle, "gallery">, shape: CardShape): Rect {
  const [w, h] = CARD_SIZE[shape];
  if (style === "cover") return { x: 0, y: 0, w, h };
  if (style === "plate") return PLATE_WINDOW[shape];
  return shape === "portrait" ? { x: 0, y: 0, w, h: 1330 } : { x: 0, y: 0, w: 1290, h };
}

/** 亮底用深字，暗底用浅字 / Dark words on light grounds and light words on dark ones. */
export function inkOn(hex: string): { ink: string; soft: string } {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.3
    ? { ink: "#14130f", soft: "rgba(20,19,15,.72)" }
    : { ink: "#ffffff", soft: "rgba(255,255,255,.78)" };
}

const statLines = (t: YearWords) => [t.fresh, ...t.stats].filter(Boolean);
const joined = (...parts: string[]) => parts.filter(Boolean).join("  ·  ");
const hasHan = (s: string) => /\p{Script=Han}/u.test(s);

/** 署名在左，软件名在右，各占一半，永远碰不到 / Signature left, app right; half each, so they never meet. */
function signOff(p: Pen, look: CardLook, x: number, y: number, room: number, color: string, size = 30) {
  const both = look.author && look.appName;
  const half = both ? room / 2 - 20 : room;
  p.text(look.author, x, y, { size, color, room: half, track: 0.04, min: 16 });
  p.text(look.appName, x + room, y, { size: size * 0.85, color, room: half, align: "right", track: 0.04, min: 14 });
}

/** 影展：整张照片不裁，像装裱好挂在墙上 / Gallery: the whole photo, mounted as if hung on a wall. */
function gallery(p: Pen, card: Card & { kind: "single" }, look: CardLook) {
  const c = PALETTE.plain[look.tone];
  const { words: t, photo } = card;
  p.fill(c.paper);
  const tall = look.shape === "portrait";
  const box: Rect = tall ? { x: 110, y: 110, w: 1280, h: 1390 } : { x: 110, y: 110, w: 1290, h: 1280 };
  const k = Math.min(box.w / photo.width, box.h / photo.height);
  const w = photo.width * k;
  const h = photo.height * k;
  const r: Rect = { x: tall ? box.x + (box.w - w) / 2 : box.x, y: tall ? box.y + (box.h - h) * 0.5 : box.y + (box.h - h) / 2, w, h };
  const { g } = p;
  // 阴影不跟着画布缩放，要自己乘 / Shadows ignore the canvas scale.
  const d = g.getTransform().a;
  g.save();
  g.shadowColor = look.tone === "light" ? "rgba(50,42,28,.30)" : "rgba(0,0,0,.7)";
  g.shadowBlur = 30 * d;
  g.shadowOffsetY = 12 * d;
  p.fill("#000", r);
  g.restore();
  p.photo(photo, r);
  const details = [joined(t.date, t.place), t.gear, t.exposure].filter(Boolean);
  if (tall) {
    const room = box.w;
    const names = details.length ? 660 : room;
    let y = 1690;
    p.text(t.name, 110, y, { size: 92, serif: true, weight: 600, color: c.ink, room: names });
    p.text(t.otherName, 110, (y += 66), { size: 42, serif: true, italic: !hasHan(t.otherName), color: c.ink, room: names });
    p.text(t.sci, 110, y + 52, { size: 32, serif: true, italic: true, color: c.soft, room: names });
    details.forEach((line, i) => p.text(line, 1390, 1664 + i * 56, { size: 32, color: c.soft, room: 590, align: "right", min: 20 }));
    signOff(p, look, 110, 1905, room, c.soft);
  } else {
    const x = Math.max(box.x + w + 70, 1100);
    const room = 1890 - x;
    const top = r.y + 34;
    p.rule(x, r.y + 2, x + 64, r.y + 2, c.accent, 5);
    let y = top + 78;
    const lines = wrapName(t.name, 2, (s) => widthOf(p, s, p.scaled(76), 600) <= room);
    for (const line of lines) {
      p.text(line, x, y, { size: 76, serif: true, weight: 600, color: c.ink, room });
      y += p.scaled(88);
    }
    p.text(t.otherName, x, y - 12, { size: 38, serif: true, italic: !hasHan(t.otherName), color: c.ink, room });
    const last = y + (t.otherName ? 40 : -12);
    p.text(t.sci, x, last, { size: 29, serif: true, italic: true, color: c.soft, room });
    const tail = [t.date, t.place, t.gear, t.exposure, look.author].filter(Boolean);
    // 照片很扁时，这几行往下让 / Beside a very wide photo these lines move down.
    const bottom = Math.max(r.y + r.h, 1060, last + 80 + (tail.length - 1) * 52);
    tail.forEach((line, i) => p.text(line, x, bottom - (tail.length - 1 - i) * 52, { size: 30, color: c.soft, room, min: 16 }));
    p.text(look.appName, 1890, 1450, { size: 22, color: c.soft, room: 600, align: "right", track: 0.04 });
  }
}

/** 一行有多宽，不缩放 / How wide a line is, at exactly this size. */
function widthOf(p: Pen, text: string, size: number, weight: number, serif = true) {
  return p.measureAt(text, { size, weight, serif, color: "", room: 0 });
}

/** 封面：照片铺满，鸟名像杂志刊头一样撑满上方；鸟多半在中间偏下，上面是背景。
 *  Cover: the photo fills the card with the name across the top like a masthead. Birds mostly sit at
 *  or below the middle, so the top is background. */
function cover(p: Pen, card: Card & { kind: "single" }, look: CardLook) {
  const { words: t } = card;
  const { g, w, h } = p;
  p.photo(card.photo, singleCell("cover", look.shape), card.focus);
  const dark = look.tone === "dark";
  const shade = dark ? "8,10,9" : "247,244,237";
  const ink = dark ? "#fff" : "#171613";
  const m = 90;
  const room = w - 2 * m;
  const big = look.shape === "portrait" ? 300 : 200;
  const sizeFor = (s: string) => Math.min(big, (100 * room) / widthOf(p, s, 100, 700));
  // 一行太小就拆两行 / Two lines when one would be too small.
  const lines = sizeFor(t.name) >= 150 ? [t.name] : wrapName(t.name, 2, (s) => widthOf(p, s, 150, 700) <= room);
  const size = Math.min(...lines.map(sizeFor));
  const lead = size * 1.02;
  const first = 86 + size * 0.84;
  const last = first + lead * (lines.length - 1);
  const under = last + Math.max(p.scaled(74), size * 0.42);
  const head = g.createLinearGradient(0, 0, 0, under + 260);
  head.addColorStop(0, `rgba(${shade},.72)`);
  head.addColorStop(0.55, `rgba(${shade},.4)`);
  head.addColorStop(1, `rgba(${shade},0)`);
  p.fill(head, { x: 0, y: 0, w, h: under + 260 });
  const foot = g.createLinearGradient(0, h - 420, 0, h);
  foot.addColorStop(0, `rgba(${shade},0)`);
  foot.addColorStop(1, `rgba(${shade},.82)`);
  p.fill(foot, { x: 0, y: h - 420, w, h: 420 });
  lines.forEach((line, i) => p.text(line, m, first + lead * i, { size, serif: true, weight: 700, color: ink, room, min: 60, fixed: true }));
  const sub = p.text(t.otherName, m + 6, under, { size: 52, serif: true, italic: !hasHan(t.otherName), color: ink, room: t.sci ? room * 0.56 : room });
  p.text(t.sci, sub ? w - m : m + 6, under, { size: 38, serif: true, italic: true, color: ink, room: room * 0.4, align: sub ? "right" : "left" });
  const left = joined(t.date, t.place);
  const right = joined(t.gear, t.exposure);
  const facts = left || right;
  const base = h - 84;
  if (facts) {
    const y = look.author || look.appName ? base - 84 : base;
    p.text(left, m, y, { size: 33, color: ink, room: right ? room * 0.38 : room, min: 20 });
    p.text(right, left ? w - m : m, y, { size: 33, color: ink, room: left ? room * 0.58 : room, align: left ? "right" : "left", min: 20 });
    if (y !== base) p.rule(m, y + 30, w - m, y + 30, ink, 2);
  }
  signOff(p, look, m, base, room, ink);
}

function swatchRow(p: Pen, swatches: string[], x: number, y: number, r: number, gap: number, ring: string) {
  const { g } = p;
  swatches.forEach((color, i) => {
    g.beginPath();
    g.arc(x + r + i * (2 * r + gap), y, r, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.strokeStyle = ring;
    g.lineWidth = 2;
    g.stroke();
  });
}

/** 图鉴：旧图谱的一页，拱窗、学名和羽色 / Plate: a page of an old guide, with an arched window. */
function plate(p: Pen, card: Card & { kind: "single" }, look: CardLook) {
  const c = PALETTE.book[look.tone];
  const { words: t, swatches } = card;
  const { g, w, h } = p;
  p.fill(c.paper);
  g.strokeStyle = c.ink;
  g.lineWidth = 3;
  g.strokeRect(54, 54, w - 108, h - 108);
  g.lineWidth = 1.5;
  g.strokeRect(68, 68, w - 136, h - 136);
  const tall = look.shape === "portrait";
  const r = PLATE_WINDOW[look.shape];
  const arch = (d: number) => {
    const rad = r.w / 2 + d;
    g.moveTo(r.x - d, r.y + r.h + d);
    g.lineTo(r.x - d, r.y + r.w / 2);
    g.arc(r.x + r.w / 2, r.y + r.w / 2, rad, Math.PI, 0);
    g.lineTo(r.x + r.w + d, r.y + r.h + d);
    g.closePath();
  };
  p.clipped(() => arch(0), () => p.photo(card.photo, r, card.focus));
  g.beginPath();
  arch(16);
  g.strokeStyle = c.ink;
  g.lineWidth = 2;
  g.stroke();
  const facts = [joined(t.date, t.place), t.gear, t.exposure].filter(Boolean);
  const dots = swatches.length * 44 + (swatches.length - 1) * 14;
  if (tall) {
    const mid = w / 2;
    p.text(t.taxon, mid, 138, { size: 26, color: c.soft, room: 1100, align: "center", track: 0.12 });
    let y = 1462;
    p.text(t.name, mid, y, { size: 104, serif: true, weight: 600, color: c.ink, room: 1200, align: "center", track: hasHan(t.name) ? 0.08 : 0 });
    p.text(t.otherName, mid, (y += 70), { size: 44, serif: true, color: c.ink, room: 1200, align: "center" });
    if (t.sci) p.text(t.sci, mid, (y += 56), { size: 38, serif: true, italic: true, color: c.accent, room: 1200, align: "center" });
    swatchRow(p, swatches, mid - dots / 2, 1660, 22, 14, c.line);
    facts.forEach((line, i) => p.text(line, mid, 1750 + i * 44, { size: 29, color: c.soft, room: 1200, align: "center", min: 17 }));
    signOff(p, look, 110, 1902, w - 220, c.soft, 28);
  } else {
    const x = 1190;
    const room = 1850 - x;
    p.text(t.taxon, x, 212, { size: 26, color: c.soft, room, track: 0.08, min: 16 });
    p.rule(x, 246, x + room, 246, c.line);
    let y = 400;
    const lines = wrapName(t.name, 2, (s) => widthOf(p, s, p.scaled(96), 600) <= room);
    for (const line of lines) {
      p.text(line, x, y, { size: 96, serif: true, weight: 600, color: c.ink, room });
      y += p.scaled(108);
    }
    p.text(t.otherName, x, y - 26, { size: 44, serif: true, color: c.ink, room });
    p.text(t.sci, x, y + (t.otherName ? 32 : -26), { size: 38, serif: true, italic: true, color: c.accent, room });
    swatchRow(p, swatches, x, y + 134, 26, 16, c.line);
    const rows = [t.date, t.place, t.gear, t.exposure].filter(Boolean);
    rows.forEach((line, i) => {
      const at = 1262 - (rows.length - 1 - i) * 62;
      p.rule(x, at - 42, x + room, at - 42, c.line, 1.5);
      p.text(line, x, at, { size: 27, color: c.ink, room, min: 17 });
    });
    signOff(p, look, x, 1350, room, c.soft, 28);
  }
}

/** 羽色：底色和色条都取自这只鸟 / Plumage: the ground and the bars are the bird's own colours. */
function plumage(p: Pen, card: Card & { kind: "single" }, look: CardLook) {
  const { words: t, swatches } = card;
  const ground = swatches[card.ground] ?? swatches[0] ?? "#2b2b2b";
  const others = swatches.filter((s) => s !== ground);
  const { ink, soft } = inkOn(ground);
  const { w, h } = p;
  p.fill(ground);
  const tall = look.shape === "portrait";
  if (tall) {
    p.photo(card.photo, singleCell("plumage", look.shape), card.focus);
    others.forEach((color, i, all) => p.fill(color, { x: (w / all.length) * i, y: 1330, w: w / all.length + 1, h: 64 }));
    const m = 96;
    const room = w - 2 * m;
    p.text(t.name, m, 1560, { size: 132, weight: 700, color: ink, room, min: 64 });
    const second = 1560 + Math.max(74, p.scaled(74));
    const sub = p.text(t.otherName, m, second, { size: 46, weight: 500, color: ink, room: t.sci ? room * 0.56 : room });
    p.text(t.sci, sub ? w - m : m, second, { size: 34, serif: true, italic: true, color: soft, room: room * 0.4, align: sub ? "right" : "left" });
    p.rule(m, 1690, w - m, 1690, ink, 3);
    const facts = [joined(t.date, t.place), joined(t.gear, t.exposure)].filter(Boolean);
    facts.forEach((line, i) => p.text(line, m, 1756 + i * 52, { size: 33, color: soft, room, min: 17 }));
    signOff(p, look, m, 1910, room, ink);
  } else {
    p.photo(card.photo, singleCell("plumage", look.shape), card.focus);
    others.forEach((color, i, all) => p.fill(color, { x: 1290, y: (h / all.length) * i, w: 56, h: h / all.length + 1 }));
    const x = 1416;
    const room = w - 84 - x;
    const lines = wrapName(t.name, 3, (s) => widthOf(p, s, p.scaled(88), 700, false) <= room);
    let y = 190;
    for (const line of lines) {
      p.text(line, x, y, { size: 92, weight: 700, color: ink, room, min: 50 });
      y += p.scaled(104);
    }
    p.text(t.otherName, x, y - 24, { size: 38, weight: 500, color: ink, room });
    p.text(t.sci, x, y + (t.otherName ? 28 : -24), { size: 31, serif: true, italic: true, color: soft, room });
    const rows = [t.date, t.place, t.gear, t.exposure].filter(Boolean);
    rows.forEach((line, i) => p.text(line, x, 1270 - (rows.length - 1 - i) * 48, { size: 26, color: soft, room, min: 16 }));
    p.rule(x, 1316, x + room, 1316, ink, 3);
    p.text(look.author, x, 1368, { size: 26, color: ink, room });
    p.text(look.appName, x, look.author ? 1410 : 1368, { size: 22, color: soft, room });
  }
}

/** 年度卡里每张照片的框，界面靠它知道点了哪张 / The frame of each photo, for finding which was clicked. */
export function yearCells(style: YearStyle, n: number, shape: CardShape): Rect[] {
  const [w, h] = CARD_SIZE[shape];
  const tall = shape === "portrait";
  if (style === "mosaic") return gridCells(n, tall ? { x: 0, y: 640, w, h: h - 640 } : { x: 680, y: 0, w: w - 680, h }, 10);
  if (style === "rings") {
    const { cx, cy, r } = ringCentre(shape);
    const d = Math.min(330, (2 * Math.PI * r) / Math.max(n, 1) - 26);
    return Array.from({ length: n }, (_, i) => {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      return { x: cx + Math.cos(a) * r - d / 2, y: cy + Math.sin(a) * r - d / 2, w: d, h: d };
    });
  }
  const shown = Math.min(n, 3);
  return tall
    ? gridRowCells(shown, { x: 96, y: 560, w: w - 192, h: 460 }, 14)
    : Array.from({ length: shown }, (_, i) => ({ x: 96, y: 96 + i * ((1308 - 28) / shown + 14), w: 620, h: (1308 - 28) / shown }));
}

const gridRowCells = (n: number, a: Rect, gap: number): Rect[] =>
  Array.from({ length: n }, (_, i) => ({ x: a.x + i * ((a.w - gap * (n - 1)) / n + gap), y: a.y, w: (a.w - gap * (n - 1)) / n, h: a.h }));

const ringCentre = (shape: CardShape) => (shape === "portrait" ? { cx: 750, cy: 985, r: 530 } : { cx: 1230, cy: 750, r: 530 });

/** 拼图：照片贴着边铺满，旁边一个大数字 / Mosaic: photos to the very edge beside one huge number. */
function mosaic(p: Pen, card: Card & { kind: "year" }, look: CardLook) {
  const c = PALETTE.plain[look.tone];
  const { words: t, photos } = card;
  p.fill(c.paper);
  const cells = yearCells("mosaic", photos.length, look.shape);
  cells.forEach((r, i) => p.photo(photos[i], r));
  if (look.shape === "portrait") {
    p.text(t.title, 90, 150, { size: 60, weight: 600, color: c.ink, room: 800 });
    const n = p.text(t.species, 74, 545, { size: 430, weight: 700, color: c.ink, room: 640, fixed: true, min: 60 });
    p.text(t.unit, 74 + n + 30, 545, { size: 64, weight: 500, color: c.accent, room: 796 - n });
    statLines(t).forEach((line, i) => p.text(line, 1410, 150 + i * 56, { size: 36, color: c.ink, room: 560, align: "right" }));
    p.text(joined(look.author, look.appName), 1410, 545, { size: 28, color: c.soft, room: 480, align: "right", min: 15 });
  } else {
    p.text(t.title, 84, 170, { size: 60, weight: 600, color: c.ink, room: 540 });
    p.text(t.species, 70, 620, { size: 400, weight: 700, color: c.ink, room: 560, fixed: true, min: 60 });
    p.text(t.unit, 84, 720, { size: 64, weight: 500, color: c.accent, room: 540 });
    p.rule(84, 800, 148, 800, c.accent, 5);
    statLines(t).forEach((line, i) => p.text(line, 84, 890 + i * 60, { size: 38, color: c.ink, room: 540 }));
    p.text(look.author, 84, 1370, { size: 28, color: c.soft, room: 540 });
    p.text(look.appName, 84, 1414, { size: 24, color: c.soft, room: 540 });
  }
}

/** 年轮：照片围成一圈，中间是各月的鸟种数 / Rings: photos in a circle around the months. */
function rings(p: Pen, card: Card & { kind: "year" }, look: CardLook) {
  const c = PALETTE.tree[look.tone];
  const { words: t, photos } = card;
  const { g, w, h } = p;
  p.fill(c.paper);
  const { cx, cy, r } = ringCentre(look.shape);
  const glow = g.createRadialGradient(cx, cy, 0, cx, cy, 980);
  glow.addColorStop(0, look.tone === "dark" ? "rgba(58,150,104,.30)" : "rgba(255,255,255,.85)");
  glow.addColorStop(1, look.tone === "dark" ? "rgba(58,150,104,0)" : "rgba(255,255,255,0)");
  p.fill(glow);
  // 年轮一圈圈往外，画到卡片边上为止 / Growth rings run outward until the card cuts them off.
  g.strokeStyle = c.line;
  for (let i = 0; i < 26; i++) {
    g.lineWidth = i % 5 === 0 ? 2.6 : 1.3;
    g.beginPath();
    for (let a = 0; a <= 120; a++) {
      const th = (a / 120) * Math.PI * 2;
      const rad = (236 + i * 42) * (1 + 0.012 * Math.sin(3 * th + i * 0.35) + 0.008 * Math.sin(5 * th - i * 0.2));
      g.lineTo(cx + Math.cos(th) * rad, cy + Math.sin(th) * rad);
    }
    g.stroke();
  }
  const cells = yearCells("rings", photos.length, look.shape);
  const inner = 222;
  const outer = (photos.length ? r - cells[0].w / 2 : r) - 28;
  const most = Math.max(1, ...t.bars.map((b) => b.species));
  // 一圈最多摆得下十八个标签，再多就隔几个写一个 / The ring has room for eighteen labels; beyond that some are left out.
  const every = Math.ceil(t.bars.length / 18);
  const thick = Math.min(26, ((Math.PI * 2 * inner) / t.bars.length) * 0.6);
  t.bars.forEach((b, i) => {
    const a = (i / t.bars.length) * Math.PI * 2 - Math.PI / 2;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const len = b.species ? 4 + (outer - inner - 17) * (b.species / most) : 0;
    g.lineCap = "round";
    if (len) p.rule(cx + cos * inner, cy + sin * inner, cx + cos * (inner + len), cy + sin * (inner + len), c.accent, thick);
    if (i % every || (i && t.bars.length - i < every)) return;
    p.text(b.label, cx + cos * (inner - 40), cy + sin * (inner - 40) + 9, { size: 25, color: b.species ? c.ink : c.soft, room: 70, align: "center", fixed: true });
  });
  g.lineCap = "butt";
  p.text(t.species, cx, cy + 44, { size: 190, weight: 700, color: c.ink, room: 270, align: "center", fixed: true, min: 60 });
  p.text(t.unit, cx, cy + 44 + Math.max(54, p.scaled(52)), { size: 38, weight: 500, color: c.accent, room: 220, align: "center" });
  cells.forEach((cell, i) => {
    const rad = cell.w / 2;
    p.clipped(() => g.arc(cell.x + rad, cell.y + rad, rad, 0, Math.PI * 2), () => p.photo(photos[i], cell));
    g.beginPath();
    g.arc(cell.x + rad, cell.y + rad, rad + 7, 0, Math.PI * 2);
    g.strokeStyle = c.accent;
    g.lineWidth = 4;
    g.stroke();
  });
  if (look.shape === "portrait") {
    p.text(t.title, 96, 190, { size: 96, weight: 700, color: c.ink, room: w - 192 });
    p.text(statLines(t).join("  ·  "), 96, h - 170, { size: 38, color: c.ink, room: w - 192 });
    signOff(p, look, 96, h - 96, w - 192, c.soft);
  } else {
    p.text(t.title, 96, 190, { size: 92, weight: 700, color: c.ink, room: 440 });
    statLines(t).forEach((line, i) => p.text(line, 96, 1180 + i * 58 - 58 * (statLines(t).length - 3), { size: 36, color: c.ink, room: 400 }));
    p.text(look.author, 96, 1376, { size: 26, color: c.soft, room: 440 });
    p.text(look.appName, 96, 1414, { size: 23, color: c.soft, room: 440 });
  }
}

/** 名录：把这一年见过的鸟全写出来 / Checklist: every bird of the year, by name. */
function checklist(p: Pen, card: Card & { kind: "year" }, look: CardLook) {
  const c = PALETTE.book[look.tone];
  const { words: t, photos } = card;
  const { w, h } = p;
  p.fill(c.paper);
  const tall = look.shape === "portrait";
  yearCells("checklist", photos.length, look.shape).forEach((r, i) => p.photo(photos[i], r));
  const x = tall ? 96 : 800;
  const room = w - 96 - x;
  const top = tall ? 96 : 96;
  p.rule(x, top, x + room, top, c.ink, 6);
  p.text(t.title, x, top + 92, { size: 62, serif: true, weight: 600, color: c.ink, room: room * 0.6 });
  statLines(t).forEach((line, i) => p.text(line, x + room, top + 66 + i * 50, { size: 32, color: c.soft, room: room * 0.38, align: "right" }));
  if (t.fresh) {
    // 下面鸟名前的圆点就是这个意思 / Explains the dots before the names below.
    const { size } = p.measure(t.fresh, { size: 32, color: "", room: room * 0.38 });
    dot(p, x + room - widthOf(p, t.fresh, size, 400, false) - 22, top + 55, 7, c.accent);
  }
  const n = p.text(t.species, x - 6, top + 400, { size: 340, serif: true, weight: 600, color: c.ink, room: room * 0.62, fixed: true, min: 60 });
  p.text(t.unit, x + n + 24, top + 400, { size: 60, serif: true, color: c.accent, room: room - n - 24 });
  const area: Rect = { x, y: tall ? 1070 : 560, w: room, h: (tall ? h - 180 : h - 170) - (tall ? 1070 : 560) };
  p.rule(x, area.y - 16, x + room, area.y - 16, c.ink, 2);
  nameColumns(p, t, area, c);
  p.rule(x, h - 150, x + room, h - 150, c.ink, 2);
  signOff(p, look, x, h - 98, room, c.soft, 28);
}

function dot(p: Pen, x: number, y: number, r: number, color: string) {
  p.g.beginPath();
  p.g.arc(x, y, r, 0, Math.PI * 2);
  p.g.fillStyle = color;
  p.g.fill();
}

/** 再小就看不清 / Smaller than this cannot be read. */
const LEAST_NAME = 17;

function nameColumns(p: Pen, t: YearWords, area: Rect, c: Palette) {
  const total = t.names.length;
  if (!total) return;
  const long = Math.max(...t.names.map((n) => widthOf(p, n.name, 100, 400))) / 100;
  // 在放得下的前提下取最大的字 / The largest size at which everything fits.
  let best = { size: 0, cols: 1, rows: total };
  for (let cols = 1; cols <= 8; cols++) {
    const rows = Math.ceil(total / cols);
    const wide = (area.w / cols - 24) / (long + 0.7);
    if (cols > 1 && wide < LEAST_NAME) break;
    const size = Math.min(p.scaled(44), area.h / rows / 1.5, wide);
    if (size > best.size) best = { size, cols, rows };
  }
  const size = Math.max(LEAST_NAME, best.size);
  const { cols } = best;
  const step = Math.min(size * 1.85, area.h / Math.ceil(total / cols));
  const fits = Math.max(1, Math.floor(area.h / Math.max(step, size * 1.35)));
  const shown = total > fits * cols ? fits * cols - 1 : total;
  const rows = Math.min(fits, Math.ceil(total / cols));
  const gap = area.h / rows > size * 2.4 ? size * 2.1 : area.h / rows;
  const cell = (i: number) => ({ x: area.x + Math.floor(i / rows) * (area.w / cols), y: area.y + (i % rows) * gap + gap * 0.5 + size * 0.36 });
  t.names.slice(0, shown).forEach((n, i) => {
    const at = cell(i);
    if (n.isNew) {
      dot(p, at.x + size * 0.18, at.y - size * 0.34, size * 0.14, c.accent);
    }
    p.text(n.name, at.x + size * 0.55, at.y, { size, serif: true, color: c.ink, room: area.w / cols - size * 0.9, min: LEAST_NAME, fixed: true });
  });
  if (shown < total) {
    const at = cell(shown);
    p.text(`+${total - shown}`, at.x + size * 0.55, at.y, { size, serif: true, color: c.accent, room: area.w / cols - size, fixed: true });
  }
}

const SINGLE = { gallery, cover, plate, plumage };
const YEAR = { mosaic, rings, checklist };

/** density 1 是导出尺寸 / A density of 1 is the exported size. */
export function paintCard(canvas: HTMLCanvasElement, card: Card, look: CardLook, density: number) {
  const [w, h] = CARD_SIZE[look.shape];
  canvas.width = Math.round(w * density);
  canvas.height = Math.round(h * density);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no 2d canvas");
  g.setTransform(density, 0, 0, density, 0, 0);
  const p = new Pen(g, w, h, look);
  if (card.kind === "single") SINGLE[card.style](p, card, look);
  else YEAR[card.style](p, card, look);
}

/** 按导出尺寸画好，编成 JPEG / Painted at full size and encoded as a JPEG. */
export async function cardJpeg(card: Card, look: CardLook): Promise<ArrayBuffer> {
  const canvas = document.createElement("canvas");
  paintCard(canvas, card, look, 1);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
  if (!blob) throw new Error("no jpeg");
  return blob.arrayBuffer();
}
