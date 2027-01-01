import { useEffect, useRef } from "react";
import { buildClippingMask } from "./histogram";

interface Props {
  src: string;
  highlights: boolean;
  shadows: boolean;
}

const MAX_MASK_EDGE = 960;

/**
 * Translucent highlight (red) and shadow (blue) clipping overlay drawn on top
 * of a photo in Loupe / Compare views. Inherits the parent container's GPU
 * transform so zooming and panning stay perfectly locked to pixels.
 */
export function ClippingOverlay({ src, highlights, shadows }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = highlights || shadows;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas || !src) return;
    let live = true;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (!live || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
      const scale = Math.min(1, MAX_MASK_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);
      try {
        const srcData = ctx.getImageData(0, 0, w, h);
        const mask = ctx.createImageData(w, h);
        buildClippingMask(srcData.data, mask.data, { highlights, shadows });
        if (live) ctx.putImageData(mask, 0, 0);
      } catch {
        // Ignore if image is unreadable.
      }
    };
    img.src = src;
    return () => {
      live = false;
    };
  }, [active, src, highlights, shadows]);

  if (!active) return null;
  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />;
}
