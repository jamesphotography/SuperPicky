/**
 * 影集视频的画法，预览和导出共用；坐标一律按成片尺寸写。只拿得到要写的字，拿不到坐标和地点备注。
 * Paints a photo reel, for the preview and the export alike; every coordinate is in exported pixels.
 * It is handed the words to print and never sees coordinates or place notes.
 */
import { cardOf, dominoScene, project, type Size } from "./domino";
import { paintDominoes } from "./dominoPaint";
import { sized, softened } from "./pictureCopies";
import { placeShot, reelAt, reelSeconds, splitTitle, wallTiles, type ReelMoment, type ReelStyle } from "./reel";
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
  wall: { ground: "#121110", ink: "#f4efe6", soft: "#a39c90", accent: "#d9854a" },
  domino: { ground: "#18222e", ink: "#f3f0e8", soft: "#9fb0c0", accent: "#f0b45a" },
};

/** 各种画幅的版心：四边留多少、字幕到哪里为止。9:16 的下方和右边会被平台的按钮盖住。
 *  The type area of each shape. In 9:16 the platforms' buttons cover the bottom and the right. */
const PAGE: Record<VideoShape, { side: number; right: number; top: number; bottom: number; label: number; gap: number; photo: number }> = {
  portrait: { side: 84, right: 170, top: 170, bottom: 1640, label: 290, gap: 60, photo: 940 },
  threeFour: { side: 80, right: 80, top: 84, bottom: 1360, label: 270, gap: 48, photo: 940 },
  landscape: { side: 110, right: 620, top: 70, bottom: 1030, label: 190, gap: 34, photo: 720 },
};
/** 照片墙的缝 / The gaps in the wall of photos. */
const WALL_GAP = 7;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const ease = (x: number) => x * x * (3 - 2 * x);
const clamp = (x: number) => Math.min(1, Math.max(0, x));

