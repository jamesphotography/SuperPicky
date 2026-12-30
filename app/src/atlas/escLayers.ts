/**
 * 图鉴里的浮层按打开顺序叠放，Esc 只关最上面一层；捕获阶段接住，App 就不会再关掉整页。
 * Atlas overlays stack in the order they open and Esc closes only the top one; the key is taken in
 * the capture phase, so App does not go on to close the whole page.
 */
import { useEffect, useRef } from "react";

export function createEscStack() {
  const layers: { close: () => void }[] = [];
  return {
    push(close: () => void): () => void {
      const layer = { close };
      layers.push(layer);
      return () => {
        const i = layers.indexOf(layer);
        if (i >= 0) layers.splice(i, 1);
      };
    },
    handle(e: KeyboardEvent) {
      const top = layers[layers.length - 1];
      if (!top || e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      top.close();
    },
  };
}

const stack = createEscStack();
let listening = false;

/** `active` 为真时，这一层接 Esc / While `active`, this layer takes Esc. */
export function useEscape(active: boolean, close: () => void) {
  // 回调每次渲染都变，放进 ref，免得父层重渲染后跳到子层上面。
  // The callback changes every render; a ref keeps a re-rendering parent from jumping above its child.
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!active) return;
    if (!listening) {
      window.addEventListener("keydown", stack.handle, true);
      listening = true;
    }
    return stack.push(() => latest.current());
  }, [active]);
}
