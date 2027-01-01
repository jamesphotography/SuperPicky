/**
 * 开场动画「群鸟归树」的规则：什么时候播、树怎么摆、谁在什么时候落下。只算数，不画图。
 *
 * The rules of the opening animation: when it plays, how the tree is laid out and who lands when.
 * Numbers only; openingScene.ts does the drawing.
 */
import type { FamilyNode, OpeningPhoto, OrderNode } from "./atlasApi";

export type Pt = [number, number];
const TAU = Math.PI * 2;

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** 从 a 秒起、用 d 秒走完 0→1 / 0→1 over d seconds starting at a. */
export const seg = (t: number, a: number, d: number) => clamp((t - a) / d);
export const outC = (x: number) => 1 - (1 - x) ** 3;
export const ioC = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);

/** 少于这么多张就不飞鸟群，只放开场大片和数字 / Fewer photos than this show the lead and the numbers only. */
export const MIN_FLOCK = 8;

/** 时间表（秒）/ The timeline in seconds. */
export const TIME = { heroOut: 1.9, flock: 1.75, land: 4.5, sweep: 1.9, fly: 1.15, heroLand: 6.75, heroFly: 1.25, fresh: 7.3 };
/** 照片没读完时停在这里等 / The clock waits here until the photos are read. */
export const HOLD_AT = 1.7;
const SHORT_END = 3.4;
/** 最后一只落下后，光环和弹跳要这么久才散完 / The ring and bounce after the last landing need this long to fade. */
export const LAST_EFFECT = 1.15;

// ---- 什么时候播 / When to play ----

export interface OpeningSeen {
  /** 播过的本地日期 / Local day of the last showing. */
  day: string;
  /** 播放时间，ISO / When, ISO. */
  at: string;
}

export function localDay(d: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** 每天第一次打开图鉴播一次 / Once a day, when the atlas is first opened. */
export function autoPlays(enabled: boolean, reducedMotion: boolean, seen: OpeningSeen | null, now: Date): boolean {
  return enabled && !reducedMotion && seen?.day !== localDay(now);
}

// ---- 树 / The tree ----

export interface OrderBranch {
  sci: string;
  zh: string | null;
  p: Pt;
  c: Pt;
  lit: boolean;
  /** 枝条长到头的时间 / When the branch is fully grown. */
  t: number;
}

export interface FamilyBranch {
  order: OrderBranch;
  p: Pt;
  c1: Pt;
  c2: Pt;
  lit: boolean;
  t: number;
}

/** 一种鸟的落点 / Where one species lands. */
export interface Spot {
  classId: number;
  family: FamilyBranch;
  x: number;
  y: number;
  t: number;
  isNew: boolean;
}

export interface OpeningTree {
  orders: OrderBranch[];
  families: FamilyBranch[];
  spots: Spot[];
  stretch: number;
  /** 圆片半径 / Disc radius. */
  r: number;
  halfWidth: number;
  halfHeight: number;
}

const familyKey = (order: string | null, family: string | null) => `${order ?? "OTHER"}|${family ?? "Other"}`;

export function buildOpeningTree(
  photos: readonly OpeningPhoto[],
  orders: readonly OrderNode[],
  families: readonly FamilyNode[],
  aspect: number,
): OpeningTree {
  // 竖屏视频里树是竖着的椭圆 / In a portrait video the tree is a tall ellipse.
  const stretch = aspect < 0.8 ? 0.8 : clamp(aspect * 0.82, 1, 1.42);
  const at = (a: number, r: number): Pt => [Math.cos(a) * r * stretch, Math.sin(a) * r];
  // 键要带上目：有些科在「未归目」下也有一份 / The order is part of the key: some families are also listed without one.
  const speciesOf = new Map<string, OpeningPhoto[]>();
  const seen = new Set<number>();
  for (const p of photos) {
    if (seen.has(p.species.classId)) continue;
    seen.add(p.species.classId);
    const key = familyKey(p.species.orderSci, p.species.familySci);
    speciesOf.set(key, [...(speciesOf.get(key) ?? []), p]);
  }
  const familiesOf = new Map<string, FamilyNode[]>();
  for (const f of families) familiesOf.set(f.orderSci, [...(familiesOf.get(f.orderSci) ?? []), f]);

  const total = orders.reduce((n, o) => n + Math.max(1, familiesOf.get(o.orderSci)?.length ?? 0), 0) || 1;
  const r = Math.max(20, 31 * Math.sqrt(Math.min(1, 70 / Math.max(1, seen.size))));
  const tree: OpeningTree = { orders: [], families: [], spots: [], stretch, r, halfWidth: 1, halfHeight: 1 };
  const homes: Pt[] = [];
  let cursor = 0;
  for (const o of orders) {
    const fams = familiesOf.get(o.orderSci) ?? [];
    const span = Math.max(1, fams.length);
    const mid = ((cursor + span / 2) / total) * TAU - Math.PI / 2;
    const order: OrderBranch = { sci: o.orderSci, zh: o.orderZh, p: at(mid, 220), c: at(mid, 106), lit: false, t: Infinity };
    tree.orders.push(order);
    fams.forEach((f, i) => {
      const a = ((cursor + i + 0.5) / total) * TAU - Math.PI / 2;
      const birds = speciesOf.get(familyKey(f.orderSci, f.familySci)) ?? [];
      const end = birds.length ? 400 : 430;
      const family: FamilyBranch = {
        order,
        p: at(a, end),
        c1: at(mid, 305),
        c2: at(a, end - 85),
        lit: birds.length > 0,
        t: Infinity,
      };
      tree.families.push(family);
      order.lit ||= family.lit;
      birds.forEach((b, k) => {
        const home = at(a + (k - (birds.length - 1) / 2) * 0.07, 462 + (k % 2) * 18);
        homes.push(home);
        tree.spots.push({ classId: b.species.classId, family, x: home[0], y: home[1], t: Infinity, isNew: b.isNew });
      });
    });
    cursor += span;
  }
  spread(tree, homes);
  tree.halfWidth = Math.max(1, ...tree.spots.map((s) => Math.abs(s.x))) + r + 16;
  tree.halfHeight = Math.max(1, ...tree.spots.map((s) => Math.abs(s.y))) + r + 14;
  return tree;
}

/** 圆片互相让开，又不离自己的枝头太远 / Discs push apart while staying near their branch. */
function spread({ spots, stretch, r }: OpeningTree, homes: readonly Pt[]) {
  const gap = 2 * r + 7;
  for (let round = 0; round < 400; round++) {
    spots.forEach((s, i) => {
      s.x += (homes[i][0] - s.x) * 0.03;
      s.y += (homes[i][1] - s.y) * 0.03;
    });
    for (let i = 0; i < spots.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = spots[i];
        const b = spots[j];
        const dx = a.x - b.x || 0.01;
        const dy = a.y - b.y;
        const d = Math.hypot(dx, dy);
        if (d >= gap) continue;
        const k = (gap - d) / d / 2;
        a.x += dx * k;
        a.y += dy * k;
        b.x -= dx * k;
        b.y -= dy * k;
      }
    }
    for (const s of spots) {
      const e = Math.hypot(s.x / stretch, s.y) || 1;
      if (e < 440) {
        s.x *= 440 / e;
        s.y *= 440 / e;
      }
      s.y = clamp(s.y, -545, 545);
    }
  }
}

