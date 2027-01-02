import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { save } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { CheckCircle2, Copy, Download, FolderOpen, RectangleHorizontal, RectangleVertical, RotateCcw, Share2, X } from "lucide-react";
import { reveal } from "../api";
import type { Language } from "../i18n";
import { IS_MAC } from "../platform";
import { Button, ErrorBanner, IconButton, SegmentedControl, Switch, ICON } from "../ui";
import {
  atlasCardFonts,
  atlasCopyImage,
  atlasErrorText,
  atlasListArtworks,
  atlasSaveImage,
  atlasSetShareAuthor,
  atlasShareAuthor,
  atlasThumbUrl,
  type ArtworkItem,
  type FontFamily,
  type Recap,
  type RegionInfo,
} from "./atlasApi";
import { loadOwnFont } from "./cardFonts";
import { useEscape } from "./escLayers";
import { loadImage } from "./openingPictures";
import { APP_NAME } from "./openingVideo";
import {
  CARD_SIZES,
  cardFileName,
  cardLanguage,
  coverCrop,
  fontsFor,
  HAN_FACES,
  LATIN_FACES,
  ownFace,
  ownName,
  parseOptions,
  pickWorks,
  plumageOf,
  rankCandidates,
  SINGLE_STYLES,
  singleWords,
  swapWork,
  YEAR_STYLES,
  yearTitle,
  yearWords,
  type CardOptions,
  type CardShape,
  type CardShow,
  type CardSize,
  type CardTone,
  type Focus,
  type HanFace,
  type LatinFace,
  type SingleStyle,
  type YearStyle,
} from "./shareCard";
import { CARD_SIZE, cardJpeg, paintCard, singleCell, yearCells, type Card, type CardLook } from "./shareCardPaint";

export type ShareTarget = { kind: "single"; artwork: ArtworkItem } | { kind: "year"; recap: Recap };

interface Props {
  target: ShareTarget;
  regions: readonly RegionInfo[];
  onClose: () => void;
}

const OPTIONS_KEY = "atlas.shareCard";
const PREVIEW_DENSITY = 0.6;
const SAMPLE_DENSITY = 0.11;
/** 鸟多半略高于正中 / Birds mostly sit a little above the middle. */
const START_FOCUS: Focus = { x: 0.5, y: 0.45 };
const SHOW_KEYS: (keyof CardShow)[] = ["otherName", "sci", "date", "place", "gear"];
const FIELD = "h-8 w-full rounded-md border border-border-color bg-bg-primary px-2 text-sm text-text-primary outline-none focus:border-accent";

/** 依次试各个尺寸，都读不到就是 null / Tries each size in turn; null when none can be read. */
async function loadWork(id: number, sizes: readonly ("s" | "m" | "l")[]): Promise<HTMLImageElement | null> {
  for (const size of sizes) {
    const img = await loadImage(atlasThumbUrl("a", id, size)).catch(() => null);
    if (img) return img;
  }
  return null;
}

function swatchesOf(img: HTMLImageElement): string[] {
  const edge = 72;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = edge;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return [];
  g.drawImage(img, 0, 0, edge, edge);
  return plumageOf(g.getImageData(0, 0, edge, edge).data, edge, edge);
}

/** 一张画好的卡；内容一变就重画，预览和款式小样都用它 / A painted card, redrawn whenever it changes. */
function CardCanvas({ card, look, density, className }: { card: Card; look: CardLook; density: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) paintCard(ref.current, card, look, density);
  }, [card, look, density]);
  const [w, h] = CARD_SIZE[look.shape];
  return <canvas ref={ref} className={className} style={{ aspectRatio: `${w} / ${h}` }} />;
}

interface FaceSelectProps<T extends HanFace | LatinFace> {
  label: string;
  faces: readonly { id: T; label: string }[];
  fonts: readonly { name: string; label: string }[];
  value: T;
  disabled: boolean;
  onChange: (face: T) => void;
}

