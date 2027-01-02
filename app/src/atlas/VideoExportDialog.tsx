import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RectangleHorizontal, RectangleVertical } from "lucide-react";
import type { Language } from "../i18n";
import { SegmentedControl, Switch } from "../ui";
import type { RegionInfo } from "./atlasApi";
import type { OpeningData } from "./AtlasOpening";
import { loadPictures } from "./openingPictures";
import { localDay } from "./openingPlan";
import { loadIcon, VideoPainter, type VideoSource } from "./openingVideo";
import { cardFileName } from "./shareCard";
import { VideoDialog } from "./VideoDialog";
import type { MakeFrames, VideoShape } from "./videoEncode";

interface Props {
  data: OpeningData;
  regions: readonly RegionInfo[];
  /** 从回顾页来时的标题，可以改；没有就不显示标题 / The title when made from the Recap page; absent, none is shown. */
  heading?: string;
  onClose: () => void;
}

/** 把开场动画导出成视频 / Exports the opening as a video. */
export function VideoExportDialog({ data, regions, heading, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [source, setSource] = useState<VideoSource | null>(null);
  const [shape, setShape] = useState<VideoShape>("landscape");
  const [details, setDetails] = useState(true);
  const [credit, setCredit] = useState(true);
  const [own, setOwn] = useState("");
  const title = heading === undefined ? "" : own.trim() || heading;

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

  const make = useMemo<MakeFrames | null>(
    () => source && ((canvas, density) => new VideoPainter(canvas, source, { shape, details, credit, title }, density)),
    [source, shape, details, credit, title],
  );
  const name = [title || `${t("atlas.title")}-${localDay(new Date())}`, shape === "portrait" ? t("atlas.video.portrait") : ""];

  return (
    <VideoDialog
      title={t("atlas.video.title")}
      desc={t(heading === undefined ? "atlas.video.desc" : "atlas.video.yearDesc")}
      shape={shape}
      make={make}
      fileName={cardFileName(name, "mp4")}
      onClose={onClose}
    >
      {(busy) => (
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
          {heading !== undefined && (
            <input
              aria-label={t("atlas.video.heading")}
              className="h-8 min-w-40 flex-1 rounded-md border border-border-color bg-bg-primary px-2 text-sm text-text-primary outline-none focus:border-accent"
              value={own}
              disabled={busy}
              maxLength={60}
              placeholder={heading}
              onChange={(e) => setOwn(e.target.value)}
            />
          )}
        </div>
      )}
    </VideoDialog>
  );
}
