import clsx from "clsx";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { open as pickDialog } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, Bird, ChevronLeft, ChevronRight, Columns2, Crown, FolderOpen, FolderPlus, Grid3x3, Images, Layers, ListFilter, MoreHorizontal, Search, Square, Star, TreePine, X } from "lucide-react";
import { reveal } from "../api";
import { atlasRegionList, formatShortDate, regionDisplayName, type RegionInfo } from "../atlas/atlasApi";
import { SpeciesPicker } from "../atlas/SpeciesPicker";
import { useEscape } from "../atlas/escLayers";
import { errorText } from "../errorText";
import type { Language } from "../i18n";
import { latestGate } from "../latest";
import { IS_MAC } from "../platform";
import type { SpeciesName } from "../spWriteback";
import { Button, ErrorBanner, IconButton, ICON, MenuButton, Popover, Slider, Switch } from "../ui";
import { BEST_SORTS, birdRatio, figure, findSpecies, isUnsure, librarySpeciesName, savedSort, savedTile, saveSort, saveTile, splitPath, TILE, waterfall, type BestSort, type Box } from "./best";
import {
  bestThumbUrl,
  birdLibraryBest,
  birdLibraryChoose,
  birdLibraryScan,
  birdLibraryScanCancel,
  birdLibrarySpecies,
  wholePhotoUrl,
  type BestPhoto,
  type BestPhotos,
  type LibrarySpecies,
} from "./libraryApi";

interface Props {
  /** 打开时先看哪种鸟 / The species to start with. */
  initialKey: string | null;
  /** 盖在生命树上面：Esc 只关这一页 / Shown over the atlas: Esc closes only this page. */
  overAtlas: boolean;
  onOpenPhoto: (folder: string, fileName: string) => void;
  onChangeSpecies: (path: string, species: SpeciesName) => Promise<void>;
  /** 收进生命树；没开作品图鉴时没有 / Adds to the atlas, when that is switched on. */
  onRecord?: (path: string) => void;
  onClose: () => void;
}

const SELECT = "h-8 rounded-md border border-border-color bg-bg-primary px-2 text-sm text-text-primary";
const GAP = 8;