function FaceSelect<T extends HanFace | LatinFace>({ label, faces, fonts, value, disabled, onChange }: FaceSelectProps<T>) {
  const { t } = useTranslation();
  const own = ownName(value);
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-text-secondary">
      {label}
      <select className={FIELD} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        <optgroup label={t("atlas.share.suggested")}>
          {faces.map((face) => (
            <option key={face.id} value={face.id}>
              {face.label}
            </option>
          ))}
        </optgroup>
        <optgroup label={t("atlas.share.myFonts")}>
          {/* 列表还没读来，或换了卡片语言，选中的也要看得见 / The chosen one shows even while it is not listed. */}
          {own && !fonts.some((f) => f.name === own) && <option value={value}>{own}</option>}
          {fonts.map((f) => (
            <option key={f.name} value={ownFace(f.name)}>
              {f.label}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

/** 把一张成片或一年的回顾做成卡片 / Makes a card of one artwork, or of a year. */
export function ShareCardDialog({ target, regions, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const [options, setOptions] = useState<CardOptions>(() => parseOptions(localStorage.getItem(OPTIONS_KEY)));
  const ui = i18n.language as Language;
  /** 卡上的语言可以和界面不同 / The card may speak another language than the interface. */
  const lang = cardLanguage(options.lang, ui);
  const tc = useMemo(() => i18n.getFixedT(lang), [i18n, lang]);
  const [fonts, setFonts] = useState<readonly FontFamily[]>([]);
  const hanFonts = useMemo(() => fontsFor("han", fonts, lang, ui), [fonts, lang, ui]);
  const latinFonts = useMemo(() => fontsFor("latin", fonts, lang, ui), [fonts, lang, ui]);
  /** 卡上正在用的字体；自己的字体读好了才换上 / The faces in use; the user's own take over once loaded. */
  const [faces, setFaces] = useState<{ han: HanFace; latin: LatinFace }>({ han: "auto", latin: "auto" });
  const [author, setAuthor] = useState("");
  const [title, setTitle] = useState("");
  const [font, setFont] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ path: string | null } | null>(null);

  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [focus, setFocus] = useState(START_FOCUS);
  const [ground, setGround] = useState(0);
  const drag = useRef<{ x: number; y: number; focus: Focus; now: Focus } | null>(null);
  /** 小样等松手再跟上，拖动时只重画大图 / The samples catch up on release, so a drag repaints only the preview. */
  const [settled, setSettled] = useState(START_FOCUS);

  const [ranked, setRanked] = useState<ArtworkItem[] | null>(null);
  const [works, setWorks] = useState<readonly ArtworkItem[]>([]);
  const [swapped, setSwapped] = useState(false);
  /** 读不到的，不再选 / Unreadable ones are not picked again. */
  const broken = useRef(new Set<number>());
  /** 做不成卡的原因，留在预览的位置上 / Why there is no card, kept where the preview would be. */
  const [stuck, setStuck] = useState<string | null>(null);
  /** 用户改过署名才写回；没读到的旧署名不能被空值盖掉。
   *  Only an edited name is written back, so one that failed to load is never replaced by nothing. */
  const named = useRef(false);
  const [pictures, setPictures] = useState<ReadonlyMap<number, HTMLImageElement>>(new Map());

  const change = (next: Partial<CardOptions>) => {
    const all = { ...options, ...next };
    setOptions(all);
    setDone(null);
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(all));
  };

  useEffect(() => {
    let alive = true;
    const family = getComputedStyle(document.body).fontFamily;
    // 没读进来的字重会先画成别的字体 / A weight not loaded yet would be painted in another face.
    void Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 20px ${family}`)))
      .catch(() => {})
      .then(() => alive && setFont(family));
    // 列不出来也能做卡，只是少了自己的字体 / Cards can still be made without the list.
    atlasCardFonts()
      .then((all) => alive && setFonts(all))
      .catch(() => {});
    atlasShareAuthor()
      .then((a) => alive && !named.current && setAuthor(a ?? ""))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    if (target.kind === "single") {
      // 小图放大会糊，宁可不做 / A small copy would look blurred, so none is better.
      void loadWork(target.artwork.id, ["l"]).then((img) => {
        if (!alive) return;
        setPhoto(img);
        if (!img) setStuck(t("atlas.share.noPhoto"));
      });
    } else {
      atlasListArtworks({})
        .then((list) => {
          if (!alive) return;
          const best = rankCandidates(list, target.recap.year);
          setRanked(best);
          setWorks(pickWorks(best));
        })
        .catch((e) => alive && setStuck(atlasErrorText(e, t)));
    }
    return () => {
      alive = false;
    };
    // 打开后对象不会换 / The target never changes while the dialog is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const missing = works.filter((a) => !pictures.has(a.id));
    if (!missing.length) return;
    let alive = true;
    void Promise.all(missing.map(async (a) => [a.id, await loadWork(a.id, ["m", "s"])] as const)).then((loaded) => {
      if (!alive) return;
      const bad = loaded.filter(([, img]) => !img).map(([id]) => id);
      if (bad.length) {
        bad.forEach((id) => broken.current.add(id));
        // 原位补上；没有可补的就少一张 / Replaced in place, or dropped when nothing is left.
        const filled = bad.reduce<readonly ArtworkItem[]>(
          (list, id) => swapWork(list, list.findIndex((a) => a.id === id), ranked ?? [], broken.current),
          works,
        );
        setWorks(filled.filter((a) => !broken.current.has(a.id)));
      }
      setPictures((p) => new Map([...p, ...loaded.filter((l): l is [number, HTMLImageElement] => l[1] !== null)]));
    });
    return () => {
      alive = false;
    };
  }, [works, pictures, ranked]);

  useEffect(() => {
    let alive = true;
    const { han, latin } = options;
    const load = async (key: "han" | "latin", name: string | null) => {
      if (!name) return true;
      try {
        await loadOwnFont(name);
        return true;
      } catch {
        if (alive) {
          change({ [key]: "auto" });
          setError(t("atlas.share.fontFailed", { name }));
        }
        return false;
      }
    };
    void Promise.all([load("han", ownName(han)), load("latin", ownName(latin))]).then(
      (ok) => alive && ok.every(Boolean) && setFaces({ han, latin }),
    );
    return () => {
      alive = false;
    };
    // 只在换字体时重来 / Only a change of font matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.han, options.latin]);

  const swatches = useMemo(() => (photo ? swatchesOf(photo) : []), [photo]);
  const look = useMemo<CardLook | null>(
    () =>
      font === null
        ? null
        : { shape: options.shape, tone: options.tone, author: author.trim(), appName: options.credit ? APP_NAME[lang] : "", font,
            han: faces.han, latin: faces.latin, size: options.size },
    [font, options.shape, options.tone, options.credit, faces, options.size, author, lang],
  );

  /** 同样的内容，换一种款式 / The same content in any style. */
  const cards = useMemo((): Map<SingleStyle | YearStyle, Card> => {
    if (target.kind === "single") {
      if (!photo) return new Map();
      const words = singleWords(target.artwork, regions, lang, options.show);
      return new Map(
        SINGLE_STYLES.map((style) => [style, { kind: "single", style, photo, focus: settled, swatches, ground, words }] as const),
      );
    }
    const photos = works.flatMap((a) => pictures.get(a.id) ?? []);
    if (!photos.length || photos.length < works.length) return new Map();
    const words = yearWords(target.recap, lang, tc, title);
    return new Map(YEAR_STYLES.map((style) => [style, { kind: "year", style, photos, words }] as const));
  }, [target, photo, settled, swatches, ground, works, pictures, regions, lang, options.show, title, tc]);

  // 换照片时先留着上一张，不闪 / The last card stays while a new photo loads.
  const [shown, setShown] = useState<Card | null>(null);
  const style = target.kind === "single" ? options.single : options.year;
  const sample = cards.get(style) ?? null;
  const card = useMemo(() => (sample?.kind === "single" ? { ...sample, focus } : sample), [sample, focus]);
  useEffect(() => {
    if (card) setShown(card);
  }, [card]);
  const preview = card ?? shown;

  useEffect(() => {
    if (ranked && !works.length) setStuck(t("atlas.share.noPhoto"));
  }, [ranked, works, t]);

  const keepAuthor = async () => {
    if (!named.current) return;
    await atlasSetShareAuthor(author.trim() || null).catch((e) => setError(atlasErrorText(e, t)));
  };
  const close = () => {
    if (busy) return;
    // 按 Esc 关闭时输入框不一定先失焦 / Esc may close the dialog before the field loses focus.
    void keepAuthor();
    onClose();
  };
  useEscape(true, close);

  const run = async (act: (c: Card, l: CardLook) => Promise<{ path: string | null } | null>) => {
    if (!card || !look) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await keepAuthor();
      setDone(await act(card, look));
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const saveCard = () =>
    run(async (c, l) => {
      const names = c.kind === "single" ? [c.words.name, c.words.date] : [c.words.title];
      const path = await save({ defaultPath: cardFileName(names), filters: [{ name: "JPEG", extensions: ["jpg", "jpeg"] }] });
      return path ? { path: await atlasSaveImage(path, await cardJpeg(c, l)) } : null;
    });
  const copyCard = () =>
    run(async (c, l) => {
      const jpeg = await cardJpeg(c, l);
      try {
        await atlasCopyImage(jpeg);
      } catch {
        setError(t("atlas.share.copyFailed"));
        return null;
      }
      return { path: null };
    });

  /** 预览上的一点在卡上的位置 / A point of the preview in card pixels. */
  const onCard = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const [w, h] = CARD_SIZE[options.shape];
    return { x: ((e.clientX - box.left) * w) / box.width, y: ((e.clientY - box.top) * h) / box.height };
  };
  const press = (e: PointerEvent<HTMLElement>) => {
    if (busy || !card || e.button !== 0) return;
    const at = onCard(e);
    if (card.kind === "single") {
      if (card.style === "gallery") return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { ...at, focus, now: focus };
      return;
    }
    const i = yearCells(card.style, works.length, options.shape).findIndex(
      (r) => at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h,
    );
    if (i < 0) return;
    const next = swapWork(works, i, ranked ?? [], broken.current);
    if (next === works) return;
    setWorks(next);
    setSwapped(true);
    setDone(null);
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const from = drag.current;
    if (!from || !photo || card?.kind !== "single" || card.style === "gallery") return;
    const at = onCard(e);
    const cell = singleCell(card.style, options.shape);
    const crop = coverCrop(photo.width, photo.height, cell, from.focus);
    const k = crop.w / cell.w;
    const slide = (was: number, by: number, spare: number) =>
      spare > 0.5 ? Math.min(1, Math.max(0, was - (by * k) / spare)) : was;
    from.now = {
      x: slide(from.focus.x, at.x - from.x, photo.width - crop.w),
      y: slide(from.focus.y, at.y - from.y, photo.height - crop.h),
    };
    setFocus(from.now);
    setDone(null);
  };
  const release = () => {
    if (drag.current) setSettled(drag.current.now);
    drag.current = null;
  };

  const single = target.kind === "single";
  const [cardW, cardH] = CARD_SIZE[options.shape];
  const movable = single && options.single !== "gallery";
  const spare = (ranked?.length ?? 0) > works.length + broken.current.size;
  const hint = movable ? t("atlas.share.dragHint") : spare ? t("atlas.share.swapHint") : "";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        role="dialog"
        aria-label={t("atlas.share.title")}
        className="flex h-[46rem] max-h-full w-[66rem] max-w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
            <Share2 size={ICON.md} className="shrink-0 text-pick" />
            {t("atlas.share.title")}
          </h2>
          <IconButton icon={X} label={t("atlas.close")} disabled={busy} onClick={close} />
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        <div className="flex min-h-0 flex-1 gap-4">
          <div className="flex min-w-0 flex-1 flex-col items-center gap-2">
            <div className="flex min-h-0 w-full flex-1 items-center justify-center rounded-lg bg-bg-primary p-4 [container-type:size]">
              {preview && look ? (
                <div
                  className={clsx(
                    "flex shrink-0 touch-none shadow-2xl select-none",
                    movable && "cursor-grab active:cursor-grabbing",
                    !single && spare && "cursor-pointer",
                  )}
                  // 宽高都要放得下，比例不能变 / Fits both ways without changing its proportions.
                  style={{ aspectRatio: `${cardW} / ${cardH}`, width: `min(100cqw, calc(100cqh * ${cardW / cardH}))` }}
                  onPointerDown={press}
                  onPointerMove={move}
                  onPointerUp={release}
                  onPointerCancel={release}
                >
                  <CardCanvas card={preview} look={look} density={PREVIEW_DENSITY} className="h-full w-full" />
                </div>
              ) : (
                <span className="text-center text-sm text-text-tertiary">{stuck ?? t("atlas.video.loading")}</span>
              )}
            </div>
            <div className="flex h-6 items-center gap-3 text-xs text-text-tertiary">
              {hint}
              {swapped && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={RotateCcw}
                  disabled={busy}
                  onClick={() => {
                    setWorks(pickWorks((ranked ?? []).filter((a) => !broken.current.has(a.id))));
                    setSwapped(false);
                    setDone(null);
                  }}
                >
                  {t("atlas.share.reset")}
                </Button>
              )}
            </div>
          </div>

          <div className="flex w-72 shrink-0 flex-col gap-4 overflow-y-auto pr-1">
            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold text-text-secondary">{t("atlas.share.style")}</h3>
              <div role="radiogroup" aria-label={t("atlas.share.style")} className={clsx("grid gap-2", single ? "grid-cols-2" : "grid-cols-3")}>
                {(single ? SINGLE_STYLES : YEAR_STYLES).map((id) => {
                  const sample = cards.get(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={id === style}
                      disabled={busy}
                      onClick={() => change(single ? { single: id as SingleStyle } : { year: id as YearStyle })}
                      className={clsx(
                        "flex flex-col items-center gap-1.5 rounded-lg border p-2 text-xs transition-colors",
                        id === style
                          ? "border-accent bg-accent/10 text-text-primary"
                          : "border-border-color text-text-secondary hover:border-accent/60",
                      )}
                    >
                      <span className="flex h-24 w-full items-center justify-center">
                        {sample && look && (
                          <CardCanvas card={sample} look={look} density={SAMPLE_DENSITY} className="max-h-full max-w-full" />
                        )}
                      </span>
                      {t(`atlas.share.${id}`)}
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="flex flex-col gap-2">
              <SegmentedControl<CardShape>
                value={options.shape}
                onChange={(shape) => !busy && change({ shape })}
                options={[
                  { id: "portrait", label: t("atlas.video.portrait"), icon: RectangleVertical },
                  { id: "landscape", label: t("atlas.video.landscape"), icon: RectangleHorizontal },
                ]}
              />
              {/* 羽色款的底色来自照片，不分深浅 / Plumage takes its ground from the photo, not from a tone. */}
              {single && options.single === "plumage" ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs text-text-secondary">{t("atlas.share.ground")}</span>
                  <div className="flex gap-2">
                    {swatches.map((color, i) => (
                      <button
                        key={color}
                        type="button"
                        aria-label={color}
                        aria-pressed={i === ground}
                        disabled={busy}
                        onClick={() => {
                          setGround(i);
                          setDone(null);
                        }}
                        style={{ background: color }}
                        className={clsx(
                          "h-8 flex-1 rounded-md border-2",
                          i === ground ? "border-accent" : "border-border-color hover:border-accent/60",
                        )}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <SegmentedControl<CardTone>
                  value={options.tone}
                  onChange={(tone) => !busy && change({ tone })}
                  options={[
                    { id: "dark", label: t("atlas.share.dark") },
                    { id: "light", label: t("atlas.share.light") },
                  ]}
                />
              )}
            </div>

            <section className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold text-text-secondary">{t("atlas.share.text")}</h3>
              <SegmentedControl<"zh" | "en">
                value={lang === "en" ? "en" : "zh"}
                onChange={(next) => !busy && change({ lang: next })}
                options={[
                  { id: "zh", label: t("atlas.share.zh") },
                  { id: "en", label: t("atlas.share.en") },
                ]}
              />
              <SegmentedControl<CardSize>
                value={options.size}
                onChange={(size) => !busy && change({ size })}
                options={CARD_SIZES.map((id) => ({ id, label: t(`atlas.share.${id}`) }))}
              />
              <div className="grid grid-cols-2 gap-2">
                <FaceSelect<HanFace>
                  label={t("atlas.share.hanFace")}
                  fonts={hanFonts}
                  faces={HAN_FACES.map((id) => ({ id, label: t(`atlas.share.${id}`) }))}
                  value={options.han}
                  disabled={busy}
                  onChange={(han) => change({ han })}
                />
                <FaceSelect<LatinFace>
                  label={t("atlas.share.latinFace")}
                  fonts={latinFonts}
                  faces={LATIN_FACES.map((id) => ({ id, label: t(`atlas.share.${id}`) }))}
                  value={options.latin}
                  disabled={busy}
                  onChange={(latin) => change({ latin })}
                />
              </div>
            </section>

            {target.kind === "year" && (
              <label className="flex flex-col gap-1 text-xs text-text-secondary">
                {t("atlas.share.cardTitle")}
                <input
                  className={FIELD}
                  value={title}
                  disabled={busy}
                  maxLength={60}
                  placeholder={yearTitle(target.recap, tc)}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDone(null);
                  }}
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs text-text-secondary">
              {t("atlas.share.author")}
              <input
                className={FIELD}
                value={author}
                disabled={busy}
                maxLength={60}
                placeholder={t("atlas.share.authorHint")}
                onChange={(e) => {
                  named.current = true;
                  setAuthor(e.target.value);
                  setDone(null);
                }}
                onBlur={() => void keepAuthor()}
              />
            </label>

            <section className="flex flex-col gap-2 text-sm">
              <h3 className="text-xs font-semibold text-text-secondary">{t("atlas.share.show")}</h3>
              {single &&
                SHOW_KEYS.map((key) => (
                  <Switch
                    key={key}
                    checked={options.show[key]}
                    disabled={busy}
                    onChange={(on) => change({ show: { ...options.show, [key]: on } })}
                    label={t(`atlas.share.${key}`)}
                  />
                ))}
              <Switch
                checked={options.credit}
                disabled={busy}
                onChange={(credit) => change({ credit })}
                label={t("atlas.share.credit")}
              />
            </section>
          </div>
        </div>

        <div className="flex min-h-8 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-text-secondary">
            {done && (
              <>
                <CheckCircle2 size={ICON.md} className="shrink-0 text-success" />
                <span className="truncate" title={done.path ?? undefined}>
                  {done.path
                    ? t("atlas.video.saved", { name: done.path.split(/[\\/]/).pop() })
                    : t("atlas.share.copied")}
                </span>
                {done.path && (
                  <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void reveal(done.path!)}>
                    {t(IS_MAC ? "send.reveal" : "send.revealExplorer")}
                  </Button>
                )}
              </>
            )}
          </div>
          <Button size="sm" variant="secondary" icon={Copy} disabled={!card || !look || busy} onClick={() => void copyCard()}>
            {t("atlas.share.copy")}
          </Button>
          <Button size="sm" variant="primary" icon={Download} disabled={!card || !look || busy} onClick={() => void saveCard()}>
            {t("atlas.share.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}
