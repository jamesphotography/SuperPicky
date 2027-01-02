/** 测试用的假画布 / A stand-in canvas for tests. */
import type { Rect } from "./shareCard";

export interface Word extends Rect {
  text: string;
  font: string;
  alpha: number;
}

/** 记下画了什么的假画布：每个字符宽 0.6 个字号 / A canvas that only takes notes; each character is 0.6 em wide. */
export function notebook() {
  const words: Word[] = [];
  const pictures: Rect[] = [];
  /** 画的是哪张，和 pictures 一一对应 / Which picture each of `pictures` was. */
  const sources: unknown[] = [];
  const fills: Rect[] = [];
  const size = () => Number(/([\d.]+)px/.exec(state.font)![1]);
  const state = {
    font: "10px x",
    globalAlpha: 1,
    measureText: (s: string) => ({ width: [...s].length * size() * 0.6 }),
    fillText: (text: string, x: number, y: number) =>
      void words.push({ text, x, y: y - size() * 0.8, w: [...text].length * size() * 0.6, h: size(), font: state.font, alpha: state.globalAlpha }),
    drawImage: (img: unknown, ...a: number[]) => {
      const [x, y, w, h] = a.slice(-4);
      sources.push(img);
      pictures.push({ x, y, w, h });
    },
    fillRect: (x: number, y: number, w: number, h: number) => void fills.push({ x, y, w, h }),
    getTransform: () => ({ a: 1 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  const g = new Proxy(state, { get: (o, k) => (k in o ? o[k as keyof typeof o] : () => {}), set: (o, k, v) => Reflect.set(o, k, v) });
  const canvas = { width: 0, height: 0, getContext: () => g } as unknown as HTMLCanvasElement;
  return { canvas, words, pictures, sources, fills };
}
