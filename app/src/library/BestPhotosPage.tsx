import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { open as pickDialog } from "@tauri-apps/plugin-dialog";
import { Bird, ChevronLeft, ChevronRight, Crown, Feather, FolderOpen, FolderPlus, Columns2, Images, Layers, Search, Star, X } from "lucide-react";
import { reveal } from "../api";
import { atlasRegionList, formatShortDate, regionDisplayName, type RegionInfo } from "../atlas/atlasApi";
import { SpeciesPicker } from "../atlas/SpeciesPicker";
import { useEscape } from "../atlas/escLayers";
import { errorText } from "../errorText";
import type { Language } from "../i18n";
import { latestGate } from "../latest";
import type { SpeciesName } from "../spWriteback";
import { Button, ErrorBanner, IconButton, ICON } from "../ui";
import { BEST_SORTS, figure, findSpecies, FIRST, isUnsure, librarySpeciesName, MORE, ownStars, savedSort, saveSort, splitPath, type BestSort } from "./best";
import {
  bestThumbUrl,
  birdLibraryBest,
  birdLibraryChoose,
  birdLibraryFolders,
  birdLibraryScan,
  birdLibraryScanCancel,
  birdLibrarySpecies,
  wholePhotoUrl,
  type BestPhoto,
  type BestPhotos,
  type LibraryFolder,
  type LibrarySpecies,
} from "./libraryApi";

interface Props {
  /** 打开时先看哪种鸟 / The species to start with. */
  initialKey: string | null;
  /** 盖在生命树上面：Esc 只关这一页 / Shown over the atlas: Esc closes only this page. */
  overAtlas: boolean;
  onOpenPhoto: (folder: string, fileName: string) => void;
  onChangeSpecies: (path: string, species: SpeciesName) => Promise<void>;
  onClose: () => void;
}

const SELECT = "h-8 max-w-[12rem] rounded-md border border-border-color bg-bg-secondary px-2 text-sm text-text-primary";

