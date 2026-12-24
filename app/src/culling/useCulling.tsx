import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { aestheticsOn, visibleAesthetics } from "../advancedFeatures";
import type { AestheticsRunState } from "../AestheticsDialog";
import {
  loadAesthetics,
  loadSuperPicky,
  searchSpeciesRef,
  superpickyForgetMissing,
  superpickyMarkNoBird,
  superpickyMergeSpecies,
  superpickyReidentify,
  superpickySetRating,
  superpickySetSpecies,
  type AestheticsFolder,
  type Opened,
  type SuperPickyFolder,
} from "../api";
import { superpickyBurstStacks } from "../burstStack";
import { collectionIdOfRoot } from "../collections";
import { errorText } from "../errorText";
import { entryPath } from "../entryPath";
import { flushMarks, getMark, setRatingChangeHandler, setRatingClearsFlag, setSuperPickyRatings } from "../marks";
import { assertPhotosFree, cullingDirs, photosLockedMessage, setPhotoLocks } from "../photoLocks";
import { targets } from "../selection";
import { getSettings, useSettings } from "../settings";
import { SpeciesEditDialog } from "../SpeciesEditDialog";
import { createRatingWriteback, type SpeciesName, type WritebackOutcome, type WritebackReport } from "../spWriteback";
import type { SuperPickyRunState } from "../SuperPickyDialog";
import { getSuperPickyConfig, isPathUnderRunningSuperPicky } from "../superpickyRunner";
import { ErrorBanner } from "../ui";
import { useEngineCapabilities } from "../useEngineCapabilities";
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
export function useCulling({ folder, view, selected, sel }: CullingState, host: CullingHostRef) {
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const engineCaps = useEngineCapabilities(true);

  // ---- 正在运行的任务 / Running jobs ----
  const [spRun, setSpRun] = useState<SuperPickyRunState | null>(null);
  const spRunRef = useRef<SuperPickyRunState | null>(null);
  spRunRef.current = spRun;
  const [aeRun, setAeRun] = useState<AestheticsRunState | null>(null);
  const aeRunRef = useRef<AestheticsRunState | null>(null);
  aeRunRef.current = aeRun;
  const marksLocked = isPathUnderRunningSuperPicky(folder?.root ?? null, spRun?.running ? spRun.dir : null);
  const notifyMarksLocked = useCallback(() => {
    host.current.notify(t("spRun.marksLocked"));
  }, [t]);
  // What the running jobs use right now, for every action that changes photo files.
  setPhotoLocks({ culling: cullingDirs(spRun), aesthetics: aeRun?.running ? aeRun.dir : null });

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

  // ---- 写回改星、改种 / Writing star and species changes back ----
  // Star changes in a SuperPicky folder are also written back to SuperPicky
  // (report.db, caption, rating folders; see spWriteback.ts). Only files with a
  // SuperPicky record are sent; the XMP rating is written by Birdsville as usual.
  const spRef = useRef<SuperPickyFolder | null>(null);
  spRef.current = sp;
  const spUnsupportedShown = useRef(false);
  const onWritebackReport = useRef<(r: WritebackReport) => void>(() => {});
  onWritebackReport.current = (r) => {
    if (r.unsupported) {
      if (!spUnsupportedShown.current) {
        spUnsupportedShown.current = true;
        host.current.notify(t("spWriteback.unsupported"));
      }
      return;
    }
    if (r.error) host.current.fail(t("spWriteback.error", { detail: errorText(r.error) }));
    else if (r.failed.length > 0) {
      const detail = r.failed
        .slice(0, 3)
        .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
        .join("; ");
      host.current.fail(t("spWriteback.failed", { count: r.failed.length, detail }));
    }
    if (r.sent > 0) {
      void refreshAfterWriteback.current(r.moved > 0).catch((e) => host.current.fail(errorText(e)));
    }
  };
  /**
   * After deleting photos of a SuperPicky folder: drop their report.db records, so
   * SuperPicky's reports and eBird exports stop counting them. SuperPicky only drops
   * records whose file is really gone, so every path meant to go may be passed.
   * The caller re-lists afterwards (which re-reads report.db).
   */
  const forgetDeleted = useRef<(paths: string[], movedTo?: string) => Promise<void>>(async () => {});
  forgetDeleted.current = async (paths, movedTo) => {
    if (!spRef.current || paths.length === 0) return;
    const report: WritebackReport = { sent: 0, moved: 0, failed: [], unsupported: null, error: null };
    try {
      const out = await superpickyForgetMissing(paths, getSuperPickyConfig(), movedTo);
      if (out.status === "unsupported") report.unsupported = out.detail ?? "unsupported";
      report.failed = out.items.filter((i) => !i.ok);
      if (out.status === "failed" && out.items.length === 0) report.error = out.detail ?? "failed";
    } catch (e) {
      report.error = errorText(e);
    }
    // sent stays 0: no refresh here, the caller re-lists anyway.
    if (report.unsupported || report.error || report.failed.length > 0) onWritebackReport.current(report);
  };
  /** After SuperPicky changed results: re-list if files moved, else re-read report.db only. */
  const refreshAfterWriteback = useRef<(moved: boolean) => Promise<void>>(async () => {});
  refreshAfterWriteback.current = async (moved) => {
    const cur = host.current.folder();
    if (!cur) return;
    if (moved) {
      // Files moved between rating / species folders: re-list, keeping the position (as after a move).
      await host.current.relist();
    } else {
      // Only report.db changed (rating, caption, species): re-read it for the info panel and filters.
      const gen = cur.generation;
      const res = await loadSuperPicky(gen, cur.root, cur.entries.map((e) => e.rel));
      if (host.current.folder()?.generation !== gen) return;
      setSp(res);
      setSuperPickyRatings(gen, res ? res.records.map((rec) => rec?.rating ?? 0) : null);
    }
  };
  const ratingWriteback = useMemo(
    () =>
      createRatingWriteback({
        delayMs: 700,
        beforeRun: flushMarks,
        run: (paths, rating) => superpickySetRating(paths, rating, getSuperPickyConfig()),
        onReport: (r) => onWritebackReport.current(r),
      }),
    [],
  );
  // Species editor (SuperPicky photos only): the targets are what star keys would change.
  const [speciesDialog, setSpeciesDialog] = useState<{ generation: number; indices: number[]; ref: number } | null>(null);
  const openSpeciesEditor = useCallback(() => {
    const cur = host.current.folder();
    if (!cur || selected === null) return;
    if (marksLocked) {
      notifyMarksLocked();
      return;
    }
    const raw = view === "grid" ? targets(sel) : [selected];
    const indices = raw.filter((i) => !cur.entries[i]?.isVideo && spRef.current?.records[i]);
    if (indices.length === 0) return;
    setSpeciesDialog({ generation: cur.generation, indices, ref: indices.includes(selected) ? selected : indices[0] });
  }, [selected, view, sel, marksLocked, notifyMarksLocked]);
  const applySpecies = useCallback(
    async (species: SpeciesName | "noBird", whole: boolean) => {
      const cur = host.current.folder();
      const dlg = speciesDialog;
      if (!cur || !dlg || dlg.generation !== cur.generation) throw new Error(t("spSpecies.folderChanged"));
      const paths = dlg.indices.map((i) => entryPath(cur, i)).filter((p): p is string => p !== null);
      const refPath = entryPath(cur, dlg.ref);
      const refRec = spRef.current?.records[dlg.ref];
      // "Whole species" changes the folder's other photos too, so check the folder itself.
      assertPhotosFree(whole && refPath ? [...paths, cur.root] : paths);
      // Pending star changes and XMP writes first: SuperPicky may move these files.
      await ratingWriteback.flush();
      await flushMarks();
      const cfg = getSuperPickyConfig();
      const out = await host.current.whileBusy<WritebackOutcome>(() =>
        species === "noBird"
          ? superpickyMarkNoBird(paths, cfg)
          : whole && refPath && refRec
            ? superpickyMergeSpecies(
                refPath,
                { cn: refRec.speciesCn ?? "", en: refRec.speciesEn ?? "", latin: "" },
                species,
                cfg,
              )
            : superpickySetSpecies(paths, species, cfg),
      );
      if (out.status === "unsupported") throw new Error(t("spSpecies.unsupported"));
      if (out.status === "failed" && !out.items.some((i) => i.ok)) {
        throw new Error(t("spWriteback.error", { detail: out.detail ?? "?" }));
      }
      setSpeciesDialog(null);
      const failed = out.items.filter((i) => !i.ok);
      if (failed.length > 0) {
        const detail = failed
          .slice(0, 3)
          .map((f) => `${f.file}: ${errorText(f.error ?? "?")}`)
          .join("; ");
        host.current.fail(t("spSpecies.failed", { count: failed.length, detail }));
      }
      // The dialog is closed by now: report a failed refresh in the app, not in it.
      // "Not a bird" also changes the stars in the file, so always re-list to re-read them.
      await refreshAfterWriteback.current(out.moved > 0 || species === "noBird").catch((e) => host.current.fail(errorText(e)));
    },
    // refreshAfterWriteback and host are refs.
    [speciesDialog, ratingWriteback, t],
  );
  const reidentifyRef = useCallback(() => {
    const cur = host.current.folder();
    const path = cur && speciesDialog ? entryPath(cur, speciesDialog.ref) : null;
    if (!path) return Promise.reject(new Error(t("spSpecies.folderChanged")));
    const locked = photosLockedMessage([path]);
    if (locked !== null) return Promise.reject(new Error(locked));
    return superpickyReidentify([path], 5, getSuperPickyConfig());
  }, [speciesDialog, t]);

  useEffect(() => {
    // A manual rating voids a SuperPicky photo's flag (SuperPicky clears it on write-back).
    setRatingClearsFlag((idx) => {
      const entry = host.current.folder()?.entries[idx];
      return !!entry && !entry.isVideo && !!spRef.current?.records[idx];
    });
    setRatingChangeHandler((gen, idx, rating) => {
      const cur = host.current.folder();
      const entry = cur?.generation === gen ? cur.entries[idx] : undefined;
      const path = cur && entry && !entry.isVideo && spRef.current?.records[idx] ? entryPath(cur, idx) : null;
      if (path) ratingWriteback.enqueue(path, rating);
    });
    return () => {
      setRatingClearsFlag(null);
      setRatingChangeHandler(null);
      // Send what is queued rather than lose it (e.g. on hot reload).
      void ratingWriteback.flush();
    };
  }, [ratingWriteback]);

  const culling: Culling = {
    records: sp,
    filterActive: cullingActive(cullView),
    matches,
    compare,
    filterReady,
    groupBursts,
    hasBirdCrops: hasBirdCrops(sp),
    marksLocked,
    notifyMarksLocked,
    flushWriteback: () => ratingWriteback.flush(),
    onPhotosRemoved: forgetDeleted.current,
    onFolderOpened,
    onCollectionOpened,
    banner: dbNotice && (
      <ErrorBanner className="shrink-0" message={dbNotice} onDismiss={() => setDbNotice(null)} />
    ),
    dialogs: speciesDialog && folder && speciesDialog.generation === folder.generation && (
      <SpeciesEditDialog
        count={speciesDialog.indices.length}
        current={{
          cn: sp?.records[speciesDialog.ref]?.speciesCn ?? "",
          en: sp?.records[speciesDialog.ref]?.speciesEn ?? "",
        }}
        onSearch={searchSpeciesRef}
        onReidentify={reidentifyRef}
        onApply={applySpecies}
        onMarkNoBird={engineCaps.has("mark-no-bird") ? () => applySpecies("noBird", false) : undefined}
        onClose={() => setSpeciesDialog(null)}
      />
    ),
  };
  // 搬完之前主界面还要直接用到的部分 / Still used directly by the app until the move is complete.
  return { ...culling, aeOn, aesthetics, setAesthetics, setSp, spFilter, setSpFilter, spSpecies, aeFilter, setAeFilter, spRun, setSpRun, spRunRef, aeRun, setAeRun, aeRunRef, ratingWriteback, refreshAfterWriteback, openSpeciesEditor, speciesDialog };
}
