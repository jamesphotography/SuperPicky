import clsx from "clsx";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { open as pickDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  CalendarDays,
  CheckCircle2,
  Play,
  Compass,
  Film,
  FolderOpen,
  History,
  ImagePlus,
  Images,
  RefreshCw,
  Settings2,
  TreePine,
  X,
} from "lucide-react";
import { getSuperPickyConfig } from "../superpickyRunner";
import { recentPaths } from "../recent";
import { getSettings, updateSettings, useSettings } from "../settings";
import { startPageName, startPageOptions } from "../startPages";
import { Button, ErrorBanner, IconButton, SegmentedControl, ICON } from "../ui";
import {
  atlasDemoSpecies,
  atlasErrorText,
  atlasGetConfig,
  atlasOpening,
  atlasPrepareFiles,
  atlasRecordBatches,
  atlasCancelPrepare,
  atlasRegionList,
  atlasScanInbox,
  atlasTreeFamilies,
  atlasTreeOverview,
  type AtlasConfig,
  type CommitResult,
  type InboxSummary,
  type IngestCandidate,
  type IngestProgress,
  type RecordBatch,
  type RegionInfo,
  atlasListArtworks,
  type ArtworkItem,
  type Recap,
} from "./atlasApi";
import { useFolderDrop } from "../folderDrop";
import { AtlasOpening, type OpeningData } from "./AtlasOpening";
import { AtlasSettingsModal } from "./AtlasSettingsModal";
import { IngestReviewModal } from "./IngestReviewModal";
import { RecordBatchDialog, type RecordSource } from "./RecordBatchDialog";
import { RecordHistoryDialog } from "./RecordHistoryDialog";
import { buildDemo, demoFiles } from "./openingDemo";
import { autoPlays } from "./openingPlan";
import { demoSeen, markDemoSeen, markSeen, readSeen, reducedMotion, sinceFor } from "./openingSeen";
import type { MapTarget } from "./recap";
import { PortfolioView } from "./PortfolioView";
import { BEST_OF_YEAR, byTime, REEL_MIN, type ReelDraft } from "./reel";
import { ReelDialog } from "./ReelDialog";
import { RecapView } from "./RecapView";
import { RegionNeedsView } from "./RegionNeedsView";
import { SpeciesArchiveDetail } from "./SpeciesArchiveDetail";
import { TreeOfLifeView } from "./TreeOfLifeView";
import { rankCandidates, yearTitle } from "./shareCard";
import { VideoExportDialog } from "./VideoExportDialog";

type Tab = "tree" | "portfolio" | "needs" | "recap";

interface Props {
  /** 启动画面还在：开场等它走了再播 / The splash is still up: the opening waits for it. */
  held?: boolean;
  onOpenPhoto?: (folder: string, fileName: string) => void;
  /** 看这种鸟在各文件夹里的照片 / Shows a species' photos across folders. */
  onOpenBest?: (key: string) => void;
  onClose: () => void;
}

async function readOpening(since: string | null, year: string | null = null): Promise<OpeningData> {
  const [opening, tree, families] = await Promise.all([
    atlasOpening(since, year),
    atlasTreeOverview("all", null),
    atlasTreeFamilies(null, "all", null),
  ]);
  return { opening, orders: tree.orders, families };
}

