/**
 * 开场动画的画面。每一帧只由时间 t 决定，任意时刻都能单独重画，导出视频靠的就是这一点。
 *
 * Draws the opening. Every frame depends on t alone, so any moment can be redrawn; the video
 * export relies on this.
 */
import type { FamilyNode, OpeningPhoto, OrderNode } from "./atlasApi";
import {
  buildFlock,
  buildOpeningTree,
  clamp,
  ioC,
  lerp,
  MIN_FLOCK,
  outC,
  seg,
  LAST_EFFECT,
  TIME,
  type Bird,
  type OpeningTree,
  type Pt,
  type Spot,
} from "./openingPlan";

const TAU = Math.PI * 2;
/** 画布像素上限，高分屏全屏时也画得动 / A cap on canvas pixels keeps large high-density screens smooth. */
const MAX_PIXELS = 5_500_000;

type Picture = HTMLImageElement | HTMLCanvasElement;
interface Pictures {
  full: Picture;
  small: Picture;
}

interface Pose {
  x: number;
  y: number;
  /** 远近 / Perspective scale. */
  k: number;
  /** 0 在鸟群里，1 已落下 / 0 in the flock, 1 landed. */
  e: number;
  r: number;
}

function shrink(img: Picture, edge: number): HTMLCanvasElement {
  const k = Math.min(1, edge / Math.max(img.width, img.height, 1));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext("2d");
  if (g) {
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, c.width, c.height);
  }
  return c;
}

function glowSprite(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, "rgba(140,255,212,.95)");
    r.addColorStop(0.25, "rgba(79,209,165,.42)");
    r.addColorStop(1, "rgba(79,209,165,0)");
    g.fillStyle = r;
    g.fillRect(0, 0, 128, 128);
  }
  return c;
}

/** 按比例居中裁切 / Centre crop to an aspect ratio. */
function crop(img: Picture, asp: number): [number, number, number, number] {
  const { width: w, height: h } = img;
  return w / h > asp ? [(w - h * asp) / 2, 0, h * asp, h] : [0, (h - w / asp) * 0.42, w, w / asp];
}

