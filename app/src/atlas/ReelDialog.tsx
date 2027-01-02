import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import clsx from "clsx";
import { ChevronLeft, ChevronRight, RectangleHorizontal, RectangleVertical, StickyNote, Trash2 } from "lucide-react";
import { ErrorBanner, IconButton, SegmentedControl, Switch } from "../ui";
import { atlasThumbUrl, type ArtworkItem, type RegionInfo } from "./atlasApi";
import { loadWork } from "./openingPictures";
import { APP_NAME } from "./openingVideo";
import { moveWork, parseReelOptions, REEL_MIN, REEL_STYLES, reelTitle, sampleAt, stillAt, type ReelOptions, type ReelShow, type ReelStyle } from "./reel";
import { ReelPainter } from "./reelPaint";
import { cardFileName, coverCrop, singleWords } from "./shareCard";
import type { Picture } from "./shareCardPaint";
import { AuthorField, FIELD, TextControls } from "./TextControls";
import { useShareText } from "./useShareText";
import { VideoDialog } from "./VideoDialog";
import { shapeName, VIDEO_SIZE, type MakeFrames, type VideoShape } from "./videoEncode";

interface Props {
  /** 按播放顺序 / In the order they are shown. */
  works: readonly ArtworkItem[];
  regions: readonly RegionInfo[];
  /** 年度精选才有：建议的标题，和它下面的数字；语言跟着视频走
   *  For the best of a year: the suggested title and the numbers below it, in the video's language. */
  year?: (t: TFunction) => { title: string; subtitle: string };
  /** 换了顺序或移除了几张 / After reordering or removing. */
  onWorks: (works: readonly ArtworkItem[], moved: boolean) => void;
  /** 不在生命树里的照片从这里取图 / Where the pictures of photos outside the tree come from. */
  pictureOf?: (a: ArtworkItem) => Promise<Picture | null>;
  onClose: () => void;
}

const OPTIONS_KEY = "atlas.reel";
const SHOW_KEYS: (keyof ReelShow)[] = ["otherName", "date", "place"];

/** 一种风格的小样：停在某一刻的画面 / A sample of a style: one frame of it. */
function Still({ make, t, shape }: { make: MakeFrames; t: number; shape: VideoShape }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) make(ref.current, 0.12).draw(t);
  }, [make, t]);
  const [w, h] = VIDEO_SIZE[shape];
  return <canvas ref={ref} className="max-h-full max-w-full rounded-sm" style={{ aspectRatio: `${w} / ${h}` }} />;
}

/** 排序条上的一格，画的是裁好的图 / One photo of the strip, drawn from the cropped picture. */
function Mini({ picture }: { picture: Picture | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = ref.current?.getContext("2d");
    if (!g || !picture) return;
    const c = coverCrop(picture.width, picture.height, { x: 0, y: 0, w: 160, h: 128 }, { x: 0.5, y: 0.5 });
    g.drawImage(picture, c.x, c.y, c.w, c.h, 0, 0, 160, 128);
  }, [picture]);
  return <canvas ref={ref} width={160} height={128} className="h-full w-full object-cover" />;
}

/** 把选好的几张成片做成一段影集视频 / Makes a photo reel of the chosen artworks. */
export function ReelDialog({ works, regions, year, pictureOf, onWorks, onClose }: Props) {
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
  const ofYear = useMemo(() => year?.(tc), [year, tc]);
  const suggested = ofYear?.title ?? reelTitle(works, regions, lang, tc);
  const subtitle = ofYear?.subtitle ?? "";
  const title = typedTitle.trim() || suggested;

  /** null 是读不到 / Null when it cannot be read. */
  const [pictures, setPictures] = useState<ReadonlyMap<number, Picture | null>>(new Map());
  useEffect(() => {
    let alive = true;
    // 打开后只会少不会多，读一次就够 / Photos only ever leave once it is open, so one reading is enough.
    for (const a of works) {
      // 小图放大会糊，宁可说读不到 / A small copy would look blurred, so none is better.
      void (pictureOf?.(a) ?? loadWork(a.id, ["l"])).then((img) => alive && setPictures((p) => new Map(p).set(a.id, img)));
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

  /** 同样的内容，换一种风格 / The same content in any style. */
  const makers = useMemo<Record<ReelStyle, MakeFrames> | null>(() => {
    if (!look || stuck) return null;
    const show = { ...options.show, sci: false, gear: false };
    const shots = works.flatMap((a) => {
      const photo = pictures.get(a.id);
      return photo ? [{ photo, words: singleWords(a, regions, lang, show) }] : [];
    });
    // 一张都不能少 / Not one may be missing.
    if (shots.length < works.length) return null;
    const all = { ...look, title, subtitle, author, appName: options.credit ? APP_NAME[lang] : "" };
    const maker = (style: ReelStyle): MakeFrames => (canvas, density) => new ReelPainter(canvas, shots, options.shape, { ...all, style }, density);
    return Object.fromEntries(REEL_STYLES.map((style) => [style, maker(style)])) as Record<ReelStyle, MakeFrames>;
  }, [look, stuck, works, pictures, regions, lang, options.show, options.credit, options.shape, title, subtitle, author]);
  const make = makers?.[options.style] ?? null;

  const [current, setCurrent] = useState<number | null>(null);
  const [seek, setSeek] = useState<{ t: number }>();
  const [over, setOver] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const at = works.findIndex((a) => a.id === current);
  /** 选中第 i 张，预览停在它的字已经出来的地方 / Picks photo i and shows it with its words already there. */
  const show = (list: readonly ArtworkItem[], i: number) => {
    setCurrent(list[i]?.id ?? null);
    if (list[i]) setSeek({ t: stillAt(i, options.style) });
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
              {pictureOf ? (
                <Mini picture={pictures.get(a.id) ?? null} />
              ) : (
                <img src={atlasThumbUrl("a", a.id, "s")} alt="" draggable={false} className="h-full w-full object-cover" />
              )}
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
      fileName={cardFileName([title, shapeName(options.shape, t)], "mp4")}
      onLeave={() => void text.keepAuthor()}
      seek={seek}
      side={(busy) => (
        <>
          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold text-text-secondary">{t("atlas.share.style")}</h3>
            <div role="radiogroup" aria-label={t("atlas.share.style")} className="grid grid-cols-3 gap-2">
              {REEL_STYLES.map((style) => (
                <button
                  key={style}
                  type="button"
                  role="radio"
                  aria-checked={style === options.style}
                  disabled={busy}
                  onClick={() => {
                    change({ style });
                    // 各种风格快慢不同，停回同一张照片 / Styles differ in pace, so stay on the same photo.
                    setSeek({ t: at < 0 ? 0 : stillAt(at, style) });
                  }}
                  className={clsx(
                    "flex flex-col items-center gap-1.5 rounded-lg border p-1.5 text-xs transition-colors",
                    style === options.style
                      ? "border-accent bg-accent/10 text-text-primary"
                      : "border-border-color text-text-secondary hover:border-accent/60",
                  )}
                >
                  <span className="flex h-24 w-full items-center justify-center">
                    {makers && <Still make={makers[style]} t={sampleAt(style)} shape={options.shape} />}
                  </span>
                  {t(`atlas.reel.${style}`)}
                </button>
              ))}
            </div>
          </section>
          <SegmentedControl<VideoShape>
            value={options.shape}
            onChange={(shape) => !busy && change({ shape })}
            options={[
              { id: "portrait", label: t("atlas.video.portrait"), icon: RectangleVertical },
              { id: "threeFour", label: t("atlas.video.threeFour"), icon: StickyNote },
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
