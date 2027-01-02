import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, RectangleHorizontal, RectangleVertical, Trash2 } from "lucide-react";
import { ErrorBanner, IconButton, SegmentedControl, Switch } from "../ui";
import { atlasThumbUrl, type ArtworkItem, type RegionInfo } from "./atlasApi";
import { loadWork } from "./openingPictures";
import { APP_NAME } from "./openingVideo";
import { moveWork, parseReelOptions, REEL_MIN, reelTitle, shotStart, type ReelOptions, type ReelShow } from "./reel";
import { ReelPainter } from "./reelPaint";
import { cardFileName, singleWords } from "./shareCard";
import { AuthorField, FIELD, TextControls } from "./TextControls";
import { useShareText } from "./useShareText";
import { VideoDialog } from "./VideoDialog";
import type { MakeFrames, VideoShape } from "./videoEncode";

interface Props {
  /** 按播放顺序 / In the order they are shown. */
  works: readonly ArtworkItem[];
  regions: readonly RegionInfo[];
  /** 换了顺序或移除了几张 / After reordering or removing. */
  onWorks: (works: readonly ArtworkItem[], moved: boolean) => void;
  onClose: () => void;
}

const OPTIONS_KEY = "atlas.reel";
const SHOW_KEYS: (keyof ReelShow)[] = ["otherName", "date", "place"];