export function AtlasPage({ held, onOpenPhoto, onOpenBest, onClose }: Props) {
  const { t } = useTranslation();
  const { startupMode, startPageChosen } = useSettings();
  const [tab, setTab] = useState<Tab>("tree");
  const [config, setConfig] = useState<AtlasConfig | null>(null);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [inbox, setInbox] = useState<InboxSummary | null>(null);
  const [detailClassId, setDetailClassId] = useState<number | null>(null);
  // 看完鸟种返回时树会重新打开，地区记在这里 / The tree reopens after a species page, so its region is kept here.
  const [treeRegion, setTreeRegion] = useState("");
  // 看完鸟种返回时还停在那一年 / Coming back from a species page stays on the same year.
  const [recapYear, setRecapYear] = useState<string | null>(null);
  const [mapYear, setMapYear] = useState<string | null>(null);
  // 配置可能还没读完，不能只靠上次的地区 / The config may still be loading, so the last region is not enough.
  const [mapTarget, setMapTarget] = useState<MapTarget | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const prepareRun = useRef(0);
  const [progress, setProgress] = useState<IngestProgress | null>(null);
  const [reviewCandidates, setReviewCandidates] = useState<IngestCandidate[] | null>(null);
  const [reviewDupes, setReviewDupes] = useState(0);
  const [reviewRest, setReviewRest] = useState(0);
  const [recordSource, setRecordSource] = useState<RecordSource | null>(null);
  const [batches, setBatches] = useState<RecordBatch[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [openingData, setOpeningData] = useState<(OpeningData & { demo: boolean }) | null>(null);
  const [videoData, setVideoData] = useState<{ data: OpeningData; heading?: string } | null>(null);
  /** 从回顾页来的年度精选 / The best of a year, made from the Recap page. */
  const [yearReel, setYearReel] = useState<{ recap: Recap; works: readonly ArtworkItem[] } | null>(null);
  // 选到一半去看别的分页，回来还在 / Kept here so a half-made selection survives a look at another tab.
  const [reel, setReel] = useState<ReelDraft | null>(null);
  // 今天还没播过：数据读好前先不显示页面，免得闪一下 / Due today: the page stays hidden until it starts, so nothing flashes.
  const [openingDue, setOpeningDue] = useState(() =>
    autoPlays(getSettings().atlasOpening, reducedMotion(), readSeen(), new Date()),
  );

  const loadOpening = useCallback(async (replay: boolean) => {
    const since = sinceFor(replay);
    const { opening: own, ...trees } = await readOpening(since);
    if (own.photos.length) {
      return () => {
        markSeen(since);
        setOpeningData({ opening: own, ...trees, demo: false });
      };
    }
    // 图鉴还空着：用自带的照片演示，自动播只有一次 / Still empty: the bundled photos, by itself only once.
    if (!getSettings().atlasOpeningDemo || (!replay && demoSeen())) return null;
    const files = demoFiles();
    const demo = buildDemo(files, await atlasDemoSpecies([...new Set(files.map((f) => f.classId))]));
    return () => {
      markDemoSeen();
      setOpeningData({ opening: demo, ...trees, demo: true });
    };
  }, []);

  useEffect(() => {
    if (!openingDue || held) return;
    let alive = true;
    loadOpening(false)
      .then((play) => alive && play?.())
      // 开场放不出来不影响图鉴本身 / The atlas works without its opening.
      .catch((e) => console.error("atlas opening", e))
      .finally(() => alive && setOpeningDue(false));
    return () => {
      alive = false;
    };
  }, [openingDue, held, loadOpening]);

  // 导出的是用户自己的照片，演示不导出 / The video is made of the user's own photos, never of the demo.
  const exportVideo = () => {
    readOpening(sinceFor(true))
      .then((own) => (own.opening.photos.length ? setVideoData({ data: own }) : setNotice(t("atlas.video.empty"))))
      .catch((e) => setError(atlasErrorText(e, t)));
  };

  const exportYear = async (recap: Recap, kind: "tree" | "best") => {
    try {
      if (kind === "best") {
        // 和分享卡同一套挑法，再按时间排 / Picked as for the share card, then put in order of time.
        const works = rankCandidates(await atlasListArtworks({}), recap.year).slice(0, BEST_OF_YEAR);
        if (works.length < REEL_MIN) setNotice(t("atlas.reel.tooFew", { min: REEL_MIN }));
        else setYearReel({ recap, works: byTime(works) });
        return;
      }
      const data = await readOpening(null, recap.year ?? "all");
      if (data.opening.photos.length) setVideoData({ data, heading: yearTitle(recap, t) });
      else setNotice(t("atlas.video.empty"));
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };
  const yearWordsFor = useCallback(
    (tc: TFunction) => {
      const recap = yearReel!.recap;
      const count = `${recap.species.toLocaleString()} ${tc("atlas.recap.species", { count: recap.species })}`;
      const fresh = recap.newSpecies ? tc("atlas.recap.newSpecies", { count: recap.newSpecies }) : "";
      return { title: yearTitle(recap, tc), subtitle: [count, fresh].filter(Boolean).join("  ·  ") };
    },
    [yearReel],
  );

  const replayOpening = () => {
    loadOpening(true)
      .then((play) => (play ? play() : setNotice(t("atlas.opening.empty"))))
      .catch((e) => setError(atlasErrorText(e, t)));
  };

  const refresh = useCallback(async () => {
    try {
      // 收件箱可能很大，别让地名和设置等它 / The inbox may be large; names and settings do not wait for it.
      const [, sum] = await Promise.all([
        Promise.all([atlasGetConfig(), atlasRegionList()]).then(([cfg, reg]) => {
          setConfig(cfg);
          setRegions(reg);
        }),
        atlasScanInbox(),
      ]);
      setInbox(sum);
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  }, [t]);

  useEffect(() => {
    void refresh();
    const un = listen<IngestProgress>("atlas-ingest-progress", (e) => {
      setProgress(e.payload);
    });
    return () => {
      void un.then((f) => f());
    };
  }, [refresh]);

  useEffect(() => {
    let alive = true;
    atlasRecordBatches()
      .then((list) => alive && setBatches(list))
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [dataVersion, t]);

  // 看完鸟种返回时，地区页会重新打开：记住刚才的地区 / The region page reopens after a species page.
  const rememberRegion = useCallback((lastRegion: string) => {
    setConfig((c) => c && { ...c, lastRegion });
    // 在地图上换了地方，看完鸟种回来就不再回到跳转时的地区 / Moving on the map ends the jump, so a species page returns to the new place.
    setMapTarget((target) => (target?.region === lastRegion ? target : null));
  }, []);

  const startIngest = async (paths: string[]) => {
    if (paths.length === 0) return;
    if (!config?.archiveRoot) {
      setSettingsOpen(true);
      return;
    }
    const run = ++prepareRun.current;
    setPreparing(true);
    setProgress(null);
    setError(null);
    try {
      const res = await atlasPrepareFiles(paths, true, recentPaths(), getSuperPickyConfig());
      if (run !== prepareRun.current) return;
      if (res.candidates.length === 0) {
        setNotice(
          res.skippedDuplicates > 0
            ? t("atlas.ingest.allDuplicates", { count: res.skippedDuplicates })
            : t("atlas.ingest.nothingToImport"),
        );
        void refresh();
      } else {
        setReviewCandidates(res.candidates);
        setReviewDupes(res.skippedDuplicates);
        setReviewRest(res.notAnalyzed);
      }
    } catch (e) {
      if (run === prepareRun.current) setError(atlasErrorText(e, t));
    } finally {
      if (run === prepareRun.current) {
        setPreparing(false);
        setProgress(null);
      }
    }
  };

  // 界面立即返回；后台做完手上这一张就停。
  // The page returns at once; the shell stops after the photo it is on.
  const cancelPrepare = () => {
    prepareRun.current += 1;
    setPreparing(false);
    setProgress(null);
    void atlasCancelPrepare().catch((e) => setError(atlasErrorText(e, t)));
  };

  // 分析中离开这一页：结果没人接收了，后台也停下 / Leaving while preparing stops the shell as well.
  const preparingRef = useRef(false);
  preparingRef.current = preparing;
  useEffect(
    () => () => {
      if (!preparingRef.current) return;
      prepareRun.current += 1;
      void atlasCancelPrepare().catch(() => {});
    },
    [],
  );

  const importFiles = async () => {
    // 先设归档目录，免得挑完照片才被拦下 / The archive folder comes first, not after the photos are picked.
    if (config && !config.archiveRoot) return setSettingsOpen(true);
    const picked = await pickDialog({
      multiple: true,
      filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "tif", "tiff", "heic", "heif"] }],
    });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    await startIngest(paths);
  };

  const recordFromCull = async () => {
    const folder = await pickDialog({ directory: true, title: t("atlas.batch.pickFolder") });
    if (typeof folder === "string") setRecordSource({ folder });
  };

  const handleCommitted = (res: CommitResult) => {
    setDataVersion((v) => v + 1);
    void refresh();
    const parts: string[] = [];
    if (res.archived > 0) parts.push(t("atlas.ingest.doneArchived", { count: res.archived }));
    if (res.upgradedResolution > 0) parts.push(t("atlas.ingest.doneUpgradedRes", { count: res.upgradedResolution }));
    if (res.newSpecies > 0) parts.push(t("atlas.ingest.doneNew", { count: res.newSpecies }));
    if (res.upgradedFromRecord > 0) parts.push(t("atlas.ingest.doneUpgraded", { count: res.upgradedFromRecord }));
    if (parts.length > 0) setNotice(parts.join(" · "));
    if (res.errors.length > 0) {
      setError(res.errors.map((e) => atlasErrorText(e, t)).join("\n"));
    }
  };

  // 从访达 / 资源管理器拖成片或文件夹进来，等同「导入成片」。分析中和核对中不接收。
  // Dropping photos or folders is the same as Import; refused while preparing or reviewing.
  const drop = useFolderDrop(
    preparing || reviewCandidates !== null || recordSource !== null || historyOpen || openingData !== null || videoData !== null || !!reel?.open || yearReel !== null,
    (paths) => void startIngest(paths),
    (e) => setError(atlasErrorText(e, t)),
    true,
  );

  const needsSetup = config !== null && !config.archiveRoot;

  return (
    <div
      {...drop.handlers}
      className={clsx(
        "flex h-full flex-col gap-3 rounded-lg bg-bg-primary p-4",
        detailClassId === null && (tab === "tree" || tab === "needs") ? "overflow-hidden" : "overflow-y-auto",
        drop.over && "ring-2 ring-accent ring-inset",
        openingDue && "invisible",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold text-text-primary">{t("atlas.title")}</h1>
        <SegmentedControl<Tab>
          value={tab}
          onChange={(v) => {
            setDetailClassId(null);
            setMapTarget(null);
            setTab(v);
          }}
          options={[
            { id: "tree", label: t("atlas.tabs.tree"), icon: TreePine },
            { id: "portfolio", label: t("atlas.tabs.portfolio"), icon: Images },
            { id: "needs", label: t("atlas.tabs.needs"), icon: Compass },
            { id: "recap", label: t("atlas.tabs.recap"), icon: CalendarDays },
          ]}
        />
        {/* 开场每天只自动播一次：随时重看的入口要一眼看到，所以带文字、用强调色
            The opening plays by itself once a day, so the way to watch it again is labelled and stands out. */}
        <Button size="sm" variant="primary" icon={Play} onClick={replayOpening}>
          {t("atlas.opening.play")}
        </Button>
        <Button size="sm" variant="secondary" icon={Film} onClick={exportVideo}>
          {t("atlas.video.export")}
        </Button>
        <div className="flex-1" />
        <Button size="sm" variant="secondary" icon={TreePine} disabled={preparing} onClick={() => void recordFromCull()}>
          {t("atlas.batch.btn")}
        </Button>
        {batches.length > 0 && (
          <IconButton icon={History} label={t("atlas.batch.history")} onClick={() => setHistoryOpen(true)} />
        )}
        <Button size="sm" variant="secondary" icon={ImagePlus} disabled={preparing} onClick={() => void importFiles()}>
          {t("atlas.importBtn")}
        </Button>
        <IconButton icon={RefreshCw} label={t("atlas.refreshInbox")} disabled={preparing} onClick={() => void refresh()} />
        <IconButton icon={Settings2} label={t("atlas.settings.title")} onClick={() => setSettingsOpen(true)} />
        <IconButton icon={X} label={t("atlas.close")} onClick={onClose} />
      </div>

      {/* 启动页改成了图鉴：让用户当场选 / The atlas is the new start page: let the user choose right here. */}
      {!startPageChosen && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg bg-bg-secondary px-3.5 py-2 text-sm">
          <span className="font-medium text-text-primary">{t("atlas.startPage.question")}</span>
          <SegmentedControl
            value={startupMode}
            onChange={(mode) => {
              updateSettings({ startupMode: mode, startPageChosen: true });
              setNotice(t("atlas.startPage.saved", { page: startPageName(mode, t) }));
            }}
            options={startPageOptions(true, t)}
          />
          <span className="flex-1 text-xs text-text-tertiary">{t("atlas.startPage.hint")}</span>
          <Button size="sm" variant="primary" onClick={() => updateSettings({ startPageChosen: true })}>
            {t("atlas.startPage.keep")}
          </Button>
        </div>
      )}

      {/* First-time setup banner */}
      {needsSetup && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/50 bg-accent/10 p-4">
          <div>
            <div className="text-sm font-semibold text-text-primary">{t("atlas.setup.title")}</div>
            <p className="text-xs text-text-secondary">{t("atlas.setup.desc")}</p>
          </div>
          <Button size="sm" variant="primary" icon={FolderOpen} onClick={() => setSettingsOpen(true)}>
            {t("atlas.setup.btn")}
          </Button>
        </div>
      )}

      {/* Pending inbox banner */}
      {inbox && inbox.online && inbox.pendingCount > 0 && !preparing && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-pick/40 bg-pick/10 px-3.5 py-2.5 text-sm">
          <span className="font-medium text-text-primary">
            {t("atlas.inbox.found", { count: inbox.pendingCount })}
            {inbox.truncated && (
              <span className="ml-1 font-normal text-text-secondary">{t("atlas.inbox.truncated")}</span>
            )}
          </span>
          <Button size="sm" variant="primary" onClick={() => void startIngest(inbox.pendingPaths)}>
            {t("atlas.inbox.reviewBtn")}
          </Button>
        </div>
      )}

      {preparing && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-bg-secondary px-3.5 py-2.5 text-sm text-text-secondary">
          <span className="min-w-0 truncate">
          {progress && progress.total > 0
            ? t("atlas.ingest.preparingProgress", {
                done: progress.done,
                total: progress.total,
                file: progress.current,
              })
            : t("atlas.ingest.preparing")}
          </span>
          <Button size="sm" variant="ghost" onClick={cancelPrepare}>
            {t("batches.cancel")}
          </Button>
        </div>
      )}

      {notice && (
        <div className="flex items-center gap-2 rounded-md bg-pick/15 px-3 py-2 text-sm text-text-primary">
          <CheckCircle2 size={ICON.md} className="shrink-0 text-pick" />
          <span className="flex-1">{notice}</span>
          <IconButton icon={X} size="sm" label={t("atlas.close")} onClick={() => setNotice(null)} />
        </div>
      )}

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <div className={detailClassId === null && (tab === "tree" || tab === "needs") ? "min-h-0 flex-1" : "flex-1"}>
        {detailClassId !== null ? (
          <SpeciesArchiveDetail
            key={detailClassId}
            classId={detailClassId}
            regions={regions}
            onBack={() => setDetailClassId(null)}
            onChanged={() => {
              setDataVersion((v) => v + 1);
              void refresh();
            }}
            onOpenPhoto={onOpenPhoto}
            onOpenBest={onOpenBest}
            onSpecies={setDetailClassId}
            onWarning={setError}
            onNotice={setNotice}
          />
        ) : tab === "portfolio" ? (
          <PortfolioView
            dataVersion={dataVersion}
            regions={regions}
            onSpecies={setDetailClassId}
            reel={reel}
            onReel={setReel}
            onWarning={setError}
            onNotice={setNotice}
            onChanged={() => {
              setDataVersion((v) => v + 1);
              void refresh();
            }}
          />
        ) : tab === "tree" ? (
          <TreeOfLifeView
            dataVersion={dataVersion}
            regions={regions}
            region={treeRegion}
            onRegion={setTreeRegion}
            onSpecies={setDetailClassId}
            onRecordFromCull={() => void recordFromCull()}
          />
        ) : tab === "recap" ? (
          <RecapView
            dataVersion={dataVersion}
            regions={regions}
            year={recapYear}
            onYear={setRecapYear}
            onVideo={exportYear}
            onSpecies={setDetailClassId}
            onMap={(year, target) => {
              setMapYear(year);
              setMapTarget(target);
              setTab("needs");
            }}
            onImport={() => void importFiles()}
            onRecordFromCull={() => void recordFromCull()}
          />
        ) : (
          <RegionNeedsView
            dataVersion={dataVersion}
            regions={regions}
            initialRegion={config?.lastRegion ?? null}
            target={mapTarget}
            onRegion={rememberRegion}
            year={mapYear}
            onYear={setMapYear}
            onSpecies={setDetailClassId}
          />
        )}
      </div>

      {config && (
        <AtlasSettingsModal
          open={settingsOpen}
          config={config}
          onSaved={(saved) => {
            setConfig(saved);
            void refresh();
          }}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {openingData && (
        <AtlasOpening
          data={openingData}
          regions={regions}
          still={reducedMotion()}
          onClose={() => setOpeningData(null)}
          onEnterTree={() => {
            setOpeningData(null);
            setDetailClassId(null);
            setTab("tree");
          }}
          onSpecies={(classId) => {
            setOpeningData(null);
            setTab("tree");
            setDetailClassId(classId);
          }}
          onExport={() => {
            setVideoData({ data: openingData });
            setOpeningData(null);
          }}
          demo={
            openingData.demo
              ? {
                  onImport: () => {
                    setOpeningData(null);
                    void importFiles();
                  },
                  onRecord: () => {
                    setOpeningData(null);
                    void recordFromCull();
                  },
                  onHide: () => {
                    setOpeningData(null);
                    updateSettings({ atlasOpeningDemo: false });
                    setNotice(t("atlas.opening.demoHidden"));
                  },
                }
              : undefined
          }
        />
      )}

      {videoData && <VideoExportDialog {...videoData} regions={regions} onClose={() => setVideoData(null)} />}

      {yearReel && (
        <ReelDialog
          works={yearReel.works}
          regions={regions}
          year={yearWordsFor}
          onWorks={(works) => setYearReel({ ...yearReel, works })}
          onClose={() => setYearReel(null)}
        />
      )}

      {historyOpen && (
        <RecordHistoryDialog
          batches={batches}
          onChanged={() => setDataVersion((v) => v + 1)}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      {recordSource && (
        <RecordBatchDialog
          source={recordSource}
          onChanged={() => setDataVersion((v) => v + 1)}
          onClose={() => setRecordSource(null)}
        />
      )}

      <IngestReviewModal
        open={reviewCandidates !== null}
        candidates={reviewCandidates ?? []}
        skippedDuplicates={reviewDupes}
        notAnalyzed={reviewRest}
        ingestMode={config?.ingestMode ?? "copy"}
        regions={regions}
        onCommitted={handleCommitted}
        onClose={() => setReviewCandidates(null)}
      />
    </div>
  );
}
