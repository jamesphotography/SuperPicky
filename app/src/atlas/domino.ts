/**
 * 多米诺影集的动作：骨牌在哪里、歪多少，镜头在哪里。只算数，不画。
 * 长度以骨牌为单位，x 向右，y 向上，z 朝远处；骨牌往远处倒，倒下后照片朝上。
 *
 * The motion of the domino reel: where each card stands, how far it leans and where the camera is.
 * Numbers only, no drawing. Lengths are in cards; x is right, y is up and z goes away from the viewer.
 * Cards fall away, so they end up lying with the photo facing up.
 */
import type { ReelMoment } from "./reel";
import type { Rect } from "./shareCard";

const FLAT = Math.PI / 2;
/** 逐张看时的间距，倒下后够躺平 / The distance between cards while they are shown one by one: room to lie flat. */
export const SPREAD = 1.45;
/** 站成一排时的间距 / And while they stand in a tight row. */
const TIGHT = 0.46;
export const THICK = 0.05;
/** 站成一排时镜头里大约有几张 / Roughly how many cards the camera takes in when they stand in a row. */
const IN_VIEW = 6;

export interface Size {
  w: number;
  h: number;
}
/** 横图竖图面积一样大 / Landscape and portrait cards have the same area. */
export function cardOf(photo: { width: number; height: number }): Size {
  const k = Math.sqrt(Math.min(1.9, Math.max(0.62, photo.width / photo.height)));
  const ratio = photo.width / photo.height;
  return { w: k, h: k / ratio };
}

export interface Camera {
  eye: [number, number, number];
  /** 向右转、向上抬了多少；往下看是负的 / Turned right and tipped up, in radians; negative looks down. */
  yaw: number;
  pitch: number;
  focal: number;
  /** 正前方落在画面的哪一点 / Where straight ahead lands in the frame. */
  centre: [number, number];
}
export interface Scene {
  camera: Camera;
  cards: (Size & { z: number; angle: number })[];
}

/** 转到镜头的方向：右、上、前 / Turned into the camera's own directions: right, up and forward. */
export function turned({ eye, yaw, pitch }: Camera, [x, y, z]: readonly number[]): [number, number, number] {
  const [dx, dy, dz] = [x - eye[0], y - eye[1], z - eye[2]];
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  const right = dx * cy - dz * sy;
  const ahead = dx * sy + dz * cy;
  return [right, dy * cp - ahead * sp, ahead * cp + dy * sp];
}
export function project(camera: Camera, point: readonly number[]): [number, number] {
  const [x, y, z] = turned(camera, point);
  return [camera.centre[0] + (camera.focal * x) / z, camera.centre[1] - (camera.focal * y) / z];
}

/** 一推之后 t 秒，每张歪了多少。自己倒得快，但要等下一张让开；`step` 是一张碰到下一张要多久。
 *  How far each card leans t seconds after the first push. Each would fall fast by itself but has to wait
 *  for the next one to give way; `step` is the time from one being hit to the next. */
export function chainAngles(cards: readonly Size[], gap: number, t: number, step: number): number[] {
  const out: number[] = [];
  for (let i = cards.length - 1; i >= 0; i--) {
    const x = Math.max(0, t - i * step) / (step * 3.2);
    const free = Math.min(FLAT, FLAT * x * x);
    const next = out[0];
    // 顶端正好搭在下一张上 / The top edge just rests on the next card.
    const rest = next === undefined ? FLAT : next + Math.asin(Math.min(1, (gap * Math.cos(next)) / cards[i].h));
    out.unshift(Math.min(free, rest, FLAT));
  }
  return out;
}

const ease = (x: number) => x * x * (3 - 2 * x);
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** 正对一张：镜头不转，只挪画面中心，照片才不变形 / Facing one card: the camera never turns but shifts its frame, so the photo keeps its shape. */
function facing(card: Size, z: number, w: number, h: number, area: Rect, into: number): Camera {
  const k = Math.min(area.w / card.w, area.h / card.h) * (0.96 + 0.04 * into);
  const focal = w < h ? w * 1.9 : w * 1.15;
  const up = 1.55;
  return {
    eye: [0, up, z - focal / k],
    yaw: 0,
    pitch: 0,
    focal,
    centre: [area.x + area.w / 2, area.y + area.h / 2 - k * (up - card.h / 2)],
  };
}

/** 从斜上方看排成一排的骨牌，远近取到正好装满 `area`；排得长时只看中间一段
 *  The row of dominoes seen from above and to one side, just near enough to fill `area`. Of a long row it takes in a stretch. */