/** 跨文件夹看一种鸟拍得最好的照片 / The best photos of a species across all culled folders. */
export function BestPhotosPage({ initialKey, overAtlas, onOpenPhoto, onChangeSpecies, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [species, setSpecies] = useState<LibrarySpecies[] | null>(null);
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string | null>(initialKey);
  const [sort, setSort] = useState<BestSort>(savedSort);
  const [year, setYear] = useState<string | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const [flying, setFlying] = useState(false);
  const [limit, setLimit] = useState(FIRST);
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
    Promise.all([birdLibrarySpecies(), birdLibraryFolders()])
      .then(([s, f]) => {
        if (!alive) return;
        setSpecies(s);
        setFolders(f);
      })
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [version]);

  const named = species?.filter((s) => s.key) ?? [];
  // 选中的鸟种可能刚被改没了 / The chosen species may have just been renamed away.
  const shownSpecies = species?.find((s) => s.key === picked) ?? named[0] ?? species?.[0] ?? null;
  const current = shownSpecies?.key ?? null;
  const nameOf = useCallback(
    (s: Pick<LibrarySpecies, "cn" | "zhTw" | "en">) => librarySpeciesName(s, lang) || t("best.unnamed"),
    [lang, t],
  );

  useEffect(() => {
    if (current === null) return;
    const isLatest = begin();
    birdLibraryBest(current, { sort, year, place, flying, limit })
      .then((list) => isLatest() && setBest({ key: current, list }))
      .catch((e) => isLatest() && setError(errorText(e)));
  }, [begin, current, sort, year, place, flying, limit, version]);

  // 换了鸟种，上一种的照片先撤下，免得张冠李戴 / Never show one species' photos under another's name.
  const list = best && best.key === current ? best.list : null;
  const photos = list?.photos ?? [];

  const pick = (key: string) => {
    setPicked(key);
    setYear(null);
    setPlace(null);
    setFlying(false);
    setLimit(FIRST);
  };
  const filter = (change: () => void) => {
    change();
    setLimit(FIRST);
  };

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
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-lg font-semibold text-text-primary">{t("best.title")}</h1>
        {folders.length > 0 && (
          <span className="text-sm tabular text-text-secondary">
            {t("best.summary", {
              folders: folders.length.toLocaleString(),
              species: named.length.toLocaleString(),
              photos: folders.reduce((n, f) => n + f.birds, 0).toLocaleString(),
            })}
          </span>
        )}
        <div className="flex-1" />
        <Button size="sm" variant="secondary" icon={FolderPlus} disabled={scan !== null} title={t("best.addHint")} onClick={() => void addFolders()}>
          {t("best.add")}
        </Button>
        <IconButton icon={X} label={t("common.close")} onClick={onClose} />
      </header>
      {scanning}
      {notice && (
        <div className="flex items-center gap-2 rounded-md bg-pick/15 px-3 py-2 text-sm text-text-primary">
          <span className="flex-1">{notice}</span>
          <IconButton icon={X} size="sm" label={t("common.close")} onClick={() => setNotice(null)} />
        </div>
      )}
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {species && species.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
          <Images size={ICON.hero} className="text-text-tertiary" />
          <p className="text-base text-text-primary">{t("best.empty")}</p>
          <p className="max-w-[32rem] text-sm text-text-secondary">{t("best.emptyHint")}</p>
          <Button variant="primary" icon={FolderPlus} disabled={scan !== null} onClick={() => void addFolders()}>
            {t("best.add")}
          </Button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-4">
          <aside className="flex w-60 shrink-0 flex-col gap-2">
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
          </aside>

          <section className="flex min-w-0 flex-1 flex-col gap-3">
            {shownSpecies && (
              <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <h2 className="truncate text-2xl font-semibold text-text-primary">{nameOf(shownSpecies)}</h2>
                  <p className="text-sm tabular text-text-secondary">
                    {[
                      lang !== "en" && nameOf(shownSpecies) !== shownSpecies.en ? shownSpecies.en : null,
                      t("best.count", { count: shownSpecies.photos, folders: shownSpecies.folders }),
                    ]
                      .filter(Boolean)
                      .join("  ·  ")}
                  </p>
                </div>
                <div className="flex-1" />
                {list && list.years.length > 1 && (
                  <select aria-label={t("best.allYears")} value={year ?? ""} onChange={(e) => filter(() => setYear(e.target.value || null))} className={SELECT}>
                    <option value="">{t("best.allYears")}</option>
                    {list.years.map((y) => <option key={y}>{y}</option>)}
                  </select>
                )}
                {list && list.places.length > 1 && (
                  <select aria-label={t("best.allPlaces")} value={place ?? ""} onChange={(e) => filter(() => setPlace(e.target.value || null))} className={SELECT}>
                    <option value="">{t("best.allPlaces")}</option>
                    {list.places.map((p) => <option key={p} value={p}>{regionDisplayName(p, regions, lang)}</option>)}
                  </select>
                )}
                {(flying || (list?.flying ?? 0) > 0) && (
                  <Button size="sm" variant={flying ? "primary" : "secondary"} icon={Feather} aria-pressed={flying} onClick={() => filter(() => setFlying(!flying))}>
                    {t("best.flying")}
                  </Button>
                )}
                <label className="flex items-center gap-2 text-sm text-text-secondary">
                  {t("best.sortBy")}
                  <select
                    value={sort}
                    onChange={(e) => {
                      const next = e.target.value as BestSort;
                      filter(() => setSort(next));
                      saveSort(next);
                    }}
                    className={SELECT}
                  >
                    {BEST_SORTS.map((s) => <option key={s} value={s}>{t(`best.sort.${s}`)}</option>)}
                  </select>
                </label>
              </div>
            )}

            <div className="@container min-h-0 flex-1 overflow-y-auto">
              {list && photos.length === 0 && <p className="py-10 text-center text-sm text-text-secondary">{t("best.noMatch")}</p>}
              {/* 第一名占 3×3，前十正好铺满 / First place takes 3×3, so the top ten fill the grid exactly. */}
              <ol className="grid grid-cols-3 gap-2 @3xl:grid-cols-6">
                {photos.map((p, i) => (
                  <Tile
                    key={p.path}
                    photo={p}
                    rank={i + 1}
                    sort={sort}
                    place={regionDisplayName(p.place, regions, lang)}
                    onOpen={() => setViewing(p.path)}
                    onChoose={() => void choose(p)}
                  />
                ))}
              </ol>
              {list && photos.length > 0 && (
                <div className="flex items-center justify-center gap-3 py-5 text-sm tabular text-text-secondary">
                  <span>{t("best.showing", { shown: photos.length, total: list.total })}</span>
                  {photos.length < list.total && (
                    <>
                      <Button size="sm" variant="secondary" onClick={() => setLimit(limit + MORE)}>
                        {t("best.more", { count: Math.min(MORE, list.total - photos.length) })}
                      </Button>
                      {list.total - photos.length > MORE && (
                        <Button size="sm" variant="ghost" onClick={() => setLimit(list.total)}>
                          {t("best.all")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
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
              speciesKey={current ?? ""}
              sort={sort}
              path={viewing}
              onPath={setViewing}
              onClose={() => setViewing(null)}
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

function Tile({ photo: p, rank, sort, place, onOpen, onChoose }: {
  photo: BestPhoto;
  rank: number;
  sort: BestSort;
  place: string;
  onOpen: () => void;
  onChoose: () => void;
}) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState(false);
  const first = rank === 1;
  return (
    <li
      className={clsx(
        "group relative overflow-hidden rounded-lg bg-bg-secondary",
        first && "col-span-3 row-span-3",
        p.chosen && "ring-2 ring-accent",
      )}
    >
      <button type="button" onClick={onOpen} aria-label={t("best.openPhoto", { rank })} className="block h-full w-full text-left">
        <div className={clsx("w-full overflow-hidden bg-black", first ? "h-full min-h-full" : "aspect-[3/2]")}>
          {broken ? (
            <div className="flex aspect-[3/2] h-full w-full flex-col items-center justify-center gap-2 text-sm text-text-tertiary">
              <Bird size={ICON.lg} />
              {t(p.online ? "best.noPicture" : "best.offline")}
            </div>
          ) : (
            <img
              src={bestThumbUrl(p)}
              alt=""
              loading="lazy"
              onError={() => setBroken(true)}
              className="aspect-[3/2] h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
            />
          )}
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end gap-2 bg-gradient-to-t from-black/80 to-transparent px-3 pt-10 pb-2.5 text-white">
          <span className={clsx("leading-none font-semibold tabular", first ? "text-3xl" : "text-xl")}>{rank}</span>
          <span className="min-w-0 flex-1 truncate text-xs tabular text-white/80">
            {[formatShortDate(p.taken), first && place].filter(Boolean).join("  ·  ")}
          </span>
          {p.scenePhotos > 1 && (
            <span title={t("best.moment", { count: p.scenePhotos })} className="flex items-center gap-1 text-xs tabular text-white/80">
              <Layers size={ICON.xs} />
              {p.scenePhotos}
            </span>
          )}
          {ownStars(p, sort) ? <Stars rating={p.rating} /> : <span className="text-sm font-medium tabular">{figure(p, sort)}</span>}
        </div>
      </button>
      <div className="pointer-events-none absolute top-2 left-2 flex flex-wrap gap-1.5 text-xs">
        {p.chosen && <span className="rounded bg-accent px-1.5 py-0.5 font-medium text-white">{t("best.chosen")}</span>}
        {isUnsure(p) && (
          <span title={t("best.unsureHint")} className="rounded bg-warning/90 px-1.5 py-0.5 font-medium text-white">
            {t("best.unsure", { percent: Math.round(p.speciesConf ?? 0) })}
          </span>
        )}
        {!p.online && <span className="rounded bg-black/70 px-1.5 py-0.5 text-white">{t("best.offline")}</span>}
      </div>
      <button
        type="button"
        aria-pressed={p.chosen}
        aria-label={t(p.chosen ? "best.unchoose" : "best.choose")}
        title={t(p.chosen ? "best.unchoose" : "best.choose")}
        onClick={onChoose}
        className={clsx(
          "absolute top-2 right-2 rounded-md bg-black/60 p-1.5 text-white transition-opacity hover:bg-accent focus-visible:opacity-100",
          p.chosen ? "opacity-100" : "opacity-0 group-hover:opacity-100",
        )}
      >
        <Crown size={ICON.sm} />
      </button>
    </li>
  );
}

function Stars({ rating }: { rating: number }) {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-0.5 text-sm tabular" aria-label={t("best.stars", { count: Math.max(0, rating) })}>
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
function Viewer({ photos: ranking, speciesKey, sort, path, onPath, onClose, keysOff, onChoose, onOpenFolder, onChangeSpecies, placeOf }: {
  photos: readonly BestPhoto[];
  speciesKey: string;
  sort: BestSort;
  path: string;
  onPath: (path: string) => void;
  onClose: () => void;
  keysOff: boolean;
  onChoose: (p: BestPhoto) => Promise<void>;
  onOpenFolder: (p: BestPhoto) => void;
  onChangeSpecies: (p: BestPhoto) => void;
  placeOf: (p: BestPhoto) => string;
}) {
  const { t } = useTranslation();
  /** 展开的一幕；关上后回到展开前的那张 / An opened moment, and the photo to return to. */
  const [moment, setMoment] = useState<{ from: string; photos: BestPhoto[] } | null>(null);
  /** 并排比较时固定在左边的那张 / The photo held on the left while comparing. */
  const [held, setHeld] = useState<BestPhoto | null>(null);
  const photos = moment?.photos ?? ranking;
  const at = photos.findIndex((p) => p.path === path);
  const photo = photos[at];
  useEscape(true, onClose);

  const toggleMoment = async () => {
    if (!photo) return;
    if (moment) {
      setMoment(null);
      onPath(moment.from);
      return;
    }
    const all = await birdLibraryBest(speciesKey, { sort, year: null, place: null, flying: false, moment: photo.path, limit: photo.scenePhotos });
    if (all.photos.some((p) => p.path === photo.path)) setMoment({ from: photo.path, photos: all.photos });
  };
  const choose = async (p: BestPhoto) => {
    await onChoose(p);
    setMoment((m) => m && { ...m, photos: m.photos.map((q) => ({ ...q, chosen: q.path === p.path && !p.chosen })) });
  };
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
        <span className="text-xl font-semibold tabular text-text-primary">{moment ? `${at + 1} / ${photos.length}` : at + 1}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm tabular text-text-primary">{facts.join("  ·  ")}</p>
          <p className="truncate text-xs text-text-tertiary" title={photo.path}>{photo.path}</p>
        </div>
        {(moment || photo.scenePhotos > 1) && (
          <Button size="sm" variant={moment ? "primary" : "secondary"} icon={Layers} aria-pressed={moment !== null} onClick={() => void toggleMoment().catch((e) => console.error("best photos: moment", e))}>
            {t("best.moment", { count: moment?.photos.length ?? photo.scenePhotos })}
          </Button>
        )}
        {(held || photos.length > 1) && (
          <Button size="sm" variant={held ? "primary" : "secondary"} icon={Columns2} aria-pressed={held !== null} title={t("best.compareHint")} onClick={compare}>
            {t("best.compare")}
          </Button>
        )}
        <Button size="sm" variant={photo.chosen ? "primary" : "secondary"} icon={Crown} onClick={() => void choose(photo)}>
          {t(photo.chosen ? "best.unchoose" : "best.choose")}
        </Button>
        <Button size="sm" variant="secondary" icon={Bird} disabled={!photo.online} onClick={() => onChangeSpecies(photo)}>
          {t("spSpecies.edit")}
        </Button>
        <Button size="sm" variant="secondary" icon={Images} disabled={!photo.online} onClick={() => onOpenFolder(photo)}>
          {t("best.openFolder")}
        </Button>
        <IconButton icon={FolderOpen} label={t("atlas.portfolio.reveal")} disabled={!photo.online} onClick={() => void reveal(photo.path)} />
        <IconButton icon={X} label={t("common.close")} onClick={onClose} />
      </div>
    </div>
  );
}
