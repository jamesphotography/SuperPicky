/**
 * 画一排立体的骨牌。画布只会平移、缩放、斜切，所以照片切成小格，每格各自贴上去就有了透视。
 *
 * Paints a row of solid dominoes. A canvas can only shift, scale and skew, so a photo is cut into small
 * cells and each is laid on by itself, which gives the perspective.
 */
import { project, THICK, turned, type Camera, type Scene } from "./domino";
import { sized } from "./pictureCopies";
import type { Picture } from "./shareCardPaint";

type Point = [number, number];
/** 照片四周的白边 / The white edge around a photo. */
const EDGE = 0.028;
/** 比这更近的不画 / Anything nearer to the camera than this is left out. */
const NEAR = 0.12;
/** 晃到这么小就当它站直了 / A card leaning less than this counts as upright. */
const STILL = 0.003;

const clamp = (x: number) => Math.min(1, Math.max(0, x));

/** 离镜头多远 / How far ahead of the camera a point is. */
const depth = (camera: Camera, point: readonly number[]) => turned(camera, point)[2];

function path(g: CanvasRenderingContext2D, points: readonly Point[], color: string) {
  g.fillStyle = color;
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
  g.fill();
}

/** 顺着画面看是不是正面 / Whether a face is turned towards the viewer. */
const faces = ([a, b, c]: readonly Point[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0;

export function paintDominoes(
  g: CanvasRenderingContext2D,
  density: number,
  { camera, cards }: Scene,
  photos: readonly Picture[],
  [w, h]: readonly [number, number],
  /** 盖住倒影，只透一点出来 / Covers the reflections, letting a little through. */
  veil: () => void,
) {
  const level = Math.abs(camera.yaw) < 1e-6 && Math.abs(camera.pitch) < 1e-6;
  /** 镜头对着的那个距离 / The distance the camera is looking at. */
  const focus = level ? Math.min(...cards.filter((c) => c.angle < 0.3).map((c) => c.z - camera.eye[2]), 99) : Math.hypot(camera.eye[0], camera.eye[1]) * 1.25;

  const one = (i: number, mirror: boolean) => {
    const card = cards[i];
    const a = Math.abs(card.angle) < STILL ? 0 : card.angle;
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    /** 牌上的一点：横、沿牌往上、往背面 / A point of the card: across, up along it, and towards its back. */
    const world = (x: number, s: number, d: number): number[] => {
      const y = s * cos - d * sin + THICK * sin;
      return [x, mirror ? -2 * EDGE - y : y, card.z + s * sin + d * cos];
    };
    const at = (x: number, s: number, d: number) => project(camera, world(x, s, d));
    const [l, r, lo, hi] = [-card.w / 2 - EDGE, card.w / 2 + EDGE, -EDGE, card.h + EDGE];
    const face = (corners: [number, number, number][], color: string, always = false): Point[] | null => {
      if (corners.some((c) => depth(camera, world(...c)) < NEAR)) return null;
      const points = corners.map((c) => at(...c));
      if (!always && faces(points) === mirror) return null;
      path(g, points, color);
      return points;
    };
    // 上、左、右、底四条边，看得见的才画 / The four edges, only those in sight.
    face([[l, hi, THICK], [r, hi, THICK], [r, hi, 0], [l, hi, 0]], "#fffdf7");
    face([[l, hi, THICK], [l, hi, 0], [l, lo, 0], [l, lo, THICK]], "#c9c2b4");
    face([[r, hi, 0], [r, hi, THICK], [r, lo, THICK], [r, lo, 0]], "#b5aea0");
    face([[l, lo, 0], [r, lo, 0], [r, lo, THICK], [l, lo, THICK]], "#a8a193");

    const away = depth(camera, world(0, card.h / 2, 0));
    const paper: [number, number, number][] = [[l, hi, 0], [r, hi, 0], [r, lo, 0], [l, lo, 0]];
    const front = paper.every((c) => depth(camera, world(...c)) >= NEAR);
    if (front && face(paper, "#f7f4ec") === null) return;
    const photo = photos[i];
    if (level && a === 0 && !mirror) {
      const [x0, y0] = at(-card.w / 2, card.h, 0);
      const [x1, y1] = at(card.w / 2, 0, 0);
      g.drawImage(sized(photo, Math.max(x1 - x0, y1 - y0) * density), x0, y0, x1 - x0, y1 - y0);
    } else {
      const big = (camera.focal * Math.max(card.w, card.h)) / Math.max(NEAR, away);
      const img = sized(photo, big * density);
      // 越大切得越细 / The larger it is, the finer the cells.
      const n = mirror ? 5 : Math.min(16, Math.max(5, Math.ceil(big / 70)));
      const [sw, sh] = [img.width / n, img.height / n];
      const lap = 0.8 / density;
      const grid: (Point | null)[] = [];
      for (let v = 0; v <= n; v++) {
        for (let u = 0; u <= n; u++) {
          const c = [card.w * (u / n - 0.5), card.h * (1 - v / n), 0] as const;
          grid.push(depth(camera, world(...c)) < NEAR ? null : at(...c));
        }
      }
      g.save();
      for (let v = 0; v < n; v++) {
        for (let u = 0; u < n; u++) {
          const k = v * (n + 1) + u;
          const [p, q, s, t] = [grid[k], grid[k + 1], grid[k + n + 1], grid[k + n + 2]];
          if (!p || !q || !s || !t) continue;
          const xs = [p[0], q[0], s[0], t[0]];
          const ys = [p[1], q[1], s[1], t[1]];
          if (Math.min(...xs) > w || Math.max(...xs) < 0 || Math.min(...ys) > h || Math.max(...ys) < 0) continue;
          const across = [(q[0] - p[0] + t[0] - s[0]) / 2, (q[1] - p[1] + t[1] - s[1]) / 2];
          const down = [(s[0] - p[0] + t[0] - q[0]) / 2, (s[1] - p[1] + t[1] - q[1]) / 2];
          const x = (xs[0] + xs[1] + xs[2] + xs[3]) / 4 - (across[0] + down[0]) / 2;
          const y = (ys[0] + ys[1] + ys[2] + ys[3]) / 4 - (across[1] + down[1]) / 2;
          // 每格多盖出一点，格子之间才没有缝 / Each cell laps over a little, or seams would show.
          const ex = lap / Math.max(1, Math.hypot(across[0], across[1]));
          const ey = lap / Math.max(1, Math.hypot(down[0], down[1]));
          g.setTransform(density * across[0], density * across[1], density * down[0], density * down[1], density * x, density * y);
          // 最外圈没有更多照片可取，就把边上拉宽一点 / At the photo's rim there is no more to take, so the rim is stretched.
          const [u0, v0] = [Math.max(0, u - ex), Math.max(0, v - ey)];
          const [u1, v1] = [Math.min(n, u + 1 + ex), Math.min(n, v + 1 + ey)];
          g.drawImage(img, u0 * sw, v0 * sh, (u1 - u0) * sw, (v1 - v0) * sh, -ex, -ey, 1 + 2 * ex, 1 + 2 * ey);
        }
      }
      g.restore();
    }
    // 远处的没入背景；倒下的、挨着镜头的暗一些 / Far ones sink into the ground; fallen and very near ones are darker.
    const fog = away > focus ? clamp((away / focus - 1) * 0.5) * 0.9 : clamp(1 - away / focus) * 0.5;
    const dark = Math.max(Math.min(0.78, fog), 0.2 * sin);
    if (front && dark > 0.01) path(g, paper.map((c) => at(...c)), `rgba(20,29,39,${dark.toFixed(3)})`);
  };

  const order = cards.map((_, i) => i).sort((a, b) => cards[b].z - cards[a].z);
  for (const i of order) if (cards[i].angle < 1.2) one(i, true);
  veil();
  for (const i of order) one(i, false);
}