/** 一种鸟在各个文件夹里的全部照片，铺成瀑布流 / Every photo of a species across the culled folders, as a waterfall. */
export function BestPhotosPage({ initialKey, overAtlas, onOpenPhoto, onChangeSpecies, onRecord, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [species, setSpecies] = useState<LibrarySpecies[] | null>(null);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string | null>(initialKey);
  const [sort, setSort] = useState<BestSort>(savedSort);
  const [year, setYear] = useState<string | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const [flying, setFlying] = useState(false);
  const [collapse, setCollapse] = useState(false);
  const [tile, setTile] = useState(savedTile);
  const [best, setBest] = useState<{ key: string; list: BestPhotos } | null>(null);
  const [version, setVersion] = useState(0);
  const [scan, setScan] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<BestPhoto | null>(null);
  const [begin] = useState(latestGate);

  useEscape(overAtlas, onClose);

  useEffect(() => {
    atlasRegionList().then(setRegions).catch((e) => console.error("best photos: regions", e));
    const changed = listen("bird-library-changed", () => setVersion((v) => v + 1));
    const progress = listen<{ done: number; total: number }>("bird-library-scan", (e) => setScan((s) => s && e.payload));
    return () => {
      void changed.then((off) => off());
      void progress.then((off) => off());
      void birdLibraryScanCancel();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    birdLibrarySpecies()
      .then((s) => alive && setSpecies(s))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [version]);

  const named = species?.filter((s) => s.key) ?? [];
  // 选中的鸟种可能刚被改没了 / The chosen species may have just been renamed away.
  const shownSpecies = species?.find((s) => s.key === picked) ?? named[0] ?? species?.[0] ?? null;
  const current = shownSpecies?.key ?? null;
  const hasSpecies = shownSpecies !== null;
  const nameOf = useCallback(
    (s: Pick<LibrarySpecies, "cn" | "zhTw" | "en">) => librarySpeciesName(s, lang) || t("best.unnamed"),
    [lang, t],
  );

  useEffect(() => {
    if (current === null) return;
    const isLatest = begin();
    birdLibraryBest(current, { sort, year, place, flying, collapse })
      .then((list) => isLatest() && setBest({ key: current, list }))
      .catch((e) => isLatest() && setError(errorText(e)));
  }, [begin, current, sort, year, place, flying, collapse, version]);

  // 换了鸟种，上一种的照片先撤下，免得张冠李戴 / Never show one species' photos under another's name.
  const list = best && best.key === current ? best.list : null;
  const photos = useMemo(() => list?.photos ?? [], [list]);

  /** 没有鸟的位置时显示整张，比例要等图出来才知道 / Whole photos tell their ratio once loaded. */
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const learnRatio = useCallback((path: string, ratio: number) => setRatios((r) => (r[path] === ratio ? r : { ...r, [path]: ratio })), []);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ width: 0, height: 0, top: 0 });
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ width: el.clientWidth, height: el.clientHeight, top: el.scrollTop });
    const size = new ResizeObserver(measure);
    size.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      size.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [hasSpecies]);
  const layout = useMemo(
    () => waterfall(photos.map((p) => birdRatio(p.bbox) ?? ratios[p.path] ?? 1.5), view.width, tile, GAP),
    [photos, ratios, view.width, tile],
  );
  /** 改大小时，刚才最上面的那张还留在最上面 / Resizing keeps the photo at the top where it was. */
  const anchor = useRef<number | null>(null);
  const resize = (width: number) => {
    anchor.current ??= view.top > 0 ? layout.boxes.findIndex((b) => b.y + b.h / 2 >= view.top) : null;
    setTile(width);
    saveTile(width);
  };
  useLayoutEffect(() => {
    const box = anchor.current === null ? undefined : layout.boxes[anchor.current];
    anchor.current = null;
    if (box) scroller.current?.scrollTo({ top: box.y });
    // 只在改大小时归位 / Only after a resize.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tile]);
  // 先出屏幕内的，停下来再往后多备两屏 / What is on screen comes first; two more screens once scrolling rests.
  const [resting, setResting] = useState(false);
  useEffect(() => {
    setResting(false);
    const timer = window.setTimeout(() => setResting(true), 300);
    return () => window.clearTimeout(timer);
  }, [view, photos]);
  const onScreen = (i: number) => {
    const b = layout.boxes[i];
    const spare = view.height * (resting ? 2 : 0.25);
    return b.y < view.top + view.height + spare && b.y + b.h > view.top - spare;
  };
  // 换鸟种、排序或筛选后从头看 / Back to the top for another species, order or filter.
  useEffect(() => scroller.current?.scrollTo({ top: 0 }), [current, sort, year, place, flying, collapse]);

  /** 关上大图时停在刚看的那张 / Closing a photo leaves the page at it. */
  const closeViewer = () => {
    const box = layout.boxes[photos.findIndex((p) => p.path === viewing)];
    if (box && (box.y < view.top || box.y + box.h > view.top + view.height)) {
      scroller.current?.scrollTo({ top: box.y - (view.height - box.h) / 2 });
    }
    setViewing(null);
  };

  const pick = (key: string) => {
    setPicked(key);
    setYear(null);
    setPlace(null);
    setFlying(false);
  };
  const active = [year, place, flying, collapse].filter(Boolean).length;

  const addFolders = async () => {
    const root = await pickDialog({ directory: true, title: t("best.addTitle") });
    if (typeof root !== "string") return;
    setScan({ done: 0, total: 0 });
    setNotice(null);
    setError(null);
    try {
      const done = await birdLibraryScan(root);
      setNotice(done.folders ? t("best.added", { count: done.folders }) : done.cancelled ? null : t("best.noneFound"));
      if (done.unreadable.length) setError(t("best.unreadable", { count: done.unreadable.length, folders: done.unreadable.slice(0, 3).join("\n") }));
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setScan(null);
    }
  };

  const choose = async (p: BestPhoto) => {
    if (current === null) return;
    try {
      await birdLibraryChoose(current, p.chosen ? null : p.path);
      setVersion((v) => v + 1);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const changeSpecies = async (p: BestPhoto, to: SpeciesName) => {
    setRenaming(null);
    try {
      await onChangeSpecies(p.path, to);
      setViewing(null);
      setNotice(t("best.changed", { name: lang === "en" ? to.en : to.cn || to.en }));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const openFolder = (p: BestPhoto) => {
    const { dir, name } = splitPath(p.path);
    onOpenPhoto(dir, name);
  };

  const scanning = scan && (
    <div className="flex items-center gap-3 rounded-md bg-accent/10 px-3 py-2 text-sm text-text-primary">
      <span className="flex-1 tabular">
        {scan.total ? t("best.scanning", { done: scan.done, total: scan.total }) : t("best.searching")}
      </span>
      <Button size="sm" variant="ghost" onClick={() => void birdLibraryScanCancel()}>
        {t("common.cancel")}
      </Button>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 bg-bg-primary p-4">
      {scanning}
      {notice && (
        <div className="flex items-center gap-2 rounded-md bg-pick/15 px-3 py-2 text-sm text-text-primary">
          <span className="flex-1">{notice}</span>
          <IconButton icon={X} size="sm" label={t("common.close")} onClick={() => setNotice(null)} />
        </div>
      )}
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {species && species.length === 0 ? (
        <div className="relative flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <IconButton icon={X} label={t("common.close")} onClick={onClose} className="absolute top-0 right-0" />
          <Images size={ICON.hero} className="text-text-tertiary" />
          <p className="text-base text-text-primary">{t("best.empty")}</p>
          <p className="max-w-[32rem] text-sm text-text-secondary">{t("best.emptyHint")}</p>
          <Button variant="primary" icon={FolderPlus} disabled={scan !== null} onClick={() => void addFolders()}>
            {t("best.add")}
          </Button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4">
          <aside className="flex w-52 shrink-0 flex-col gap-2">
            <div className="relative">
              <Search size={ICON.sm} className="absolute top-1/2 left-2.5 -translate-y-1/2 text-text-tertiary" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("best.search")}
                className="h-8 w-full rounded-md border border-border-color bg-bg-secondary pr-2 pl-8 text-sm text-text-primary outline-none focus:border-accent"
              />
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto">
              {/* 没认出鸟种的放在最后 / Birds without a name go last. */}
              {findSpecies([...named, ...(species ?? []).filter((s) => !s.key)], search).map((s) => (
                <li key={s.key}>
                  <button
                    type="button"
                    aria-current={s.key === current}
                    onClick={() => pick(s.key)}
                    className={clsx(
                      "flex w-full items-baseline gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
                      s.key === current ? "bg-card-active text-text-primary" : "text-text-secondary hover:bg-card-active/60",
                      !s.key && "italic",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{nameOf(s)}</span>
                    <span className="text-xs tabular text-text-tertiary">{s.photos.toLocaleString()}</span>
                  </button>
                </li>
              ))}
            </ul>
            <Button size="sm" variant="ghost" icon={FolderPlus} disabled={scan !== null} title={t("best.addHint")} onClick={() => void addFolders()}>
              {t("best.add")}
            </Button>
          </aside>

          <section className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex items-center gap-2">
              {shownSpecies && (
                <div className="flex min-w-0 flex-1 items-baseline gap-3">
                  <h1 className="truncate text-2xl font-semibold text-text-primary">{nameOf(shownSpecies)}</h1>
                  <span className="truncate text-sm tabular text-text-secondary">
                    {t("best.count", { count: shownSpecies.photos, folders: shownSpecies.folders })}
                    {list && active > 0 && `  ·  ${t("best.shown", { count: photos.length })}`}
                  </span>
                </div>
              )}
              <Slider
                label={t("best.size")}
                value={tile}
                min={TILE.min}
                max={TILE.max}
                step={TILE.step}
                onChange={resize}
                iconMin={Grid3x3}
                iconMax={Square}
                className="mr-1 w-36 shrink-0"
              />
              <select
                aria-label={t("best.sortBy")}
                value={sort}
                onChange={(e) => {
                  const next = e.target.value as BestSort;
                  setSort(next);
                  saveSort(next);
                }}
                className={SELECT}
              >
                {BEST_SORTS.map((s) => <option key={s} value={s}>{t(`best.sort.${s}`)}</option>)}
              </select>
              <Popover
                trigger={(_open, toggle) => (
                  <Button size="sm" variant={active ? "primary" : "secondary"} icon={ListFilter} onClick={toggle} className="h-8">
                    {active ? `${t("best.filter")} ${active}` : t("best.filter")}
                  </Button>
                )}
              >
                <div className="flex w-60 flex-col gap-3 text-sm text-text-primary">
                  {(year !== null || (list?.years.length ?? 0) > 1) && (
                    <select aria-label={t("best.allYears")} value={year ?? ""} onChange={(e) => setYear(e.target.value || null)} className={SELECT}>
                      <option value="">{t("best.allYears")}</option>
                      {list?.years.map((y) => <option key={y}>{y}</option>)}
                    </select>
                  )}
                  {(place !== null || (list?.places.length ?? 0) > 1) && (
                    <select aria-label={t("best.allPlaces")} value={place ?? ""} onChange={(e) => setPlace(e.target.value || null)} className={SELECT}>
                      <option value="">{t("best.allPlaces")}</option>
                      {list?.places.map((p) => <option key={p} value={p}>{regionDisplayName(p, regions, lang)}</option>)}
                    </select>
                  )}
                  {(flying || (list?.flying ?? 0) > 0) && <Switch label={t("best.flying")} checked={flying} onChange={setFlying} />}
                  <Switch label={t("best.collapse")} checked={collapse} onChange={setCollapse} />
                </div>
              </Popover>
              <IconButton icon={X} label={t("common.close")} onClick={onClose} />
            </div>

            <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
              {list && photos.length === 0 && <p className="py-10 text-center text-sm text-text-secondary">{t("best.noMatch")}</p>}
              <ol className="relative" style={{ height: layout.height }}>
                {photos.map((p, i) =>
                  onScreen(i) ? (
                    <Tile
                      key={p.path}
                      photo={p}
                      box={layout.boxes[i]}
                      sort={sort}
                      day={(sort === "newest" || sort === "oldest") && formatShortDate(p.taken) !== formatShortDate(photos[i - 1]?.taken)}
                      place={regionDisplayName(p.place, regions, lang)}
                      onRatio={p.bbox ? undefined : learnRatio}
                      onOpen={() => setViewing(p.path)}
                      onChoose={() => void choose(p)}
                    />
                  ) : null,
                )}
              </ol>
            </div>
          </section>
        </div>
      )}

      {/* 挂到最外层，不然会被应用的工具栏和底栏盖住 / At the root, or the app's own bars would cover it. */}
      {createPortal(
        <>
          {viewing && (
            <Viewer
              photos={photos}
              path={viewing}
              onPath={setViewing}
              onClose={closeViewer}
              onRecord={onRecord}
              keysOff={renaming !== null}
              onChoose={choose}
              onOpenFolder={openFolder}
              onChangeSpecies={setRenaming}
              placeOf={(p) => regionDisplayName(p.place, regions, lang)}
            />
          )}
          <SpeciesPicker
            open={renaming !== null}
            onPick={(s) => renaming && void changeSpecies(renaming, { cn: s.zh ?? "", en: s.en, latin: s.sci ?? "" })}
            onClose={() => setRenaming(null)}
          />
        </>,
        document.body,
      )}
    </div>
  );
}

function Tile({ photo: p, box, sort, day, place, onRatio, onOpen, onChoose }: {
  photo: BestPhoto;
  box: Box;
  sort: BestSort;
  /** 这一天的第一张，标上日期 / The first photo of its day shows the date. */
  day: boolean;
  place: string;
  onRatio?: (path: string, ratio: number) => void;
  onOpen: () => void;
  onChoose: () => void;
}) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  const date = formatShortDate(p.taken);
  const value = figure(p, sort);
  const tag = "rounded bg-black/65 px-1.5 py-0.5 text-white";
  return (
    <li
      className={clsx("group absolute overflow-hidden rounded-md bg-bg-secondary", p.chosen && "ring-2 ring-accent ring-inset")}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
    >
      <button type="button" onClick={onOpen} aria-label={[t("best.openPhoto"), date].filter(Boolean).join(" ")} className="block h-full w-full">
        {broken ? (
          <span className="flex h-full w-full flex-col items-center justify-center gap-2 text-sm text-text-tertiary">
            <Bird size={ICON.lg} />
            {t(p.online ? "best.noPicture" : "best.offline")}
          </span>
        ) : (
          <img
            src={bestThumbUrl(p)}
            alt=""
            onLoad={(e) => onRatio?.(p.path, e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight))}
            onError={() => setBroken(true)}
            className={clsx("h-full w-full object-cover", p.chosen && "rounded-md border-2 border-accent")}
          />
        )}
        <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-2 bg-gradient-to-t from-black/75 to-transparent px-2.5 pt-8 pb-2 text-left text-xs tabular text-white opacity-0 transition-opacity group-hover:opacity-100">
          <span className="min-w-0 flex-1 truncate">{[date, place].filter(Boolean).join("  ·  ")}</span>
        </span>
      </button>
      <div className="pointer-events-none absolute top-2 left-2 flex flex-wrap gap-1 text-xs tabular">
        {day && date && <span className="rounded bg-black/75 px-2 py-0.5 font-medium text-white">{date}</span>}
        {p.chosen && <span className="rounded bg-accent px-1.5 py-0.5 font-medium text-button-text">{t("best.chosen")}</span>}
        {isUnsure(p) && (
          <span title={t("best.unsureHint")} className="rounded bg-warning/90 px-1.5 py-0.5 font-medium text-white">
            {t("best.unsure", { percent: Math.round(p.speciesConf ?? 0) })}
          </span>
        )}
        {!p.online && <span className={tag}>{t("best.offline")}</span>}
      </div>
      <div className="pointer-events-none absolute right-2 bottom-2 flex gap-1 text-xs tabular">
        {p.scenePhotos > 1 && (
          <span title={t("best.moment", { count: p.scenePhotos })} className={clsx(tag, "flex items-center gap-1")}>
            <Layers size={ICON.xs} />
            {p.scenePhotos}
          </span>
        )}
        {(p.rating >= 4 || sort === "rating") && <span className={tag}><Stars rating={p.rating} /></span>}
        {value && <span className={tag}>{value}</span>}
      </div>
      <button
        type="button"
        aria-pressed={p.chosen}
        aria-label={t(p.chosen ? "best.unchoose" : "best.choose")}
        title={t(p.chosen ? "best.unchoose" : "best.choose")}
        onClick={onChoose}
        className="absolute top-2 right-2 rounded-md bg-black/60 p-1.5 text-white opacity-0 transition-opacity group-hover:opacity-100 hover:bg-accent focus-visible:opacity-100"
      >
        <Crown size={ICON.sm} />
      </button>
    </li>
  );
}

function Stars({ rating }: { rating: number }) {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-0.5" aria-label={t("best.stars", { count: Math.max(0, rating) })}>
      {Math.max(0, rating)}
      <Star size={ICON.xs} className="fill-current" />
    </span>
  );
}

function WholePhoto({ photo }: { photo: BestPhoto }) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  return (
    <div className="flex h-full min-w-0 flex-1 items-center justify-center text-sm text-white/70">
      {broken ? (
        t(photo.online ? "best.noPicture" : "best.offlineHint")
      ) : (
        <img src={wholePhotoUrl(photo.path)} alt="" onError={() => setBroken(true)} className="h-full w-full object-contain" />
      )}
    </div>
  );
}

/** 整张看，左右键换上一张、下一张 / One photo whole; the arrow keys move through the ranking. */
function Viewer({ photos, path, onPath, onClose, onRecord, keysOff, onChoose, onOpenFolder, onChangeSpecies, placeOf }: {
  photos: readonly BestPhoto[];
  path: string;
  onPath: (path: string) => void;
  onClose: () => void;
  onRecord?: (path: string) => void;
  keysOff: boolean;
  onChoose: (p: BestPhoto) => Promise<void>;
  onOpenFolder: (p: BestPhoto) => void;
  onChangeSpecies: (p: BestPhoto) => void;
  placeOf: (p: BestPhoto) => string;
}) {
  const { t } = useTranslation();
  /** 并排比较时固定在左边的那张 / The photo held on the left while comparing. */
  const [held, setHeld] = useState<BestPhoto | null>(null);
  const at = photos.findIndex((p) => p.path === path);
  const photo = photos[at];
  useEscape(true, onClose);

  const compare = () => {
    setHeld(held ? null : (photo ?? null));
    // 右边先放下一张，不然两边是同一张 / Start with the next photo, or both sides would be the same.
    if (!held && photos.length > 1) onPath((photos[at + 1] ?? photos[at - 1]).path);
  };

  const go = useRef<(step: number) => void>(() => {});
  go.current = (step) => {
    const next = photos[at + step];
    if (next) onPath(next.path);
  };
  useEffect(() => {
    if (keysOff) return;
    const onKey = (e: KeyboardEvent) => {
      const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      go.current(step);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keysOff]);

  // 照片被移走或筛掉了 / The photo is no longer in the list.
  useEffect(() => {
    if (!photo) onClose();
  }, [photo, onClose]);
  if (!photo) return null;

  const facts = [
    formatShortDate(photo.taken),
    placeOf(photo),
    photo.sharpness !== null && `${t("best.sort.sharpness")} ${figure(photo, "sharpness")}`,
    photo.aesthetics !== null && `${t("best.sort.aesthetics")} ${figure(photo, "aesthetics")}`,
  ].filter(Boolean);
  const turn = "absolute top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/80 disabled:invisible";
  return (
    <div role="dialog" aria-modal="true" aria-label={t("best.title")} className="fixed inset-0 z-40 flex flex-col bg-black">
      {/* 左上角只有系统的关闭按钮时，用户会以为点它是关大图，结果退出了软件。
          With only the system's close button up here, closing the photo looked like its job, and it quit the app. */}
      <div data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-3 bg-bg-secondary px-3" style={IS_MAC ? { paddingLeft: 86 } : undefined}>
        <Button size="sm" variant="secondary" icon={ArrowLeft} onClick={onClose}>
          {t("best.back")}
        </Button>
        <span data-tauri-drag-region className="text-sm tabular text-text-secondary">{`${at + 1} / ${photos.length}`}</span>
      </div>
      <div className="relative min-h-0 flex-1">
        <div className="flex h-full gap-1">
          {held && <WholePhoto key={`held-${held.path}`} photo={held} />}
          <WholePhoto key={photo.path} photo={photo} />
        </div>
        <button type="button" aria-label={t("best.previous")} disabled={at === 0} onClick={() => go.current(-1)} className={clsx(turn, "left-4")}>
          <ChevronLeft size={ICON.lg} />
        </button>
        <button type="button" aria-label={t("best.next")} disabled={at === photos.length - 1} onClick={() => go.current(1)} className={clsx(turn, "right-4")}>
          <ChevronRight size={ICON.lg} />
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-bg-secondary px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm tabular text-text-primary">{facts.join("  ·  ")}</p>
          <p className="truncate text-xs text-text-tertiary" title={photo.path}>{photo.path}</p>
        </div>
        {(held || photos.length > 1) && (
          <Button size="sm" variant={held ? "primary" : "secondary"} icon={Columns2} aria-pressed={held !== null} title={t("best.compareHint")} onClick={compare}>
            {t("best.compare")}
          </Button>
        )}
        <Button size="sm" variant={photo.chosen ? "primary" : "secondary"} icon={Crown} onClick={() => void onChoose(photo)}>
          {t(photo.chosen ? "best.unchoose" : "best.choose")}
        </Button>
        <Button size="sm" variant="secondary" icon={Images} disabled={!photo.online} onClick={() => onOpenFolder(photo)}>
          {t("best.openFolder")}
        </Button>
        <Popover
          compact
          className="!top-auto bottom-full mb-1.5 w-52"
          trigger={(open, toggle) => <IconButton icon={MoreHorizontal} label={t("best.more")} active={open} onClick={toggle} />}
        >
          {(close) => {
            const act = (run: () => void) => () => {
              close();
              run();
            };
            return (
              <>
                <MenuButton icon={Bird} label={t("spSpecies.edit")} disabled={!photo.online} onClick={act(() => onChangeSpecies(photo))} />
                {onRecord && <MenuButton icon={TreePine} label={t("best.recordToAtlas")} disabled={!photo.online} onClick={act(() => onRecord(photo.path))} />}
                <MenuButton icon={FolderOpen} label={t("atlas.portfolio.reveal")} disabled={!photo.online} onClick={act(() => void reveal(photo.path))} />
              </>
            );
          }}
        </Popover>
      </div>
    </div>
  );
}