function aside(z: number, cards: readonly Size[], w: number, h: number, area: Rect): Camera {
  const [yaw, pitch] = w < h ? [0.5, -0.46] : [0.74, -0.32];
  const focal = w < h ? w * 1.9 : w * 1.15;
  const wide = Math.max(...cards.map((c) => c.w)) / 2;
  const high = Math.max(...cards.map((c) => c.h));
  const half = ((Math.min(cards.length, IN_VIEW) - 1) * TIGHT) / 2;
  const ahead = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  const from = (away: number): Camera => ({
    eye: [-ahead[0] * away, high / 2 - ahead[1] * away, z - ahead[2] * away],
    yaw,
    pitch,
    focal,
    centre: [0, 0],
  });
  const bounds = (camera: Camera) => {
    const points = [-wide, wide].flatMap((x) => [0, high].flatMap((y) => [-half, half].map((dz) => project(camera, [x, y, z + dz]))));
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  };
  // 近大远小，不能直接算，来回折半 / Perspective has no neat formula for it, so the distance is found by halving.
  let [near, far] = [half + wide + 0.8, 60];
  for (let i = 0; i < 24; i++) {
    const mid = (near + far) / 2;
    const b = bounds(from(mid));
    if (b.w > area.w || b.h > area.h) near = mid;
    else far = mid;
  }
  const camera = from(far);
  const b = bounds(camera);
  camera.centre = [area.x + area.w / 2 - b.x - b.w / 2, area.y + area.h / 2 - b.y - b.h / 2];
  return camera;
}

function between(a: Camera, b: Camera, k: number): Camera {
  return {
    eye: [0, 1, 2].map((i) => mix(a.eye[i], b.eye[i], k)) as Camera["eye"],
    yaw: mix(a.yaw, b.yaw, k),
    pitch: mix(a.pitch, b.pitch, k),
    focal: mix(a.focal, b.focal, k),
    centre: [mix(a.centre[0], b.centre[0], k), mix(a.centre[1], b.centre[1], k)],
  };
}

/** 片尾：先收拢站好，再一推到底 / The ending: the row gathers and stands up, then one push takes it all down. */
const GATHER = 1.25;
const CHAIN = 1.9;

export function dominoScene(now: ReelMoment, cards: readonly Size[], w: number, h: number, area: Rect): Scene {
  const n = cards.length;
  const { index, into } = now.shots[now.shots.length - 1];
  const go = ease(now.arrive);
  const middle = Math.min(((n - 1) * TIGHT) / 2, ((IN_VIEW - 2) * TIGHT) / 2);

  if (now.closing > 0) {
    const k = ease(clamp(now.closing / GATHER));
    const gap = mix(SPREAD, TIGHT, k);
    const t = now.closing - GATHER - 0.1;
    const step = CHAIN / (n + 2.2);
    const falling = t > 0 ? chainAngles(cards, TIGHT, t, step) : cards.map((_, i) => (i < n - 1 ? FLAT * (1 - k) : 0));
    // 镜头跟着倒下去的那一波走 / The camera follows the wave along the row.
    const wave = middle + ease(clamp(t / CHAIN)) * ((n - 1) * TIGHT - 2 * middle);
    const last = n - 1;
    return {
      camera: between(facing(cards[last], last * gap, w, h, area, into), aside(wave, cards, w, h, area), k),
      cards: cards.map((c, i) => ({ ...c, z: i * gap, angle: falling[i] })),
    };
  }

  // 第一张从片头的斜视角飞过来，同时把间距拉开 / The first is reached from the slanted view while the row spreads out.
  const opening = index === 0;
  const gap = opening ? mix(TIGHT, SPREAD, go) : SPREAD;
  const here = facing(cards[index], index * gap, w, h, area, into);
  const from = opening ? aside(middle, cards, w, h, area) : facing(cards[index - 1], (index - 1) * gap, w, h, area, now.shots[0].index < index ? now.shots[0].into : 1);
  // 前一张越倒越快，落地后后面几张跟着晃一晃 / The one before falls faster and faster; its thud shakes those behind.
  const fall = opening ? 0 : FLAT * clamp(now.arrive / 0.55) ** 2;
  const since = opening || now.arrive < 0.55 ? 0 : now.since;
  const shake = (i: number) => {
    const t = since - (i - index) * 0.08 - 0.5;
    return t > 0 ? 0.07 * Math.sin(t * 13) * Math.exp(-t * 4.5) : 0;
  };
  return {
    camera: between(from, here, opening ? go : ease(clamp((now.arrive - 0.15) / 0.85))),
    cards: cards.map((c, i) => ({ ...c, z: i * gap, angle: i < index - 1 ? FLAT : i === index - 1 ? fall : shake(i) })),
  };
}
