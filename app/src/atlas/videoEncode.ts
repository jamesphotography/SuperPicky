/**
 * 把一段画面编成 MP4：逐帧画到画布上，交给系统自带的 H.264 编码器（WebCodecs），再封装成文件。
 * 不经过选片引擎，Mac 和 Windows 走同一套代码。
 *
 * Turns a run of pictures into an MP4: every frame is drawn on a canvas, encoded by the system's own
 * H.264 encoder (WebCodecs) and put into a file. The culling engine takes no part; both systems share
 * this code.
 */
import type { TFunction } from "i18next";

/** 文件名里的画幅；横屏不写 / The shape as part of a file name; landscape goes without. */
export const shapeName = (shape: VideoShape, t: TFunction) =>
  shape === "portrait" ? t("atlas.video.portrait") : shape === "threeFour" ? "3x4" : "";

/** threeFour 是 3:4，图文平台常用 / `threeFour` is 3:4, as photo-sharing feeds like it. */
export type VideoShape = "landscape" | "portrait" | "threeFour";
export const VIDEO_SIZE: Record<VideoShape, [number, number]> = { landscape: [1920, 1080], portrait: [1080, 1920], threeFour: [1080, 1440] };
const FPS = 30;
const BITRATE = 16_000_000;

/** 一段视频：多长，每一刻画什么 / A video: how long it is, and what it shows at any moment. */
export interface VideoFrames {
  readonly seconds: number;
  draw(t: number): void;
}
/** density 1 是成片尺寸 / A density of 1 is the exported size. */
export type MakeFrames = (canvas: HTMLCanvasElement, density: number) => VideoFrames;

/** 让界面喘口气。不用 setTimeout：窗口被盖住时它会慢到一秒一次。
 *  Lets the page breathe. Not setTimeout, which slows to once a second while the window is covered. */
const breathe = () =>
  new Promise<void>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

/** 编不了 H.264 时抛出的错误 / Thrown when the system cannot encode H.264. */
export const NO_ENCODER = "video_no_encoder";

/** 编完返回整个 MP4；取消时返回 null / Resolves to the whole MP4, or null when cancelled. */
export async function encodeVideo(
  [width, height]: readonly [number, number],
  make: MakeFrames,
  signal: AbortSignal,
  onFrame: (done: number, total: number, canvas: HTMLCanvasElement) => void,
): Promise<ArrayBuffer | null> {
  const { BufferTarget, CanvasSource, canEncodeVideo, Mp4OutputFormat, Output } = await import("mediabunny");
  if (!(await canEncodeVideo("avc", { width, height, bitrate: BITRATE }))) throw new Error(NO_ENCODER);
  const canvas = document.createElement("canvas");
  const frames = make(canvas, 1);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const track = new CanvasSource(canvas, { codec: "avc", bitrate: BITRATE, keyFrameInterval: 2 });
  output.addVideoTrack(track, { frameRate: FPS });
  try {
    await output.start();
    const total = Math.ceil(frames.seconds * FPS);
    for (let i = 0; i < total; i++) {
      if (signal.aborted) break;
      frames.draw(i / FPS);
      await track.add(i / FPS, 1 / FPS);
      onFrame(i + 1, total, canvas);
      await breathe();
    }
    if (signal.aborted) {
      await output.cancel();
      return null;
    }
    await output.finalize();
  // 收尾时才点的取消也算 / Cancelling while the file is being closed counts too.
  if (signal.aborted) return null;
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return target.buffer;
}