/** 把选好的几张成片做成一段影集视频 / Makes a photo reel of the chosen artworks. */
export function ReelDialog({ works, regions, onWorks, onClose }: Props) {
  const { t } = useTranslation();
  const [options, setOptions] = useState<ReelOptions>(() => parseReelOptions(localStorage.getItem(OPTIONS_KEY)));
  const [error, setError] = useState<string | null>(null);
  const change = (next: Partial<ReelOptions>) => {
    const all = { ...options, ...next };
    setOptions(all);
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(all));
  };
  const text = useShareText(options, change, setError);
  const { lang, tc, look, author } = text;
  const [typedTitle, setTypedTitle] = useState("");
  const suggested = reelTitle(works, regions, lang, tc);
  const title = typedTitle.trim() || suggested;

  /** null 是读不到 / Null when it cannot be read. */
  const [pictures, setPictures] = useState<ReadonlyMap<number, HTMLImageElement | null>>(new Map());
  useEffect(() => {
    let alive = true;
    // 打开后只会少不会多，读一次就够 / Photos only ever leave once it is open, so one reading is enough.
    for (const a of works) {
      // 小图放大会糊，宁可说读不到 / A small copy would look blurred, so none is better.
      void loadWork(a.id, ["l"]).then((img) => alive && setPictures((p) => new Map(p).set(a.id, img)));
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lost = works.filter((a) => pictures.get(a.id) === null);
  const stuck =
    lost.length > 0
      ? t("atlas.reel.unreadable", { names: lost.map((a) => a.origFilename).join(t("atlas.reel.comma")) })
      : works.length < REEL_MIN
        ? t("atlas.reel.tooFew", { min: REEL_MIN })
        : null;

  const make = useMemo<MakeFrames | null>(() => {
    if (!look || stuck) return null;
    const show = { ...options.show, sci: false, gear: false };
    const shots = works.flatMap((a) => {
      const photo = pictures.get(a.id);
      return photo ? [{ photo, words: singleWords(a, regions, lang, show) }] : [];
    });
    // 一张都不能少 / Not one may be missing.
    if (shots.length < works.length) return null;
    const all = { ...look, title, author, appName: options.credit ? APP_NAME[lang] : "" };
    return (canvas, density) => new ReelPainter(canvas, shots, options.shape, all, density);
  }, [look, stuck, works, pictures, regions, lang, options.show, options.credit, options.shape, title, author]);

  const [current, setCurrent] = useState<number | null>(null);
  const [seek, setSeek] = useState<{ t: number }>();
  const [over, setOver] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const at = works.findIndex((a) => a.id === current);
  /** 选中第 i 张，预览停在它的字已经出来的地方 / Picks photo i and shows it with its words already there. */
  const show = (list: readonly ArtworkItem[], i: number) => {
    setCurrent(list[i]?.id ?? null);
    if (list[i]) setSeek({ t: shotStart(i) + 0.9 });
  };
  const move = (from: number, to: number) => {
    const next = moveWork(works, from, to);
    if (next === works) return;
    onWorks(next, true);
    show(next, to);
  };
  const endDrag = () => {
    setDragged(null);
    setOver(null);
  };

  const strip = (busy: boolean) => (
    <div className="flex items-center gap-2">
      <ol aria-label={t("atlas.reel.order")} className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto p-1">
        {works.map((a, i) => (
          <li key={a.id} className="shrink-0">
            <button
              type="button"
              disabled={busy}
              draggable={!busy}
              aria-pressed={i === at}
              aria-label={`${i + 1} ${a.origFilename}`}
              title={a.origFilename}
              onClick={() => show(works, i)}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(a.id));
                setDragged(i);
              }}
              onDragOver={(e) => {
                if (dragged === null) return;
                e.preventDefault();
                setOver(i);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged !== null) move(dragged, i);
                endDrag();
              }}
              onDragEnd={endDrag}
              className={clsx(
                "relative block h-16 w-20 overflow-hidden rounded-md bg-bg-primary",
                i === at && "ring-2 ring-accent",
                i === over && i !== dragged && "ring-2 ring-pick",
                i === dragged && "opacity-40",
                pictures.get(a.id) === null && "ring-2 ring-danger",
              )}
            >
              <img src={atlasThumbUrl("a", a.id, "s")} alt="" draggable={false} className="h-full w-full object-cover" />
              <span className="absolute bottom-0.5 left-0.5 rounded bg-black/70 px-1 text-xs tabular text-white">{i + 1}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="flex shrink-0">
        <IconButton icon={ChevronLeft} label={t("atlas.reel.earlier")} disabled={busy || at < 1} onClick={() => move(at, at - 1)} />
        <IconButton
          icon={ChevronRight}
          label={t("atlas.reel.later")}
          disabled={busy || at < 0 || at === works.length - 1}
          onClick={() => move(at, at + 1)}
        />
        <IconButton
          icon={Trash2}
          label={t("atlas.reel.remove")}
          disabled={busy || at < 0}
          onClick={() => {
            const rest = works.filter((_, i) => i !== at);
            onWorks(rest, false);
            show(rest, Math.min(at, rest.length - 1));
          }}
        />
      </div>
    </div>
  );

  return (
    <VideoDialog
      title={t("atlas.reel.title")}
      desc={t("atlas.reel.desc")}
      shape={options.shape}
      make={make}
      stuck={stuck}
      fileName={cardFileName([title, options.shape === "portrait" ? t("atlas.video.portrait") : ""], "mp4")}
      onLeave={() => void text.keepAuthor()}
      seek={seek}
      side={(busy) => (
        <>
          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
          <SegmentedControl<VideoShape>
            value={options.shape}
            onChange={(shape) => !busy && change({ shape })}
            options={[
              { id: "portrait", label: t("atlas.video.portrait"), icon: RectangleVertical },
              { id: "landscape", label: t("atlas.video.landscape"), icon: RectangleHorizontal },
            ]}
          />
          <label className="flex flex-col gap-1 text-xs text-text-secondary">
            {t("atlas.video.heading")}
            <input
              className={FIELD}
              value={typedTitle}
              disabled={busy}
              maxLength={60}
              placeholder={suggested}
              onChange={(e) => setTypedTitle(e.target.value)}
            />
          </label>
          <TextControls options={options} words={text} disabled={busy} onChange={change} />
          <AuthorField words={text} disabled={busy} />
          <section className="flex flex-col gap-2 text-sm">
            <h3 className="text-xs font-semibold text-text-secondary">{t("atlas.share.show")}</h3>
            {SHOW_KEYS.map((key) => (
              <Switch
                key={key}
                checked={options.show[key]}
                disabled={busy}
                onChange={(on) => change({ show: { ...options.show, [key]: on } })}
                label={t(`atlas.share.${key}`)}
              />
            ))}
            <Switch checked={options.credit} disabled={busy} onChange={(credit) => change({ credit })} label={t("atlas.share.credit")} />
          </section>
        </>
      )}
      onClose={onClose}
    >
      {strip}
    </VideoDialog>
  );
}
