import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { aestheticsOn, visibleAesthetics } from "../advancedFeatures";
import { loadAesthetics, loadSuperPicky, type AestheticsFolder, type Opened, type SuperPickyFolder } from "../api";
import { superpickyBurstStacks } from "../burstStack";
import { collectionIdOfRoot } from "../collections";
import { errorText } from "../errorText";
import { getMark, setSuperPickyRatings } from "../marks";
import { getSettings, useSettings } from "../settings";
import { ErrorBanner } from "../ui";
import {
  compareCulling,
  cullingActive,
  cullingReady,
  defaultSpViewState,
  hasBirdCrops,
  matchesCulling,
  NO_AE_FILTER,
  NO_SP_FILTER,
  speciesLabel,
  type AestheticsFilter,
  type CullingView,
  type SpFilter,
} from "./filter";
import type { Culling, CullingHostRef, CullingState, FolderOpenedOptions } from "./types";

/**
 * 选鸟部分的全部状态和界面，由主界面调用一次。
 * All state and UI of the culling part; the app calls it once.
 */
export function useCulling({ folder }: CullingState, host: CullingHostRef) {
  const { t, i18n } = useTranslation();
  const settings = useSettings();

  // ---- 读取结果、筛选和排序 / Results, filters and sort order ----
  const [sp, setSp] = useState<SuperPickyFolder | null>(null);
  const [spFilter, setSpFilter] = useState<SpFilter>(NO_SP_FILTER);
  const [aeData, setAesthetics] = useState<AestheticsFolder | null>(null);
  const [aeWanted, setAeFilter] = useState<AestheticsFilter>(NO_AE_FILTER);
  const aeOn = aestheticsOn(settings);
  // What the rest of the app sees: nothing while the feature is hidden.
  const { data: aesthetics, filter: aeFilter } = visibleAesthetics(aeOn, aeData, aeWanted);
  /** Generation whose SuperPicky lookup finished (found, absent or failed). */
  const [spReadyGen, setSpReadyGen] = useState(0);
  /** Generation whose Q-ReAlign aesthetics lookup finished. */
  const [aeReadyGen, setAeReadyGen] = useState(0);
  /** A SuperPicky / aesthetics database of the open folder exists but could not be read. */
  const [dbNotice, setDbNotice] = useState<string | null>(null);

  const english = i18n.language === "en";
  const cullView = useMemo<CullingView>(
    () => ({ sp, aesthetics, spFilter, aeFilter, english }),
    [sp, aesthetics, spFilter, aeFilter, english],
  );
  const matches = useCallback(
    (idx: number) => matchesCulling(cullView, idx, !!folder?.entries[idx]?.isVideo),
    [cullView, folder],
  );
  const compare = useMemo(
    () => compareCulling(cullView, (i) => !!folder?.entries[i]?.isVideo, (i) => getMark(i).rating),
    [cullView, folder],
  );
  // Changes identity when readiness may have changed: the position restore re-runs on it.
  const filterReady = useCallback(
    (generation: number) => cullingReady(cullView, generation, spReadyGen, aeReadyGen),
    [cullView, spReadyGen, aeReadyGen],
  );

  const spSpecies = useMemo<[string, number][]>(() => {
    if (!sp) return [];
    const map = new Map<string, number>();
    for (const r of sp.records) {
      const name = r && speciesLabel(r, english);
      if (name) map.set(name, (map.get(name) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [sp, english]);

  const groupBursts = useCallback<Culling["groupBursts"]>(
    (items, entries, mark, taken, fps) =>
      superpickyBurstStacks(sp ? items.filter((i) => sp.records[i]) : [], entries, (i) => sp?.records[i], mark, taken, fps),
    [sp],
  );

  const onFolderOpened = (opened: Opened, { refresh, applyDefaults }: FolderOpenedOptions) => {
    setSp(null);
    setAesthetics(null);
    setDbNotice(null);
    if (!refresh) setAeFilter(NO_AE_FILTER);
    if (!refresh || applyDefaults) setSpFilter(NO_SP_FILTER);
    const gen = opened.generation;
    const rels = opened.entries.map((e) => e.rel);
    const current = () => host.current.folder()?.generation === gen;
    // A database that exists but cannot be read is shown, not mistaken for "no results".
    const dbProblem = (key: string, detail: string) => {
      if (current()) setDbNotice(t(key, { detail }));
    };
    void loadSuperPicky(gen, opened.root, rels)
      .then((res) => {
        if (!current()) return;
        setSp(res);
        // Unrated files (no xmp:Rating) show SuperPicky's star from report.db.
        setSuperPickyRatings(gen, res ? res.records.map((r) => r?.rating ?? 0) : null);
        if ((!refresh || applyDefaults) && res) {
          const defaults = defaultSpViewState(res);
          setSpFilter(defaults.spFilter);
          if (defaults.minRating > 0) host.current.setMinRating(defaults.minRating);
        }
        if (res?.unreadable.length) dbProblem("error.superpickyDbUnreadable", res.unreadable.join(", "));
      })
      .catch((e) => dbProblem("error.superpickyDbUnreadable", errorText(e)))
      .finally(() => setSpReadyGen(gen));
    if (aestheticsOn(getSettings())) {
      void loadAesthetics(opened.root, rels)
        .then((res) => {
          if (!current()) return;
          setAesthetics(res);
          if (res?.unreadable.length) dbProblem("error.aestheticsDbUnreadable", res.unreadable.join(", "));
        })
        .catch((e) => dbProblem("error.aestheticsDbUnreadable", errorText(e)))
        .finally(() => setAeReadyGen(gen));
    } else {
      setAeReadyGen(gen); // Nothing to load, but the position restore waits for this.
    }
  };

  const onCollectionOpened = (generation: number, refresh: boolean) => {
    setSp(null);
    setAesthetics(null);
    setSpReadyGen(generation);
    setAeReadyGen(generation);
    if (!refresh) {
      setSpFilter(NO_SP_FILTER);
      setAeFilter(NO_AE_FILTER);
    }
  };

  // Aesthetics turned on or off in Labs while a folder is open.
  const aeWasOn = useRef(aeOn);
  useEffect(() => {
    if (aeWasOn.current === aeOn) return;
    aeWasOn.current = aeOn;
    setAesthetics(null);
    setAeFilter(NO_AE_FILTER);
    const cur = host.current.folder();
    // Collections never carry scores, see `onCollectionOpened`.
    if (!aeOn || !cur || collectionIdOfRoot(cur.root)) return;
    void loadAesthetics(cur.root, cur.entries.map((e) => e.rel))
      .then((res) => {
        if (host.current.folder()?.generation === cur.generation) setAesthetics(res);
      })
      .catch((e) => setDbNotice(t("error.aestheticsDbUnreadable", { detail: errorText(e) })));
  }, [aeOn, t]);

  const culling: Culling = {
    records: sp,
    filterActive: cullingActive(cullView),
    matches,
    compare,
    filterReady,
    groupBursts,
    hasBirdCrops: hasBirdCrops(sp),
    onFolderOpened,
    onCollectionOpened,
    banner: dbNotice && (
      <ErrorBanner className="shrink-0" message={dbNotice} onDismiss={() => setDbNotice(null)} />
    ),
  };
  // 搬完之前主界面还要直接用到的部分 / Still used directly by the app until the move is complete.
  return { ...culling, aeOn, aesthetics, setAesthetics, setSp, spFilter, setSpFilter, spSpecies, aeFilter, setAeFilter };
}