/** 一段文字，可以拆成几行 / A piece of text, which may take several lines. */
interface Row extends Omit<TextStyle, "room"> {
  text: string;
  lines?: number;
  /** 与上一段的距离 / Distance from the row above. */
  gap?: number;
  /** 字后面垫的底色 / A strip of colour behind the words. */
  tape?: string;
  /** 行高占字号的多少；大号数字排紧一些 / Line height as a share of the size; large figures sit tighter. */
  lead?: number;
}
/** 每行占字号的多少 / Height of a line, as a share of its size. */
const LEAD = 1.2;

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
  private readonly page: (typeof PAGE)[VideoShape];
  private readonly cards: Size[];
  private poster?: Poster;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly shots: readonly ReelShot[],
    shape: VideoShape,
    private readonly look: ReelLook,
    private readonly density = 1,
  ) {
    [this.w, this.h] = VIDEO_SIZE[shape];
    this.tall = shape !== "landscape";
    this.page = PAGE[shape];
    this.cards = shots.map((s) => cardOf(s.photo));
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
    else if (this.look.style === "wall") return this.wall(now);
    else if (this.look.style === "domino") return this.domino(now);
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

  private measure(rows: readonly Row[], room: number) {
    const full = rows
      .map((row) => ({ row, lines: this.lines(row, room), lead: this.p.scaled(row.size) * (row.lead ?? LEAD) }))
      .filter((r) => r.lines.length);
    return { full, tall: full.reduce((sum, { row, lines, lead }, i) => sum + lead * lines.length + (i ? (row.gap ?? 0) : 0), 0) };
  }

  /** 太高就一起缩小，大小的比例不变 / Too tall, and all rows shrink together, keeping their proportions. */
  private within(rows: Row[], room: number, most: number): Row[] {
    let out = rows;
    for (let k = 0.94; k > 0.4 && this.measure(out, room).tall > most; k -= 0.06) {
      out = rows.map((row) => ({ ...row, size: row.size * k, gap: (row.gap ?? 0) * k }));
    }
    return out;
  }

  /** 从上往下排几段字，空的不占地方；`up` 时 y 是最下面。返回占了哪一段高度。
   *  Stacks rows from y down, or up to y with `up`; blank ones take no room. Returns the height used. */
  private stack(rows: readonly Row[], x: number, y: number, room: number, up = false): { top: number; bottom: number } {
    const { p } = this;
    const { full, tall } = this.measure(rows, room);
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

  /** 标题。开头的年份单独成行、放大，和后面的字拉开一级；`inline` 时地方不够，照原样写一行。
   *  The title. A year at its start gets a line of its own, much larger; `inline` keeps it as typed where space is short. */
  private heading(size: number, lines: number, { inline, ...over }: Partial<Row> & { inline?: boolean } = {}): Row[] {
    const { look, ink } = this;
    const { figure, rest } = inline ? { figure: "", rest: look.title } : splitTitle(look.title);
    const base = { color: ink.ink, serif: true, weight: 600, ...over };
    return [
      { ...base, text: figure, size: size * (figure.length > 4 ? 1.35 : 2), lines: 1, lead: over.tape ? 1.1 : 0.98 },
      { ...base, text: rest, size: figure ? size * 0.8 : size, lines, gap: over.tape ? 0 : 6 },
      { text: look.subtitle, size: 32, color: ink.soft, gap: 24, align: over.align },
    ];
  }

  /** 鸟名最大，别名小一半，日期地点再小，隔开一点 / The name leads, the other name is half its size, date and place smaller still and set apart. */
  private words(w: SingleWords, size: number, lines: number, over: Partial<Row> = {}): Row[] {
    const { ink } = this;
    const { align } = over;
    return [
      { text: w.name, size, color: ink.ink, serif: true, weight: 600, lines, ...over },
      { text: w.otherName, size: 38, color: ink.soft, serif: this.look.style !== "quick", gap: 8, align },
      { text: [w.date, w.place].filter(Boolean).join("  ·  "), size: 29, color: ink.soft, gap: 18, align },
    ];
  }

  private sign(size: number, over: Partial<Row> = {}): Row[] {
    const { look, ink } = this;
    return [
      { text: look.author, size, color: ink.ink, serif: true, lines: 2, ...over },
      { text: look.appName, size: 30, color: ink.soft, gap: 22, align: over.align },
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
    const { side: x, right, bottom: low } = this.page;
    const room = this.w - x - right;
    const bottom = low - 24;
    const { caption } = now;
    if (quick) {
      this.progress(now);
      const big = { serif: false, weight: 700, tape: ink.accent } as const;
      if (caption) this.layer(caption.alpha, () => this.stack(this.words(this.shots[caption.index].words, tall ? 92 : 84, 2, big), x, bottom, room, true));
      this.layer(now.title, () => this.stack(this.heading(tall ? 112 : 104, 3, big), x, bottom, room, true));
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
      const box = this.stack(rows, this.w / 2, tall ? this.h * 0.12 : this.h * 0.89, this.w * 0.84, !tall);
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
    const [x, y, gap] = [this.tall ? 64 : 110, this.tall ? this.page.top * 0.72 : 56, 8];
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
    const { top: from, bottom: to, gap, photo: most } = this.page;
    const label = p.scaled(this.page.label);
    const [pw, ph] = fit(w - (tall ? 160 : 300), Math.min(most, to - from - gap - label));
    const top = from + (to - from - ph - gap - label) / 2;
    const x = (w - pw) / 2;
    // 字从照片左边起；居中的字另算 / Words start at the photo's left edge; centred ones have their own middle.
    const side = this.look.style === "gallery" || this.look.style === "wall" ? x : tall ? 80 : 150;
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
        const most = tall ? this.page.bottom - at.y : this.h - 260;
        const box = this.stack(this.within(rows, at.room, most), at.x, at.y, at.room, !tall);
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
      this.stack(this.within(rows, at.room, this.page.bottom - at.y), w / 2, at.y, at.room);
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
    this.layer(now.title, () => write(0, this.heading(tall ? 88 : 72, tall ? 2 : 1, { align, inline: !tall })));
  }

  // ---- 照片墙：全墙像一张海报，镜头飞进每一张再退出来
  // The wall: seen whole it is a poster; the camera flies into each photo and back out

  /** 全墙放在哪里，标题和署名写在哪里；两头用同一个版面 / Where the whole wall sits and where the title and the signature go: one layout for both ends. */
  private posterPlan(): Poster {
    if (this.poster) return this.poster;
    const { w, h, tall, page } = this;
    const gap = tall ? 60 : 84;
    const room = tall ? w - 2 * 64 : 500;
    const most = tall ? page.bottom - page.top : h - 200;
    const over = { lines: tall ? 2 : 3 };
    const title = this.within(this.heading(tall ? 92 : 84, over.lines), room, tall ? 430 : most);
    const sign = this.within(this.sign(tall ? 66 : 58), room, tall ? 430 : most);
    const words = Math.max(this.measure(title, room).tall, this.measure(sign, room).tall);
    const area = tall ? { w: room, h: most - (words ? gap + words : 0) } : { w: w - 2 * 84 - gap - room, h: h - 2 * 72 };
    const wall = wallTiles(this.shots.map((s) => s.photo), area.w, area.h, WALL_GAP);
    const k = Math.min(1, area.h / wall.height);
    const size = { w: area.w * k, h: wall.height * k };
    const at = tall
      ? { x: (w - size.w) / 2, y: page.top + (most - size.h - gap - words) / 2 }
      : { x: (w - size.w - gap - room) / 2, y: (h - size.h) / 2 };
    const text = tall ? { x: at.x, y: at.y + size.h + gap } : { x: at.x + size.w + gap, y: at.y + size.h };
    // 墙很窄时字也不能超出右边 / Beside a narrow wall the words still end at the margin.
    return (this.poster = { tiles: wall.tiles, wall: size, view: { x: at.x, y: at.y, k }, title, sign, text, room: tall ? w - 64 - at.x : room });
  }

  private wall(now: ReelMoment) {
    const { p, ink, w, h, tall } = this;
    const { g } = p;
    const plan = this.posterPlan();
    const { tiles } = plan;
    const { index, into } = now.shots[now.shots.length - 1];
    p.fill(ink.ground);

    /** 飞到第 i 张时，墙放多大、放在哪里 / How large the wall is and where it lies with photo i up close. */
    const close = (i: number, grow: number) => {
      const r = this.mount(this.shots[i].photo, !tall).photo;
      const k = (r.w / tiles[i].w) * (0.98 + 0.02 * grow);
      const [cx, cy] = [r.x + r.w / 2, r.y + r.h / 2];
      return { x: cx - (tiles[i].x + tiles[i].w / 2) * k, y: cy - (tiles[i].y + tiles[i].h / 2) * k, k, r };
    };
    const back = clamp(now.closing / 1.7);
    const here = close(index, into);
    let view: { x: number; y: number; k: number } = here;
    /** 贴近到几成；全墙时是 0 / How close the camera is, 0 for the whole wall. */
    let near = 1;
    let edge = here.r;
    const go = ease(now.arrive);
    if (back > 0 || index === 0) {
      near = back > 0 ? 1 - ease(back) : go;
      view = zoomed(plan.view, here, near);
    } else if (go < 1) {
      const from = close(index - 1, now.shots[0].into);
      // 换一张时先退一点再进去，像转头看旁边那张 / Between two it draws back a little, as one does to look at the next.
      const k = Math.exp(mix(Math.log(from.k), Math.log(here.k), go)) * (1 - 0.3 * Math.sin(Math.PI * go));
      const at = (v: typeof here, axis: "x" | "y") => [(axis === "x" ? w : h) / 2, ((axis === "x" ? w : h) / 2 - v[axis]) / v.k];
      const [mx, x0] = at(from, "x");
      const [my, y0] = at(from, "y");
      view = { k, x: mx - mix(x0, at(here, "x")[1], go) * k, y: my - mix(y0, at(here, "y")[1], go) * k };
      const e = from.r;
      edge = { x: mix(e.x, here.r.x, go), y: mix(e.y, here.r.y, go), w: mix(e.w, here.r.w, go), h: mix(e.h, here.r.h, go) };
    }

    const n = tiles.length;
    const round = { x: plan.wall.w / plan.view.k + WALL_GAP, y: plan.wall.h / plan.view.k + WALL_GAP };
    /** `across`、`down` 不是 0 时画的是外圈的重复：近看时墙没有边，退远了就隐去
     *  With `across` or `down` it is a repeat around the wall: up close the wall has no edge, from afar they are gone. */
    const draw = (i: number, across = 0, down = 0) => {
      const r = { x: view.x + (tiles[i].x + across * round.x) * view.k, y: view.y + (tiles[i].y + down * round.y) * view.k, w: tiles[i].w * view.k, h: tiles[i].h * view.k };
      if (r.x > w || r.y > h || r.x + r.w < 0 || r.y + r.h < 0) return;
      const again = across !== 0 || down !== 0;
      const lit = again ? 0 : i === index ? (index === 0 || back > 0 ? 1 : go) : i === index - 1 && !back ? 1 - go : 0;
      // 退出来时按顺序一张张亮起来 / On the way back they light up one after another.
      const rest = back > 0 ? clamp((now.closing - 0.35 - (0.9 * i) / n) / 0.5) : 1 - near;
      const { photo } = this.shots[i];
      this.layer(again ? 0.2 * near ** 3 : mix(0.2, 1, Math.max(lit, rest)), () => g.drawImage(sized(photo, Math.max(r.w, r.h) * this.density), r.x, r.y, r.w, r.h));
    };
    for (const down of [-1, 0, 1]) {
      for (const across of [-1, 0, 1]) tiles.forEach((_, i) => (i !== index || across !== 0 || down !== 0) && draw(i, across, down));
    }
    draw(index);

    // 字后面渐渐收进底色，旁边的照片不抢字 / The wall fades into the ground behind the words.
    this.layer(near ** 2, () => {
      const from = tall ? edge.y + edge.h : edge.x + edge.w;
      const end = tall ? h : w;
      const far = Math.min(1, (this.page.gap + 30) / (end - from));
      const shade = tall ? g.createLinearGradient(0, from, 0, end) : g.createLinearGradient(from, 0, end, 0);
      shade.addColorStop(0, "rgba(18,17,16,0)");
      shade.addColorStop(far, "rgba(18,17,16,.94)");
      shade.addColorStop(1, ink.ground);
      p.fill(shade, tall ? { x: 0, y: from, w, h: end - from } : { x: from, y: 0, w: end - from, h });
    });

    const { caption } = now;
    if (caption) {
      const at = this.mount(this.shots[caption.index].photo, !tall);
      const rows = this.within(this.words(this.shots[caption.index].words, tall ? 78 : 62, tall ? 2 : 3), at.room, tall ? this.page.bottom - at.y : h - 260);
      this.layer(caption.alpha, () => this.stack(rows, at.x, at.y, at.room, !tall));
    }
    const write = (rows: Row[]) => {
      const box = this.stack(rows, plan.text.x, plan.text.y, plan.room, !tall);
      if (!tall && box.bottom > box.top) p.fill(ink.accent, { x: plan.text.x, y: box.top - 34, w: 56, h: 5 });
    };
    this.layer(now.title, () => write(plan.title));
    this.layer(now.end, () => write(plan.sign));
  }

  // ---- 多米诺 / Dominoes

  private domino(now: ReelMoment) {
    const { p, ink, w, h, tall, page } = this;
    const { g } = p;
    const gap = tall ? page.gap + 6 : 56;
    const area = tall
      ? { x: 90, y: page.top, w: w - 180, h: page.bottom - page.top - gap - p.scaled(page.label) }
      : { x: 110, y: 120, w: w - 220 - 560, h: h - 300 };
    const scene = dominoScene(now, this.cards, w, h, area);
    p.fill(ink.ground);
    const [cx, cy] = [area.x + area.w / 2, area.y + area.h * 0.42];
    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.62);
    glow.addColorStop(0, "rgba(118,150,180,.34)");
    glow.addColorStop(1, "rgba(10,15,22,.5)");
    p.fill(glow);
    paintDominoes(g, this.density, scene, this.shots.map((s) => s.photo), [w, h], () => p.fill("rgba(22,31,42,.84)"));

    /** 字写在哪里；竖的跟着照片的左边和下边，横的在右边 / Under the photo's left edge, or to its right in landscape. */
    const write = (rows: Row[], x: number, y: number) => {
      const room = tall ? w - x - 84 : 500;
      const box = this.stack(this.within(rows, room, tall ? page.bottom - y : h - 260), x, y, room, !tall);
      if (!tall && box.bottom > box.top) p.fill(ink.accent, { x, y: box.top - 34, w: 56, h: 5 });
    };
    /** 倒在前面的骨牌压暗，字才清楚 / Cards lying in front are darkened for the words. */
    const shade = (from: number) => {
      const low = tall ? g.createLinearGradient(0, from, 0, h) : g.createLinearGradient(from, 0, from + 160, 0);
      low.addColorStop(0, "rgba(21,30,41,0)");
      low.addColorStop(tall ? 0.12 : 1, "rgba(21,30,41,.9)");
      if (tall) low.addColorStop(1, "rgba(21,30,41,.72)");
      p.fill(low, tall ? { x: 0, y: from, w, h: h - from } : { x: from, y: 0, w: w - from, h });
    };
    const { caption } = now;
    if (caption) {
      const card = scene.cards[caption.index];
      const [x, y] = project(scene.camera, [-card.w / 2, 0, card.z]);
      const rows = this.words(this.shots[caption.index].words, tall ? 78 : 62, tall ? 2 : 3);
      const right = project(scene.camera, [card.w / 2, 0, card.z])[0];
      this.layer(caption.alpha, () => shade(tall ? y + 24 : Math.max(right + 30, area.x + area.w - 100)));
      this.layer(caption.alpha, () => write(rows, tall ? x : area.x + area.w + 60, y + (tall ? gap : 0)));
    }
    // 片头的标题和片尾的署名写在同一个地方 / The title and, at the end, the signature go in the same place.
    const ends = (rows: Row[]) => write(rows, tall ? 90 : area.x + area.w + 60, tall ? area.y + area.h + 20 : area.y + area.h);
    this.layer(now.title, () => ends(this.heading(tall ? 92 : 84, tall ? 2 : 3)));
    this.layer(now.end, () => ends(this.sign(tall ? 66 : 58)));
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

interface Poster {
  tiles: Rect[];
  wall: { w: number; h: number };
  view: { x: number; y: number; k: number };
  title: Row[];
  sign: Row[];
  text: { x: number; y: number };
  room: number;
}

/** 从全墙到一张：绕着一个不动的点放大，走的是直线 / From the whole wall to one photo, growing about one fixed point, so it flies straight. */
function zoomed(a: { x: number; y: number; k: number }, b: { x: number; y: number; k: number }, t: number) {
  const k = Math.exp(mix(Math.log(a.k), Math.log(b.k), t));
  const s = Math.abs(b.k - a.k) < 1e-6 ? t : (k - a.k) / (b.k - a.k);
  return { k, x: mix(a.x, b.x, s), y: mix(a.y, b.y, s) };
}
