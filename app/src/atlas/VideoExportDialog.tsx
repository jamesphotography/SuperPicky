import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { save } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, Film, FolderOpen, RectangleHorizontal, RectangleVertical, X } from "lucide-react";
import { reveal } from "../api";
import type { Language } from "../i18n";
import { IS_MAC } from "../platform";
import { Button, ErrorBanner, IconButton, SegmentedControl, Switch, ICON } from "../ui";
import { atlasErrorText, atlasSaveVideo, type RegionInfo } from "./atlasApi";
import type { OpeningData } from "./AtlasOpening";
import { useEscape } from "./escLayers";
import { loadPictures } from "./openingPictures";
import { localDay } from "./openingPlan";
import { encodeVideo, loadIcon, NO_ENCODER, VideoPainter, VIDEO_SIZE, type VideoShape, type VideoSource } from "./openingVideo";

interface Props {
  data: OpeningData;
  regions: readonly RegionInfo[];
  onClose: () => void;
}

/** 预览只画这么细，够看又不卡 / The preview is drawn at this fraction of the real size. */
const PREVIEW_DENSITY = 0.5;
/** 预览播完停一下再从头来 / A pause before the preview starts over. */
const PREVIEW_PAUSE = 0.6;

/** 把开场动画导出成视频 / Exports the opening as a video. */
export function VideoExportDialog({ data, regions, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [source, setSource] = useState<VideoSource | null>(null);
  const [shape, setShape] = useState<VideoShape>("landscape");
  const [details, setDetails] = useState(true);
  const [credit, setCredit] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const job = useRef<AbortController | null>(null);
  const busy = progress !== null;

  useEffect(() => {
    let alive = true;
    void Promise.all([loadPictures(data.opening.photos), loadIcon()]).then(([pictures, icon]) => {
      if (!alive) return;
      const font = getComputedStyle(document.body).fontFamily;
      setSource({ ...data, regions, pictures, icon, lang, t, font });
    });
    return () => {
      alive = false;
    };
  }, [data, regions, lang, t]);

  useEffect(() => () => job.current?.abort(), []);

  // 所见即所得：预览和导出用同一套画法 / The preview is painted by the very code that paints the video.
  useEffect(() => {
    const el = canvas.current;
    if (!el || !source || busy) return;
    const painter = new VideoPainter(el, source, { shape, details, credit }, PREVIEW_DENSITY);
    let frame = 0;
    let before = 0;
    let at = 0;
    const tick = (now: number) => {
      at += before ? Math.min((now - before) / 1000, 0.05) : 0;
      before = now;
      if (at > painter.seconds + PREVIEW_PAUSE) at = 0;
      painter.draw(Math.min(at, painter.seconds));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [source, shape, details, credit, busy]);

  const close = () => {
    if (!busy) onClose();
  };
  useEscape(true, close);

  const run = async () => {
    if (!source) return;
    setError(null);
    setSavedPath(null);
    const abort = new AbortController();
    try {
      const path = await save({
        defaultPath: `${t("atlas.title")}-${localDay(new Date())}${shape === "portrait" ? `-${t("atlas.video.portrait")}` : ""}.mp4`,
        filters: [{ name: "MP4", extensions: ["mp4"] }],
      });
      if (!path) return;
      job.current = abort;
      setProgress(0);
      const video = await encodeVideo(source, { shape, details, credit }, abort.signal, (done, total, frame) => {
        setProgress(done / total);
        const el = canvas.current;
        const g = el?.getContext("2d");
        if (!el || !g) return;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 1;
        g.drawImage(frame, 0, 0, el.width, el.height);
      });
      if (!video) return;
      setSavedPath(await atlasSaveVideo(path, video));
    } catch (e) {
      const noEncoder = e instanceof Error && e.message === NO_ENCODER;
      setError(noEncoder ? t("atlas.video.noEncoder") : atlasErrorText(e, t));
    } finally {
      job.current = null;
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
        aria-label={t("atlas.video.title")}
        className="flex max-h-full w-[46rem] max-w-full flex-col gap-3 overflow-y-auto rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
              <Film size={ICON.md} className="shrink-0 text-pick" />
              {t("atlas.video.title")}
            </h2>
            <p className="text-xs text-text-secondary">{t("atlas.video.desc")}</p>
          </div>
          <IconButton icon={X} label={t("atlas.close")} disabled={busy} onClick={onClose} />
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        <div className="flex h-[22rem] max-h-[50vh] min-h-40 items-center justify-center rounded-lg bg-black p-2">
          {source ? (
            <canvas
              ref={canvas}
              className="max-h-full max-w-full rounded"
              style={{ aspectRatio: `${width} / ${height}` }}
            />
          ) : (
            <span className="text-sm text-text-tertiary">{t("atlas.video.loading")}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <SegmentedControl<VideoShape>
            value={shape}
            onChange={(v) => !busy && setShape(v)}
            options={[
              { id: "landscape", label: t("atlas.video.landscape"), icon: RectangleHorizontal },
              { id: "portrait", label: t("atlas.video.portrait"), icon: RectangleVertical },
            ]}
          />
          <Switch checked={details} disabled={busy} onChange={setDetails} label={t("atlas.video.details")} />
          <Switch checked={credit} disabled={busy} onChange={setCredit} label={t("atlas.video.credit")} />
        </div>

        <div className="flex min-h-8 items-center gap-3">
          {busy ? (
            <>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-bg-primary">
                <div className="h-full bg-accent" style={{ width: `${progress * 100}%` }} />
              </div>
              <span className="text-xs tabular text-text-secondary">
                {t("atlas.video.progress", { percent: Math.floor(progress * 100) })}
              </span>
              <Button size="sm" variant="secondary" onClick={() => job.current?.abort()}>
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
              <Button size="sm" variant="primary" icon={Film} disabled={!source} onClick={() => void run()}>
                {t("atlas.video.start")}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
