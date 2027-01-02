import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { save } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { CheckCircle2, Film, FolderOpen, X } from "lucide-react";
import { reveal } from "../api";
import { IS_MAC } from "../platform";
import { Button, ErrorBanner, IconButton, ICON } from "../ui";
import { atlasErrorText, atlasSaveVideo } from "./atlasApi";
import { useEscape } from "./escLayers";
import { encodeVideo, NO_ENCODER, VIDEO_SIZE, type MakeFrames, type VideoShape } from "./videoEncode";

interface Props {
  title: string;
  desc: string;
  shape: VideoShape;
  /** 还没读好时是 null / Null until everything is loaded. */
  make: MakeFrames | null;
  /** 做不成的原因，显示在预览的位置 / Why there is no video, shown where the preview would be. */
  stuck?: string | null;
  fileName: string;
  /** 关闭或导出前要做的事，例如存署名 / Done before closing or exporting, such as keeping the signature. */
  onLeave?: () => void;
  /** 预览下方的选项，导出时应停用 / The options below the preview, to be disabled while exporting. */
  children: (busy: boolean) => ReactNode;
  /** 有它就把选项放在右边 / When given, these options go on the right. */
  side?: (busy: boolean) => ReactNode;
  /** 换一个新值，预览就跳到那一刻 / A new value takes the preview to that moment. */
  seek?: { t: number };
  onClose: () => void;
}

/** 预览只画这么细，够看又不卡 / The preview is drawn at this fraction of the real size. */
const PREVIEW_DENSITY = 0.5;
/** 预览播完停一下再从头来 / A pause before the preview starts over. */
const PREVIEW_PAUSE = 0.6;

/** 导出视频的窗口：预览、选项、另存为、进度和取消。画什么由 `make` 决定。
 *  The export window: preview, options, save as, progress and cancel. `make` decides what is drawn. */
export function VideoDialog({ title, desc, shape, make, stuck, fileName, onLeave, children, side, seek, onClose }: Props) {
  const { t } = useTranslation();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  /** 编完在写文件，已经不能取消 / Encoded and being written: too late to cancel. */
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useRef<AbortController | null>(null);
  const busy = progress !== null;

  useEffect(() => () => job.current?.abort(), []);

  // 所见即所得：预览和导出用同一套画法 / The preview is painted by the very code that paints the video.
  const at = useRef(0);
  useEffect(() => {
    if (seek) at.current = seek.t;
  }, [seek]);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !make || busy) return;
    const frames = make(el, PREVIEW_DENSITY);
    let frame = 0;
    let before = 0;
    const tick = (now: number) => {
      at.current += before ? Math.min((now - before) / 1000, 0.05) : 0;
      before = now;
      if (at.current > frames.seconds + PREVIEW_PAUSE) at.current = 0;
      frames.draw(Math.min(at.current, frames.seconds));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [make, busy]);

  // 内容变了，「已保存」说的就不是眼前这个了 / Once something changes, "saved" is no longer about what is shown.
  useEffect(() => setSavedPath(null), [make]);

  const close = () => {
    if (busy) return;
    onLeave?.();
    onClose();
  };
  useEscape(true, close);

  const run = async () => {
    if (!make) return;
    setError(null);
    setSavedPath(null);
    onLeave?.();
    const abort = new AbortController();
    try {
      const path = await save({ defaultPath: fileName, filters: [{ name: "MP4", extensions: ["mp4"] }] });
      if (!path) return;
      job.current = abort;
      setProgress(0);
      const video = await encodeVideo(VIDEO_SIZE[shape], make, abort.signal, (done, total, frame) => {
        setProgress(done / total);
        const el = canvas.current;
        const g = el?.getContext("2d");
        if (!el || !g) return;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 1;
        g.drawImage(frame, 0, 0, el.width, el.height);
      });
      if (!video) return;
      setSaving(true);
      setSavedPath(await atlasSaveVideo(path, video));
    } catch (e) {
      const noEncoder = e instanceof Error && e.message === NO_ENCODER;
      setError(noEncoder ? t("atlas.video.noEncoder") : atlasErrorText(e, t));
    } finally {
      job.current = null;
      setSaving(false);
      setProgress(null);
    }
  };

  const [width, height] = VIDEO_SIZE[shape];
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-label={title}
        className={clsx(
          "flex max-h-full max-w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl",
          side ? "h-[46rem] w-[66rem]" : "w-[46rem] overflow-y-auto",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
              <Film size={ICON.md} className="shrink-0 text-pick" />
              {title}
            </h2>
            <p className="text-xs text-text-secondary">{desc}</p>
          </div>
          <IconButton icon={X} label={t("atlas.close")} disabled={busy} onClick={close} />
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        <div className={clsx("flex gap-4", side && "min-h-0 flex-1")}>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className={clsx(side ? "min-h-0 flex-1" : "h-[22rem] max-h-[50vh] min-h-40", "flex items-center justify-center rounded-lg bg-black p-2")}>
              {make ? (
                <canvas
                  ref={canvas}
                  className="max-h-full max-w-full rounded"
                  style={{ aspectRatio: `${width} / ${height}` }}
                />
              ) : (
                <span className="text-center text-sm text-text-tertiary">{stuck ?? t("atlas.video.loading")}</span>
              )}
            </div>

            {children(busy)}
          </div>
          {side && <div className="flex w-72 shrink-0 flex-col gap-4 overflow-y-auto pr-1">{side(busy)}</div>}
        </div>

        <div className="flex min-h-8 items-center gap-3">
          {busy ? (
            <>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-primary">
                <div className="h-full bg-accent" style={{ width: `${progress * 100}%` }} />
              </div>
              <span className="text-xs tabular text-text-secondary">
                {saving ? t("atlas.video.saving") : t("atlas.video.progress", { percent: Math.floor(progress * 100) })}
              </span>
              <Button size="sm" variant="secondary" disabled={saving} onClick={() => job.current?.abort()}>
                {t("atlas.cancel")}
              </Button>
            </>
          ) : (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-text-secondary">
                {savedPath && (
                  <>
                    <CheckCircle2 size={ICON.md} className="shrink-0 text-success" />
                    <span className="truncate" title={savedPath}>
                      {t("atlas.video.saved", { name: savedPath.split(/[\\/]/).pop() })}
                    </span>
                    <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void reveal(savedPath)}>
                      {t(IS_MAC ? "send.reveal" : "send.revealExplorer")}
                    </Button>
                  </>
                )}
              </div>
              <Button size="sm" variant="primary" icon={Film} disabled={!make} onClick={() => void run()}>
                {t("atlas.video.start")}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