export class OpeningScene {
  readonly short: boolean;
  end = 0;
  birds: Bird[] = [];
  private tree!: OpeningTree;
  private readonly g: CanvasRenderingContext2D;
  private readonly glow = glowSprite();
  private readonly pictures = new Map<OpeningPhoto, Pictures>();
  private leadBig: Picture | null = null;
  private ambient: Picture | null = null;
  private readonly dust: number[][];
  private w = 1;
  private h = 1;
  /** 屏幕像素比 / Canvas pixels per CSS pixel. */
  private d = 1;
  /** 鸟群的比例 / Flock scale. */
  private s = 1;
  /** 树的比例 / Tree scale. */
  private m = 1;
  /** 树心的高度；竖屏时上移，给下面的数字让位 / Height of the tree's centre; raised in portrait to clear the numbers. */
  private cy = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly photos: readonly OpeningPhoto[],
    private readonly orders: readonly OrderNode[],
    private readonly families: readonly FamilyNode[],
    private readonly orderName: (sci: string, zh: string | null) => string,
    private readonly font: string,
    /** 目名的字号 / Size of the order names. */
    private readonly label = 13,
  ) {
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no 2d canvas");
    this.g = g;
    this.short = photos.length < MIN_FLOCK;
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    this.dust = Array.from({ length: 90 }, () => [rnd(), rnd(), 0.4 + rnd(), rnd() * TAU]);
  }

  resize(width: number, height: number, density: number) {
    this.w = Math.max(1, width);
    this.h = Math.max(1, height);
    this.d = Math.min(density, 2, Math.sqrt(MAX_PIXELS / (this.w * this.h)));
    const portrait = this.w < this.h * 0.8;
    this.s = Math.min(this.w / (portrait ? 1150 : 1600), this.h / 1000) * 1.08;
    this.canvas.width = Math.round(this.w * this.d);
    this.canvas.height = Math.round(this.h * this.d);
    this.tree = buildOpeningTree(this.photos, this.orders, this.families, this.w / this.h);
    this.cy = this.h * (portrait ? 0.43 : 0.5);
    const flock = buildFlock(this.photos, this.tree);
    this.birds = flock.birds;
    this.end = flock.end;
    this.m = Math.min(this.w / 2 / this.tree.halfWidth, (this.h * (portrait ? 0.37 : 0.5)) / this.tree.halfHeight);
  }

  /** 实际的画布像素比 / The pixel ratio in use. */
  density(): number {
    return this.d;
  }

  setPicture(photo: OpeningPhoto, img: HTMLImageElement) {
    this.pictures.set(photo, { full: img, small: shrink(img, 200) });
    if (photo === this.photos[0] && !this.leadBig) this.setLead(img);
  }

  setLead(img: HTMLImageElement) {
    this.leadBig = img;
    this.ambient = shrink(img, 14);
  }

  hasLead(): boolean {
    return this.leadBig !== null;
  }

  landed(t: number): { spots: number; allSpots: number; birds: number } {
    const { spots } = this.tree;
    return {
      spots: this.short ? spots.length : spots.filter((s) => s.t <= t).length,
      allSpots: spots.length,
      birds: this.short ? this.birds.length : this.birds.filter((b) => b.go + b.dur <= t).length,
    };
  }

  /** 播完后鼠标下面的那只 / The bird under the pointer once it has ended. */
  hit(x: number, y: number): Bird | null {
    if (this.short) return null;
    return (
      this.birds.find((b) => {
        const p = this.place(b.spot, this.end);
        return b.top && Math.hypot(p.x - x, p.y - y) < p.r;
      }) ?? null
    );
  }

  /** `wall` 是真实经过的时间：等照片读完时 t 停住，开场大片还在缓缓推近。
   *  `wall` keeps running while t waits for the photos, so the lead goes on zooming slowly. */
  draw(t: number, wall = t) {
    const { g, w, h } = this;
    g.setTransform(this.d, 0, 0, this.d, 0, 0);
    g.globalAlpha = 1;
    this.backdrop(t);
    const lead = this.birds.find((b) => b.lead);
    const zoom = 1 + 0.07 * (1 - Math.exp(-wall / 1.6));
    if (!this.short) {
      this.branches(t);
      this.flock(t, zoom);
    }
    if (this.leadBig && (this.short || t < TIME.heroOut)) {
      this.disc(this.leadBig, w / 2, h / 2, w * zoom, h * zoom, 0, outC(seg(wall, 0, 0.7)), 0, false);
    }
    const veil = this.short ? 1 : 1 - seg(t, TIME.heroOut, 0.4);
    if (veil > 0) {
      const v = g.createLinearGradient(0, h * (this.short ? 0.3 : 0.55), 0, h);
      v.addColorStop(0, "rgba(0,0,0,0)");
      v.addColorStop(1, `rgba(0,0,0,${0.6 * veil})`);
      g.fillStyle = v;
      g.fillRect(0, 0, w, h);
    }
    if (lead && !this.short) this.ripple(lead, t);
  }

  private backdrop(t: number) {
    const { g, w, h, s } = this;
    const bg = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) * 0.55);
    bg.addColorStop(0, "#14231d");
    bg.addColorStop(0.55, "#0c1411");
    bg.addColorStop(1, "#070a09");
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    // 开场大片化开成环境光，鸟群像是从里面飞出来 / The lead dissolves into ambient light the flock pours out of.
    const amb = (1 - seg(t, 2.9, 1.9)) * seg(t, TIME.heroOut, 0.5) * 0.5;
    if (amb > 0 && this.ambient) {
      const a = this.ambient;
      const k = Math.max(w / a.width, h / a.height) * 1.15;
      g.globalAlpha = amb;
      g.drawImage(a, w / 2 - (a.width * k) / 2, h / 2 - (a.height * k) / 2, a.width * k, a.height * k);
    }
    g.fillStyle = "#cfeee2";
    for (const [x, y, z, p] of this.dust) {
      g.globalAlpha = 0.17 * z * seg(t, 2.2, 1) * (0.6 + 0.4 * Math.sin(t * 1.3 + p));
      g.beginPath();
      g.arc(((x + t * 0.006 * z) % 1) * w, ((((y - t * 0.009 * z) % 1) + 1) % 1) * h, 1.3 * z * s + 0.3, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  // ---- 位置 / Positions ----

  private treeScale(t: number) {
    return this.m * lerp(0.9, 1, outC(seg(t, 4.1, 3.6)));
  }

  private place(s: Spot, t: number) {
    const m = this.treeScale(t);
    return { x: this.w / 2 + s.x * m, y: this.cy + s.y * m, r: this.tree.r * m };
  }

  private flight(b: Bird, t: number) {
    const u = t - 2;
    let x = 380 * Math.sin(0.95 * u);
    let y = 120 * Math.sin(1.9 * u + 0.5);
    let z = 260 * Math.cos(0.95 * u) + 420;
    if (b.lead) {
      x += 120 * Math.cos(1.2 * u);
      y -= 20;
      z -= 420;
    } else {
      const a = b.angle + 1.25 * u;
      const r = b.radius * (1 + 0.18 * Math.sin(1.7 * u + b.phase));
      const ox = r * Math.cos(a);
      x += ox * 1.2;
      z += r * Math.sin(a);
      y += b.height * (0.75 + 0.25 * Math.sin(u + b.phase)) + ox * 0.22 + 34 * Math.sin(2.2 * u + b.phase);
      // 从照片深处涌出来 / pouring out of the depth behind the lead
      const e = outC(seg(t, TIME.flock + b.enter, 1.5));
      x = lerp(x * 0.15, x, e);
      y = lerp(y * 0.15, y, e);
      z = lerp(5200, z, e);
    }
    const k = 1000 / Math.max(260, 1000 + z);
    return { x: this.w / 2 + x * k * this.s, y: this.h / 2 + y * k * this.s, k };
  }

  private pose(b: Bird, t: number): Pose {
    const f = this.flight(b, t);
    const e = ioC(seg(t, b.go, b.dur));
    const q = this.place(b.spot, t);
    const arc = Math.sin(Math.PI * e) * 90 * this.s;
    const dx = q.x - f.x;
    const dy = q.y - f.y;
    const d = Math.hypot(dx, dy) || 1;
    return {
      x: lerp(f.x, q.x, e) - (dy / d) * arc * 0.6,
      y: lerp(f.y, q.y, e) + (dx / d) * arc * 0.6 - arc * 0.4,
      k: f.k,
      e,
      r: q.r,
    };
  }

  // ---- 鸟 / Birds ----

  private flock(t: number, zoom: number) {
    const { g } = this;
    for (const b of this.birds) {
      // 读不出来的照片留一个空圆片，枝头才不会是断的 / A photo that cannot be read leaves an empty disc, not a bare branch.
      if (!b.top || t < b.go + b.dur || this.pictures.has(b.photo)) continue;
      const p = this.place(b.spot, t);
      g.fillStyle = "#16302a";
      g.strokeStyle = "#4fd1a5";
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(p.x, p.y, p.r, 0, TAU);
      g.fill();
      g.stroke();
    }
    const shown = this.birds
      .filter((b) => this.pictures.has(b.photo) && (b.lead ? t >= TIME.heroOut : t > TIME.flock + b.enter))
      // 同种的其他照片落定后收起 / Other photos of a species are put away once landed.
      .filter((b) => b.top || t <= Math.max(b.go + b.dur, b.spot.t) + 0.15)
      .map((b) => ({ b, q: this.pose(b, t) }));
    // 落定的在下，飞着的按远近，最后落下的几只在最上面 / Landed below, then by depth, the last few above all.
    const layer = ({ b, q }: { b: Bird; q: Pose }) => {
      if (t > b.go && (b.lead || b.spot.isNew) && t < b.go + b.dur + 1.2) return 20 + (b.top ? 1 : 0);
      return q.e >= 1 ? (b.top ? 1 : 0) : 2 + q.k;
    };
    shown.sort((a, b) => layer(a) - layer(b));
    for (const { b, q } of shown) this.bird(b, q, t, zoom);
  }

  private bird(b: Bird, q: Pose, t: number, zoom: number) {
    const pics = this.pictures.get(b.photo);
    if (!pics) return;
    const { e } = q;
    const out = b.lead ? ioC(seg(t, TIME.heroOut, 1.15)) : 1;
    const flying = 150 * b.size * q.k * this.s * (b.lead ? 1.25 : 1);
    const round = ioC(seg(e, 0.55, 0.45));
    let { x, y } = q;
    let w = lerp(flying, 2 * q.r, ioC(e));
    let h = lerp(w * 0.7, w, round);
    const since = t - b.go - b.dur;
    if (e > 0 && e < 1) {
      for (let i = 1; i < 7; i++) {
        const p = this.pose(b, t - i * 0.03);
        this.light(p.x, p.y, w * 0.34 * (1 - i / 8), 0.2 * (1 - i / 7));
      }
    }
    if (out < 1) {
      // 从满屏收成一只鸟 / from full screen down to a bird
      x = lerp(this.w / 2, x, out);
      y = lerp(this.h / 2, y, out);
      w = lerp(this.w * zoom, w, out);
      h = lerp(this.h * zoom, h, out);
    }
    const alpha = b.lead ? 1 : seg(t, TIME.flock + b.enter, 0.5);
    if (round > 0) {
      let pop = 1;
      if (since >= 0) pop += 0.3 * Math.exp(-7 * since) * Math.cos(16 * since) * (b.lead ? 1.6 : 1);
      // 新鸟种落下时放大给个特写 / A new species swells for a moment as it lands.
      if (b.spot.isNew) pop += 1.7 * Math.sin(Math.PI * seg(t, b.go + b.dur - 0.25, 1.1));
      w *= pop;
      h *= pop;
      this.disc(this.picture(b, pics, w), x, y, w, h, round, alpha, seg(since, -0.1, 0.3), b.spot.isNew);
    } else {
      const v = this.pose(b, t - 0.04);
      const roll = clamp(((q.x - v.x) / (this.s * 40)) * 0.03, -0.45, 0.45) * out;
      const beat = Math.sin(t * b.beat + b.phase) * 0.95 + 0.12;
      const flap = beat * (1 - ioC(seg(e, 0.3, 0.4))) * (b.lead ? seg(t, TIME.heroOut + 0.35, 0.8) : 1);
      // 远处的沉进夜色里 / distant ones sink into the dark
      this.wings(this.picture(b, pics, w), x, y, w, h, flap, roll, alpha * clamp(0.25 + q.k * 0.95));
    }
    if (e >= 1) this.light(x, y, w * 1.35, 0.42 * (1 - seg(since, 0, 0.6)));
  }

  private picture(b: Bird, pics: Pictures, width: number): Picture {
    if (b.lead && this.leadBig && width * this.d > 300) return this.leadBig;
    return width * this.d > 190 ? pics.full : pics.small;
  }

  /** 一张照片当一只鸟：沿中线对折，两半扇动 / A photo as a bird: folded down the middle, both halves beating. */
  private wings(img: Picture, x: number, y: number, w: number, h: number, flap: number, roll: number, alpha: number) {
    const { g } = this;
    const [sx, sy, sw, sh] = crop(img, w / h);
    const half = (w / 2) * Math.cos(flap * 0.9);
    const skew = Math.sin(flap) * 0.62;
    g.save();
    g.translate(x, y);
    g.rotate(roll);
    g.globalAlpha = alpha;
    for (const side of [-1, 1]) {
      const left = side < 0;
      g.save();
      g.transform(1, side * -skew, 0, 1, 0, 0);
      g.drawImage(img, left ? sx : sx + sw / 2, sy, sw / 2, sh, left ? -half : 0, -h / 2, half + (left ? 0.5 : 0), h);
      // 抬起的一面暗一点 / the raised side falls into shade
      const shade = clamp(Math.abs(flap) * 0.34 + (left ? flap : -flap) * 0.2, 0, 0.55);
      if (shade > 0.01) {
        g.fillStyle = `rgba(4,10,8,${shade})`;
        g.fillRect(left ? -half : 0, -h / 2, half, h);
      }
      g.restore();
    }
    g.restore();
  }

  private disc(
    img: Picture,
    x: number,
    y: number,
    w: number,
    h: number,
    round: number,
    alpha: number,
    ring: number,
    isNew: boolean,
  ) {
    const { g } = this;
    const [sx, sy, sw, sh] = crop(img, w / h);
    g.save();
    g.globalAlpha = alpha;
    g.beginPath();
    g.roundRect(x - w / 2, y - h / 2, w, h, (Math.min(w, h) / 2) * round);
    g.save();
    g.clip();
    g.drawImage(img, sx, sy, sw, sh, x - w / 2, y - h / 2, w, h);
    g.restore();
    if (ring > 0) {
      g.globalAlpha = alpha * ring;
      g.strokeStyle = isNew ? "#ffd479" : "#4fd1a5";
      g.lineWidth = Math.max(1.2, w * (isNew ? 0.05 : 0.035));
      g.stroke();
    }
    g.restore();
  }

  private light(x: number, y: number, r: number, a: number) {
    if (a <= 0.01) return;
    const { g } = this;
    g.save();
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = a;
    g.drawImage(this.glow, x - r, y - r, 2 * r, 2 * r);
    g.restore();
  }

  /** 开场那张最后落下时荡开的光环 / The ring spreading from the lead as it lands. */
  private ripple(lead: Bird, t: number) {
    const q = seg(t, lead.go + lead.dur, LAST_EFFECT - 0.05);
    if (q <= 0 || q >= 1) return;
    const { g } = this;
    const p = this.place(lead.spot, t);
    g.strokeStyle = `rgba(140,255,212,${0.8 * (1 - q)})`;
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(p.x, p.y, p.r * (1 + 4.5 * outC(q)), 0, TAU);
    g.stroke();
  }

  // ---- 树 / The tree ----

  /** 画到 k 为止的曲线，返回末端 / Draws the curve up to k and returns its tip. */
  private curve(pts: Pt[], k: number): Pt {
    const { g } = this;
    const at = (u: number): Pt => {
      let p = pts;
      while (p.length > 1) p = p.slice(1).map((q, i): Pt => [lerp(p[i][0], q[0], u), lerp(p[i][1], q[1], u)]);
      return p[0];
    };
    const steps = pts.length > 2 ? 24 : 1;
    let tip = pts[0];
    g.beginPath();
    g.moveTo(...tip);
    for (let i = 1; i <= Math.ceil(steps * k); i++) {
      tip = at(Math.min(k, i / steps));
      g.lineTo(...tip);
    }
    g.stroke();
    return tip;
  }

  private branches(t: number) {
    const on = seg(t, 4, 1.3);
    if (!on) return;
    const { g, w, cy, tree } = this;
    const m = this.treeScale(t);
    const tips: Pt[] = [];
    const root: Pt = [0, 0];
    g.save();
    g.translate(w / 2, cy);
    g.scale(m, m);
    g.lineCap = "round";
    g.strokeStyle = `rgba(160,190,178,${0.085 * on})`;
    g.lineWidth = 0.9;
    for (const o of tree.orders) if (!o.lit) this.curve([root, o.c, o.p], outC(on));
    const unlit = outC(seg(t, 4.5, 1.3));
    if (unlit > 0) for (const f of tree.families) if (!f.lit) this.curve([f.order.p, f.c1, f.c2, f.p], unlit);
    const grow = (pts: Pt[], end: number, d: number, width: number) => {
      const k = ioC(seg(t, end - d, d));
      if (!k) return;
      g.strokeStyle = "rgba(79,209,165,.16)";
      g.lineWidth = width * 4;
      this.curve(pts, k);
      g.strokeStyle = "rgba(96,220,178,.92)";
      g.lineWidth = width;
      const tip = this.curve(pts, k);
      if (k < 1) tips.push(tip);
    };
    for (const o of tree.orders) if (o.lit) grow([root, o.c, o.p], o.t, 0.8, 2.6);
    for (const f of tree.families) if (f.lit) grow([f.order.p, f.c1, f.c2, f.p], f.t, 0.7, 2);
    for (const s of tree.spots) grow([s.family.p, [s.x, s.y]], s.t + 0.1, 0.25, 1.4);
    const core = outC(seg(t, 4.2, 0.8));
    g.fillStyle = `rgba(200,255,232,${core})`;
    g.beginPath();
    g.arc(0, 0, 7 * core, 0, TAU);
    g.fill();
    this.orderNames(t);
    g.restore();
    this.light(w / 2, cy, 150 * m, 0.55 * core * (1 + 0.5 * Math.sin(Math.PI * seg(t, 4.2, 1.2))));
    for (const [x, y] of tips) this.light(w / 2 + x * m, cy + y * m, 26 * m, 0.9);
  }

  private orderNames(t: number) {
    const { g } = this;
    g.font = `${this.label}px ${this.font}`;
    g.textAlign = "center";
    const named: { p: Pt; half: number }[] = [];
    for (const o of this.tree.orders) {
      if (!o.lit) continue;
      const b = seg(t, o.t, 0.5);
      g.globalAlpha = b;
      g.fillStyle = "#bff5df";
      g.beginPath();
      g.arc(...o.p, 4.2, 0, TAU);
      g.fill();
      if (o.sci === "OTHER") continue;
      const text = this.orderName(o.sci, o.zh);
      const half = g.measureText(text).width / 2;
      // 名字会和已经放下的重叠就不写 / A name that would overlap one already written is left out.
      if (named.some((n) => Math.abs(n.p[0] - o.p[0]) < n.half + half + 6 && Math.abs(n.p[1] - o.p[1]) < this.label * 1.4)) continue;
      named.push({ p: o.p, half });
      g.globalAlpha = b * 0.75 * seg(t, 7.2, 0.8);
      g.fillText(text, o.p[0], o.p[1] + (o.p[1] > 0 ? this.label + 9 : -12));
    }
    g.globalAlpha = 1;
  }
}