// ---- 鸟群和时间 / The flock and its timing ----

export interface Bird {
  photo: OpeningPhoto;
  lead: boolean;
  spot: Spot;
  /** 同一种鸟只有一张留在最上面 / Only one photo per species stays on top. */
  top: boolean;
  /** 起飞归树的时间和用时 / When it leaves the flock, and for how long it flies. */
  go: number;
  dur: number;
  enter: number;
  // 飞行参数 / flight parameters
  angle: number;
  radius: number;
  height: number;
  phase: number;
  beat: number;
  size: number;
}

/** 固定种子，每次播放都一样，窗口变化后重算也不跳 / Seeded, so a resize mid-flight does not make birds jump. */
function seeded(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

export interface Flock {
  birds: Bird[];
  end: number;
}

export function buildFlock(photos: readonly OpeningPhoto[], tree: OpeningTree): Flock {
  const rnd = seeded(7);
  const spotOf = new Map(tree.spots.map((s) => [s.classId, s]));
  const birds: Bird[] = [];
  photos.forEach((photo, i) => {
    const bird = {
      photo,
      lead: i === 0,
      top: false,
      go: 0,
      dur: 0,
      enter: rnd() * 0.75,
      angle: rnd() * TAU,
      radius: 190 + 470 * Math.sqrt(rnd()),
      height: (rnd() - 0.5) * 980,
      phase: rnd() * TAU,
      beat: 7.5 + rnd() * 3,
      size: 0.85 + rnd() * 0.35,
    };
    const spot = spotOf.get(photo.species.classId);
    if (spot) birds.push({ ...bird, spot });
  });

  const fresh = tree.spots.filter((s) => s.isNew);
  // 开场那张若也是新鸟种，就最后一个落 / A lead that is itself new lands after the other new ones.
  const leadSpot = birds.find((b) => b.lead)?.spot;
  fresh.sort((a, b) => Number(a === leadSpot) - Number(b === leadSpot));
  const step = Math.min(0.5, 2.5 / Math.max(1, fresh.length));
  const turn = (s: Spot) => ((Math.atan2(s.y, s.x / tree.stretch) + Math.PI / 2 + TAU) % TAU) / TAU;
  let last = 0;
  for (const b of birds) {
    if (b.spot.isNew) {
      b.go = TIME.fresh + fresh.indexOf(b.spot) * step;
      b.dur = TIME.heroFly;
    } else if (b.lead) {
      b.go = TIME.heroLand;
      b.dur = TIME.heroFly;
    } else {
      b.go = TIME.land + turn(b.spot) * TIME.sweep + b.enter * 0.25;
      b.dur = TIME.fly;
    }
    const hit = b.go + b.dur;
    last = Math.max(last, hit);
    b.spot.t = Math.min(b.spot.t, hit);
    b.spot.family.t = Math.min(b.spot.family.t, hit - 0.12);
    b.spot.family.order.t = Math.min(b.spot.family.order.t, hit - 0.55);
  }
  // 开场那张优先，否则是每种的第一张（封面）/ The lead, else the first photo of the species: its cover.
  for (const s of tree.spots) {
    const own = birds.filter((b) => b.spot === s);
    const top = own.find((b) => b.lead) ?? own[0];
    if (top) top.top = true;
  }
  return { birds, end: photos.length < MIN_FLOCK ? SHORT_END : last + LAST_EFFECT };
}

/** 数字跟着落下的鸟走，最后正好是总数，哪怕没有全部上场。
 *  Counts follow the landings and end on the true total, even when not every photo takes part. */
export function countUp(total: number, landed: number, all: number): number {
  return all === 0 || landed >= all ? total : Math.floor((total * landed) / all);
}
