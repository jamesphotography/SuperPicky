import { errorText } from "./errorText";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  FolderPlus,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import clsx from "clsx";
import {
  ingestCancel,
  ingestCloseSessions,
  ingestEject,
  ingestScan,
  ingestStart,
  locatePoint,
  type PlaceUpdate,
  type CardInfo,
  type DateLayout,
  type IngestReport,
  type ScanResult,
} from "./api";
import { getSettings } from "./settings";
import { useAutoCull, type Culling } from "@culling";
import { EraseCardDialog } from "./EraseCardDialog";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { DATE_LAYOUTS, folderToOpen, formatBytes, ingestOutcome, sameCardFiles, updateIngestPrefs, useIngestPrefs, useIngestProgress, type ParkedImport } from "./ingest";
import { IngestPreviewGrid } from "./IngestPreviewGrid";
import {
  activeDaysForSelection,
  buildDateGroups,
  choicesAfterScan,
  selectOnlyLatestDate,
  setGroupChecked,
  setRangeChecked,
  summarizeSelection,
  togglePath,
  type IngestChoices,
  type VisibleFile,
} from "./ingestSelection";
import { Button, ErrorBanner, ICON, } from "./ui";
import { DayPlaces } from "./metadata/DayPlacePicker";
import { needsPlace, resolveDayPlace, type DayPlaceChoice } from "./metadata/dayPlaces";
import { PresetManager } from "./metadata/PresetManager";
import { getPlaces, toMetaUpdate, toPlaceUpdate, useMetaPresets } from "./metadata/presets";
import { inputCls } from "./metadata/shared";

interface Props {
  culling: Pick<Culling, "cullImported" | "cullRunning" | "openWorkbench">;
  initialSources: string[];
  cards: CardInfo[];
  onRefreshCards: () => void;
  onOpenFolder: (dest: string) => void;
  /**
   * 收起：结果还在，再打开导入就能回来 / Put aside: the result stays, opening the import window brings it back.
   */
  hidden: boolean;
  /** 回来时：重新核对是不是同一张卡，或（卡已拔掉）直接显示 / On return: check the card, or keep (card gone). */
  returnMode: "check" | "keep";
  onPark: (parked: ParkedImport) => void;
  /** 放下这次结果，重新开始 / Drop this result and start over. */
  onRestart: () => void;
  onClose: () => void;
}

export function IngestDialog({
  culling,
  initialSources,
  cards,
  onRefreshCards,
  onOpenFolder,
  hidden,
  returnMode,
  onPark,
  onRestart,
  onClose,
}: Props) {
  const { t } = useTranslation();
  const prefs = useIngestPrefs();
  const [progress, clearProgress] = useIngestProgress();

  const cardPaths = useMemo(() => new Set(cards.map((c) => c.path)), [cards]);

  const [selectedCards, setSelectedCards] = useState<string[]>(() => {
    if (initialSources.length > 0) {
      return initialSources.filter((s) => cardPaths.has(s));
    }
    return cards.map((c) => c.path);
  });
  const [extraDirs, setExtraDirs] = useState<string[]>(() =>
    initialSources.filter((s) => !cardPaths.has(s)),
  );

  const [includeRaw, setIncludeRaw] = useState(true);
  const [includeStandaloneJpeg, setIncludeStandaloneJpeg] = useState(true);
  const [includeVideo, setIncludeVideo] = useState(true);
  const [showIgnored, setShowIgnored] = useState(false);

  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<IngestReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ejectMsg, setEjectMsg] = useState<string | null>(null);
  const [eraseOpen, setEraseOpen] = useState(false);
  /** The card was emptied after this import: how many files went. */
  const [erased, setErased] = useState<number | null>(null);
  const [dayChoices, setDayChoices] = useState<Record<string, DayPlaceChoice>>({});
  const [managePresets, setManagePresets] = useState(false);
  const [placeDialogOpen, setPlaceDialogOpen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [showMetaFailed, setShowMetaFailed] = useState(false);
  const [excludedPaths, setExcludedPaths] = useState<Set<string>>(() => new Set());
  const lastClickedRef = useRef<{ displayIdx: number; checked: boolean } | null>(null);
  /** 供扫描结束时读取的当前选择 / The current choices, for a scan that ends later. */
  const choices = useRef<IngestChoices>({ excluded: excludedPaths, places: dayChoices });
  choices.current = { excluded: excludedPaths, places: dayChoices };
  /** 当前勾选对应的文件清单 / The files the current ticks are about. */
  const scannedFiles = useRef<ScanResult["files"] | null>(null);
  const presets = useMetaPresets();
  const activePreset = presets.find((p) => p.id === prefs.metaPresetId) ?? null;
  const subOpen = managePresets || placeDialogOpen || lightboxOpen || eraseOpen;

  const sources = useMemo(
    () => Array.from(new Set([...selectedCards, ...extraDirs])),
    [selectedCards, extraDirs],
  );

  const park = () => onPark({ sources, cards: Array.from(new Set([...cardPaths, ...selectedCards])) });
  const autoCull = useAutoCull(culling, park);

  /**
   * 收起后要重新核对卡，核对完之前不显示「可以格式化」之类的结论。
   * Set while the window is put aside and until the card has been checked again: no verdict about the card meanwhile.
   */
  const [recheck, setRecheck] = useState(false);

  const scanSeq = useRef(0);
  /**
   * 结果对应的文件清单，等下一次扫描核对；放在 ref 里，中途换了扫描也不会漏核对。
   * The files the shown result is about, compared by whichever scan finishes: other files on the card drop the result.
   */
  const toCheck = useRef<ScanResult["files"] | null>(null);
  const rescan = useCallback(() => {
    const checked = (same: boolean) => {
      if (!same) setReport(null);
      toCheck.current = null;
      setRecheck(false);
    };
    if (sources.length === 0) {
      scannedFiles.current = null;
      if (toCheck.current) checked(false);
      setScan(null);
      setScanning(false);
      return;
    }
    const seq = ++scanSeq.current;
    setScanning(true);
    setError(null);
    void ingestScan(sources, prefs.destRoot || null, prefs.dateLayout)
      .then((res) => {
        if (scanSeq.current === seq) {
          if (toCheck.current) checked(sameCardFiles(toCheck.current, res.files));
          setScan(res);
          const next = choicesAfterScan(scannedFiles.current, res, choices.current);
          if (next !== choices.current) {
            setDayChoices(next.places);
            setExcludedPaths(next.excluded);
            lastClickedRef.current = null;
          }
          scannedFiles.current = res.files;
          setScanning(false);
        }
      })
      .catch((e) => {
        if (scanSeq.current === seq) {
          if (toCheck.current) checked(false);
          setError(errorText(e));
          setScanning(false);
        }
      });
  }, [sources, prefs.destRoot, prefs.dateLayout]);

  useEffect(() => {
    if (!running) rescan();
  }, [rescan, running]);

  const wasHidden = useRef(false);
  useEffect(() => {
    if (hidden) {
      wasHidden.current = true;
      setRecheck(true);
      return;
    }
    if (!wasHidden.current) return;
    wasHidden.current = false;
    if (returnMode === "keep") {
      // The card is gone: another one put in later must not look like the one this result is about.
      setSelectedCards([]);
      setRecheck(false);
    } else {
      toCheck.current = scan?.files ?? [];
      rescan();
    }
    // Only when the window comes back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);

  useEffect(() => {
    return () => {
      void ingestCloseSessions().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running && !subOpen) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [hidden, running, subOpen, onClose]);

  const toggleCard = (path: string) => {
    setReport(null);
    setSelectedCards((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path],
    );
  };

  const addSourceFolder = async () => {
    const picked = await open({ directory: true, multiple: true, title: t("ingest.addFolder") });
    if (!picked) return;
    const list = Array.isArray(picked) ? picked : [picked];
    setReport(null);
    setExtraDirs((prev) => Array.from(new Set([...prev, ...list])));
  };

  const removeExtraDir = (path: string) => {
    setReport(null);
    setExtraDirs((prev) => prev.filter((p) => p !== path));
  };

  const pickDest = async (kind: "primary" | "backup") => {
    const picked = await open({
      directory: true,
      multiple: false,
      title: kind === "primary" ? t("ingest.destRoot") : t("ingest.backupRoot"),
      defaultPath: (kind === "primary" ? prefs.destRoot : prefs.backupRoot) || undefined,
    });
    if (typeof picked === "string") {
      if (kind === "primary") updateIngestPrefs({ destRoot: picked });
      else updateIngestPrefs({ backupRoot: picked });
    }
  };

  const formatErr = (raw: string): string => {
    if (raw === "busy") return t("ingest.errBusy");
    if (raw.startsWith("noSpace:")) {
      const [, role, need, avail] = raw.split(":");
      return t("ingest.errNoSpace", {
        role: role === "backup" ? t("ingest.roleBackup") : t("ingest.rolePrimary"),
        need: formatBytes(Number(need) || 0),
        avail: formatBytes(Number(avail) || 0),
      });
    }
    return errorText(raw);
  };

  /**
   * `checkOnly`: copy nothing, compare what is already at the destination with the card.
   * `reimportDiscarded`: also bring back what was imported before and then deleted here.
   */
  const start = async ({ checkOnly = false, reimportDiscarded = false } = {}) => {
    if (sources.length === 0 || !prefs.destRoot) return;
    if (prefs.backupEnabled && !prefs.backupRoot) {
      setError(t("ingest.errNeedBackup"));
      return;
    }
    const { dateLayout } = prefs;
    setRunning(true);
    setReport(null);
    setError(null);
    setEjectMsg(null);
    setErased(null);
    autoCull.onStart();
    clearProgress();
    try {
      const places: Record<string, PlaceUpdate> = {};
      for (const day of scan?.days ?? []) {
        if (!needsPlace(day)) continue;
        const raw = dayChoices[day.date];
        const c = raw && resolveDayPlace(raw, getPlaces());
        if (!c || c.kind === "none") continue;
        if (c.kind === "place") places[day.date] = toPlaceUpdate(c.place);
        else {
          const u: PlaceUpdate = { lat: c.lat, lon: c.lon };
          try {
            const r = await locatePoint(c.lat, c.lon);
            if (r.country) u.country = r.country;
            if (r.state) u.state = r.state;
            if (r.countryCode) u.countryCode = r.countryCode;
          } catch {
            /* country/state are optional */
          }
          places[day.date] = u;
        }
      }
      const rep = await ingestStart(sources, {
        destRoot: prefs.destRoot,
        backupRoot: prefs.backupEnabled && prefs.backupRoot ? prefs.backupRoot : null,
        dateLayout,
        includeRaw,
        includeStandaloneJpeg,
        includePairedJpeg: prefs.includePairedJpeg,
        includeVideo,
        includeVideoMeta: prefs.includeVideoMeta,
        skipExisting: checkOnly || prefs.skipExisting,
        verifyPhotos: true,
        verifyVideos: prefs.verifyVideos,
        checkOnly,
        reimportDiscarded,
        meta: activePreset ? toMetaUpdate(activePreset) : null,
        places,
        selectedPaths: selection.selectedPaths,
      }, getSettings().reviewEnabled);
      setReport(rep);
      if (!checkOnly) autoCull.onImported(rep, dateLayout === "flat");
    } catch (e) {
      setError(formatErr(String(e)));
    } finally {
      setRunning(false);
    }
  };

  /** Mounted cards only: a camera on a cable (no size) cannot be emptied from here. */
  const erasable = cards.filter((c) => c.totalBytes > 0 && selectedCards.includes(c.path)).map((c) => c.path);

  const ejectSelectedCards = async () => {
    const targets = selectedCards.filter((p) => cardPaths.has(p));
    if (targets.length === 0) return;
    const errs: string[] = [];
    for (const p of targets) {
      try {
        await ingestEject(p);
      } catch (e) {
        errs.push(`${p}: ${errorText(e)}`);
      }
    }
    onRefreshCards();
    if (errs.length > 0) {
      setEjectMsg(t("ingest.ejectFailed", { detail: errs.join("; ") }));
    } else {
      setEjectMsg(t("ingest.ejectDone"));
      setSelectedCards([]);
    }
  };

  const { groups, ordered } = useMemo(
    () =>
      buildDateGroups(scan?.files ?? [], {
        includeRaw,
        includeStandaloneJpeg,
        includePairedJpeg: prefs.includePairedJpeg,
        includeVideo,
      }),
    [scan, includeRaw, includeStandaloneJpeg, prefs.includePairedJpeg, includeVideo],
  );

  const selection = useMemo(
    () => summarizeSelection(ordered, excludedPaths),
    [ordered, excludedPaths],
  );

  const activeDays = useMemo(
    () => activeDaysForSelection(scan?.days ?? [], selection.selectedPhotoDates),
    [scan, selection.selectedPhotoDates],
  );

  const handleToggleFile = useCallback(
    (displayIdx: number, shift: boolean) => {
      const target = ordered[displayIdx];
      if (!target) return;
      if (shift && lastClickedRef.current !== null) {
        const { displayIdx: from, checked } = lastClickedRef.current;
        setExcludedPaths((prev) => setRangeChecked(prev, ordered, from, displayIdx, checked));
        lastClickedRef.current = { displayIdx, checked };
        return;
      }
      setExcludedPaths((prev) => {
        const res = togglePath(prev, target.file.path);
        lastClickedRef.current = { displayIdx, checked: res.checked };
        return res.next;
      });
    },
    [ordered],
  );

  const handleToggleGroup = useCallback((items: VisibleFile[], checked: boolean) => {
    setExcludedPaths((prev) => setGroupChecked(prev, items, checked));
  }, []);

  const handleSelectAll = useCallback(() => {
    setExcludedPaths((prev) => setGroupChecked(prev, ordered, true));
  }, [ordered]);

  const handleSelectNone = useCallback(() => {
    setExcludedPaths((prev) => setGroupChecked(prev, ordered, false));
  }, [ordered]);

  const handleSelectLatest = useCallback(() => {
    setExcludedPaths((prev) => selectOnlyLatestDate(prev, groups));
  }, [groups]);

  const totalSelectedCount = selection.selectedCount;

  const canStart =
    !running &&
    !scanning &&
    sources.length > 0 &&
    !!prefs.destRoot &&
    totalSelectedCount > 0 &&
    (!prefs.backupEnabled || !!prefs.backupRoot);

  const unsetDays = activeDays.filter(
    (d) => needsPlace(d) && (dayChoices[d.date]?.kind ?? "none") === "none",
  ).length;

  const pct =
    progress && progress.bytesTotal > 0
      ? Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100))
      : 0;

  /** Only the kinds of files that are on the card. */
  const categories = scan
    ? [
        { title: t("ingest.catRaw"), checked: includeRaw, onChange: setIncludeRaw, ...scan.raw },
        {
          title: t("ingest.catStandaloneJpeg"),
          checked: includeStandaloneJpeg,
          onChange: setIncludeStandaloneJpeg,
          ...scan.standaloneJpeg,
        },
        {
          title: t("ingest.catVideo"),
          note: t("ingest.catVideoFolder"),
          checked: includeVideo,
          onChange: setIncludeVideo,
          ...scan.video,
        },
      ].filter((c) => c.count > 0)
    : [];

  return (
    <div className={hidden ? "hidden" : "contents"}>
    <DialogShell
      title={t("ingest.title")}
      onClose={() => !running && onClose()}
      widthClass={DIALOG_WIDTH.panel}
    >
      <div className="flex h-[min(80vh,48rem)] flex-col gap-3 text-sm">
        <div className="flex min-h-0 flex-1 gap-4">
          {/* Left pane: thumbnail preview & selection */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border border-border-color bg-bg-primary/40 p-2.5">
            <IngestPreviewGrid
              scanId={scan?.scanId ?? 0}
              scanning={scanning}
              groups={groups}
              ordered={ordered}
              excluded={excludedPaths}
              selectedCount={selection.selectedCount}
              selectedBytes={selection.selectedBytes}
              disabled={running}
              hidden={hidden}
              onToggleFile={handleToggleFile}
              onToggleGroup={handleToggleGroup}
              onSelectAll={handleSelectAll}
              onSelectNone={handleSelectNone}
              onSelectLatest={handleSelectLatest}
              onLightboxChange={setLightboxOpen}
            />
          </div>

          {/* Right pane: sources, categories, destination, metadata & progress */}
          <div className="flex w-[clamp(24rem,40%,28rem)] shrink-0 flex-col gap-3.5 overflow-y-auto pr-1">
        {/* 1. Sources */}
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wide text-text-tertiary">
              {t("ingest.sources")}
            </span>
            <div className="flex items-center gap-1.5">
              <Button size="sm" icon={RefreshCw} onClick={onRefreshCards} disabled={running}>
                {t("ingest.refreshCards")}
              </Button>
              <Button size="sm" icon={FolderPlus} onClick={() => void addSourceFolder()} disabled={running}>
                {t("ingest.addFolder")}
              </Button>
            </div>
          </div>

          {cards.length === 0 && extraDirs.length === 0 ? (
            <div className="rounded-md border border-dashed border-border-color px-3 py-3 text-xs text-text-tertiary">
              {t("ingest.noSources")}
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {cards.map((c) => {
                const checked = selectedCards.includes(c.path);
                const isCamera = c.path.startsWith("ic://") || c.path.startsWith("wpd://");
                const DeviceIcon = isCamera ? Camera : HardDrive;
                return (
                  <label
                    key={c.path}
                    className={clsx(
                      "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors",
                      checked
                        ? "border-select bg-select/15 text-text-primary"
                        : "border-border-color bg-bg-secondary text-text-secondary hover:text-text-primary",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={running}
                      onChange={() => toggleCard(c.path)}
                    />
                    <DeviceIcon size={ICON.sm} className="text-select" />
                    <span className="font-medium">{c.name}</span>
                    {c.totalBytes > 0 ? (
                      <span className="text-text-tertiary">
                        ({formatBytes(Math.max(0, c.totalBytes - c.freeBytes))} / {formatBytes(c.totalBytes)})
                      </span>
                    ) : (
                      c.markers.length > 0 && (
                        <span className="text-text-tertiary">({c.markers[0]})</span>
                      )
                    )}
                  </label>
                );
              })}
              {extraDirs.map((dir) => (
                <div
                  key={dir}
                  title={dir}
                  className="flex items-center gap-1.5 rounded-md border border-select/60 bg-select/10 px-2.5 py-1.5 text-xs text-text-primary"
                >
                  <FolderOpen size={ICON.sm} className="shrink-0 text-select" />
                  <span className="max-w-[16.25rem] truncate">{dir}</span>
                  {!running && (
                    <button
                      type="button"
                      onClick={() => removeExtraDir(dir)}
                      className="text-text-tertiary hover:text-text-primary"
                    >
                      <X size={ICON.sm} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 2. Classification Summary */}
        {(scan || scanning) && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold tracking-wide text-text-tertiary">
              {t("ingest.summary")}
            </span>
            {scanning && (
              <span className="text-xs text-text-tertiary">{t("ingest.scanning")}</span>
            )}
          </div>

          {scan && (
            <>
              {categories.length > 0 && (
                <div className="flex flex-col divide-y divide-border-color rounded-md border border-border-color bg-bg-secondary">
                  {categories.map((c) => (
                    <CategoryRow key={c.title} disabled={running} {...c} />
                  ))}
                </div>
              )}

              {scan.pairedJpeg.count > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                  <span>
                    {t("ingest.pairedNotice", {
                      count: scan.pairedJpeg.count,
                      size: formatBytes(scan.pairedJpeg.bytes),
                    })}
                  </span>
                  <label className="flex cursor-pointer items-center gap-1.5 font-medium text-text-primary">
                    <input
                      type="checkbox"
                      checked={prefs.includePairedJpeg}
                      disabled={running}
                      onChange={(e) => updateIngestPrefs({ includePairedJpeg: e.target.checked })}
                    />
                    {t("ingest.includePaired")}
                  </label>
                </div>
              )}

              {scan.videoMeta.count > 0 && (
                <label className="flex cursor-pointer items-center gap-2 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={prefs.includeVideoMeta}
                    disabled={running || !includeVideo}
                    onChange={(e) => updateIngestPrefs({ includeVideoMeta: e.target.checked })}
                  />
                  <span>
                    {t("ingest.includeVideoMeta", {
                      count: scan.videoMeta.count,
                      size: formatBytes(scan.videoMeta.bytes),
                    })}
                  </span>
                </label>
              )}

              {scan.unsupportedCount > 0 && (
                <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
                  <div>{t("ingest.unsupportedNotice", { count: scan.unsupportedCount })}</div>
                  <div className="mt-1 max-h-28 overflow-y-auto font-mono">
                    {scan.unsupportedSamples.map((s, idx) => (
                      <div key={`${s}-${idx}`} className="truncate" title={s}>
                        {s}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {scan.ignoredCount > 0 && (
                <div className="rounded-md bg-bg-secondary/70 px-3 py-1.5 text-xs text-text-tertiary">
                  <button
                    type="button"
                    onClick={() => setShowIgnored((v) => !v)}
                    className="flex w-full items-center gap-1.5 text-left hover:text-text-secondary"
                  >
                    {showIgnored ? <ChevronDown size={ICON.sm} /> : <ChevronRight size={ICON.sm} />}
                    <span>{t("ingest.ignoredSummary", { count: scan.ignoredCount })}</span>
                  </button>
                  {showIgnored && (
                    <div className="mt-1.5 max-h-28 overflow-y-auto rounded bg-bg-primary/60 p-2 font-mono text-xs text-text-tertiary">
                      {scan.ignoredSamples.map((s, idx) => (
                        <div key={`${s}-${idx}`} className="truncate">
                          {s}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </section>
        )}

        {/* 3. Destination & Options */}
        <section className="flex flex-col gap-2.5 border-t border-border-color pt-3">
          <div className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-xs text-text-secondary">{t("ingest.destRoot")}</span>
            <div title={prefs.destRoot} className="min-w-0 flex-1 truncate rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-xs text-text-primary">
              {prefs.destRoot || <span className="text-text-tertiary">{t("ingest.pickPlaceholder")}</span>}
            </div>
            <Button size="sm" onClick={() => void pickDest("primary")} disabled={running}>
              {t("ingest.browse")}
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-xs text-text-secondary">{t("ingest.dateLayout")}</span>
            <select
              className={inputCls}
              value={prefs.dateLayout}
              disabled={running}
              onChange={(e) => updateIngestPrefs({ dateLayout: e.target.value as DateLayout })}
            >
              {DATE_LAYOUTS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label || t("ingest.layoutFlat")}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-primary">
              <input
                type="checkbox"
                checked={prefs.backupEnabled}
                disabled={running}
                onChange={(e) => updateIngestPrefs({ backupEnabled: e.target.checked })}
              />
              <span>{t("ingest.dualBackup")}</span>
            </label>
            {prefs.backupEnabled && (
              <div className="flex items-center gap-2">
                <span className="w-24 shrink-0 text-xs text-text-secondary">{t("ingest.backupRoot")}</span>
                <div title={prefs.backupRoot} className="min-w-0 flex-1 truncate rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-xs text-text-primary">
                  {prefs.backupRoot || <span className="text-text-tertiary">{t("ingest.pickPlaceholder")}</span>}
                </div>
                <Button size="sm" onClick={() => void pickDest("backup")} disabled={running}>
                  {t("ingest.browse")}
                </Button>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-1.5 pt-1 text-xs">
            <label
              className="flex cursor-pointer items-center gap-2 text-text-primary"
              title={t("ingest.skipExistingHint")}
            >
              <input
                type="checkbox"
                checked={prefs.skipExisting}
                disabled={running}
                onChange={(e) => updateIngestPrefs({ skipExisting: e.target.checked })}
              />
              <span>{t("ingest.skipExisting")}</span>
            </label>
            {(scan?.video.count ?? 0) > 0 && (
              <label
                className="flex cursor-pointer items-center gap-2 text-text-primary"
                title={t("ingest.verifyVideosHint")}
              >
                <input
                  type="checkbox"
                  checked={prefs.verifyVideos}
                  disabled={running}
                  onChange={(e) => updateIngestPrefs({ verifyVideos: e.target.checked })}
                />
                <span>{t("ingest.verifyVideos")}</span>
              </label>
            )}
          </div>
        </section>

        {/* 3b. Metadata */}
        <section className="flex flex-col gap-2 border-t border-border-color pt-3">
          <span className="text-xs font-semibold tracking-wide text-text-tertiary">
            {t("ingest.meta.section")}
          </span>
          <div className="flex items-center gap-2">
            <span className="w-24 shrink-0 text-xs text-text-secondary">{t("ingest.meta.preset")}</span>
            <select
              className={inputCls}
              value={activePreset?.id ?? ""}
              disabled={running}
              onChange={(e) => {
                if (e.target.value === "__manage") setManagePresets(true);
                else updateIngestPrefs({ metaPresetId: e.target.value || null });
              }}
            >
              <option value="">{t("ingest.meta.presetNone")}</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value="__manage">{t("ingest.meta.managePresets")}</option>
            </select>
          </div>
          {activeDays.length > 0 && (
            <DayPlaces
              days={activeDays}
              choices={dayChoices}
              disabled={running}
              onChoose={(date, choice) => setDayChoices((prev) => ({ ...prev, [date]: choice }))}
              onSubOpen={setPlaceDialogOpen}
            />
          )}
        </section>

        {/* 4. Progress / Error / Report */}
        {running && progress && (
          <div className="flex flex-col gap-1.5 rounded-md border border-border-color bg-bg-secondary p-3 text-xs">
            <div className="flex items-center justify-between text-text-primary">
              <span className="truncate font-medium">
                {progress.phase === "verifying" ? t("ingest.phaseVerifying") : t("ingest.phaseCopying")}:{" "}
                {progress.currentFile}
              </span>
              <span className="shrink-0 tabular-nums text-text-secondary">
                {progress.filesDone}/{progress.filesTotal} · {progress.mbps.toFixed(1)} MB/s
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-tertiary">
              <div
                className="h-full bg-select transition-[width] duration-100"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="flex justify-between tabular-nums text-text-tertiary">
              <span>
                {formatBytes(progress.bytesDone)} / {formatBytes(progress.bytesTotal)}
              </span>
              <span>{pct}%</span>
            </div>
          </div>
        )}

        {error && <ErrorBanner compact message={error} onDismiss={() => setError(null)} />}

        {report && (
          <div className="flex flex-col gap-2 rounded-md border border-border-color bg-bg-secondary p-3 text-xs">
            <div className="flex items-start justify-between gap-3 text-text-secondary">
              <span>
                {t("ingest.reportCounts", {
                  imported: report.imported,
                  skipped: report.skippedExisting,
                  verified: report.verifiedFiles,
                })}
              </span>
              {!running && (
                <button type="button" onClick={onRestart} className="shrink-0 text-accent hover:underline">
                  {t("ingest.newImport")}
                </button>
              )}
            </div>

            {(report.metaWritten > 0 || report.gpsWritten > 0) && (
              <div className="text-text-secondary">
                {t("ingest.meta.reportWritten", { meta: report.metaWritten, gps: report.gpsWritten })}
              </div>
            )}
            {report.gpsUnknown > 0 && (
              <div className="text-warning">
                {t("ingest.meta.gpsUnknownNote", { count: report.gpsUnknown })}
              </div>
            )}
            {report.metaFailed.length > 0 && (
              <div className="text-reject">
                <button
                  type="button"
                  onClick={() => setShowMetaFailed((v) => !v)}
                  className="flex items-center gap-1.5 text-left"
                >
                  {showMetaFailed ? <ChevronDown size={ICON.sm} /> : <ChevronRight size={ICON.sm} />}
                  <span>{t("ingest.meta.metaFailed", { count: report.metaFailed.length })}</span>
                </button>
                {showMetaFailed && (
                  <div className="mt-1 max-h-24 overflow-y-auto font-mono text-xs">
                    {report.metaFailed.map(([name, reason], i) => (
                      <div key={`${name}-${i}`}>
                        {name}: {reason}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {report.failed.length > 0 && (
              <ErrorBanner
                compact
                copyText={report.failed.map(([name, reason]) => `${name}: ${reason}`).join("\n")}
              >
                <div className="max-h-24 overflow-y-auto font-mono text-xs">
                  {report.failed.map(([name, reason], i) => (
                    <div key={`${name}-${i}`}>
                      {name}: {reason}
                    </div>
                  ))}
                </div>
              </ErrorBanner>
            )}
          </div>
        )}
          </div>
        </div>

        {report && !running && autoCull.note}

        {/* Footer actions */}
        <div className="flex items-center justify-end gap-2 border-t border-border-color pt-3">
          {running ? (
            <Button variant="secondary" onClick={() => void ingestCancel()}>
              {t("ingest.cancel")}
            </Button>
          ) : report ? (
            <>
              {recheck ? (
                <span role="status" className="mr-auto text-xs text-text-secondary">{t("ingest.recheckingCard")}</span>
              ) : (
                <IngestOutcomeNote
                  report={report}
                  ejectMsg={ejectMsg}
                  erased={erased}
                  onReimport={report.cancelled ? null : () => void start({ reimportDiscarded: true })}
                />
              )}
              {!recheck && erased === null && report.failed.length > 0 && (
                <Button variant="secondary" onClick={() => void start()}>
                  {t("ingest.retry")}
                </Button>
              )}
              {!recheck && erased === null && ["unverified", "skippedUnverified"].includes(ingestOutcome(report)) && (
                <Button
                  variant="secondary"
                  // Culling rewrites and moves the copies meanwhile: comparing them would report false failures.
                  disabled={culling.cullRunning}
                  title={t(culling.cullRunning ? "ingest.checkContentsBusy" : "ingest.checkContentsHint")}
                  onClick={() => void start({ checkOnly: true })}
                >
                  {t("ingest.checkContents")}
                </Button>
              )}
              {!recheck && erased === null && !report.cancelled && erasable.length > 0 && (
                <Button variant="secondary" onClick={() => setEraseOpen(true)}>
                  {t("ingest.erase.open")}
                </Button>
              )}
              {selectedCards.some((p) => cardPaths.has(p)) && (
                <Button variant="secondary" onClick={() => void ejectSelectedCards()}>
                  {t("ingest.ejectCard")}
                </Button>
              )}
              <Button
                variant="primary"
                icon={FolderOpen}
                onClick={() => {
                  onOpenFolder(folderToOpen(report));
                  park();
                }}
              >
                {t("ingest.openDest")}
              </Button>
              <Button variant="secondary" onClick={onClose}>
                {t("ingest.close")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="secondary" onClick={onClose}>
                {t("ingest.cancel")}
              </Button>
              {unsetDays > 0 && (
                <span className="mr-auto text-xs text-warning">
                  {t("ingest.meta.unsetDays", { count: unsetDays })}
                </span>
              )}
              {autoCull.option}
              <Button variant="primary" icon={Download} disabled={!canStart} onClick={() => void start()}>
                {t("ingest.start", { count: totalSelectedCount })}
              </Button>
            </>
          )}
        </div>
      </div>
      {eraseOpen && report && (
        <EraseCardDialog
          paths={erasable}
          report={report}
          onClose={() => setEraseOpen(false)}
          onDone={(r) => {
            setEraseOpen(false);
            setErased(r.deleted);
            if (r.failed.length > 0) {
              setError(
                t("ingest.erase.someLeft", {
                  count: r.failed.length,
                  detail: r.failed.slice(0, 5).map(([name, reason]) => `${name}: ${reason}`).join("; "),
                }),
              );
            }
            onRefreshCards();
            rescan();
          }}
        />
      )}
      {managePresets && <PresetManager onClose={() => setManagePresets(false)} />}
    </DialogShell>
    </div>
  );
}

/**
 * 导入结论（能不能格式化存储卡），固定显示在底部按钮左边，不随右栏滚动。
 * Import outcome (is the card safe to format), pinned beside the footer buttons so it never scrolls away.
 */
function IngestOutcomeNote({
  report,
  ejectMsg,
  erased,
  onReimport,
}: {
  report: IngestReport;
  ejectMsg: string | null;
  erased: number | null;
  /** Null after a cancelled import: finish that one first. */
  onReimport: (() => void) | null;
}) {
  const { t } = useTranslation();
  const outcome = erased === null ? ingestOutcome(report) : "erased";
  const { Icon, tone, text } = {
    erased: { Icon: CheckCircle2, tone: "text-text-primary", text: t("ingest.erase.done", { count: erased ?? 0 }) },
    safe: { Icon: ShieldCheck, tone: "text-success", text: t("ingest.safeToFormat") },
    cancelled: { Icon: AlertTriangle, tone: "text-warning", text: t("ingest.cancelled") },
    failed: {
      Icon: AlertTriangle,
      tone: "text-reject",
      text: t("ingest.completedWithErrors", { count: report.failed.length }),
    },
    unsupported: {
      Icon: AlertTriangle,
      tone: "text-warning",
      text: t("ingest.unsupportedNotSafe", { count: report.unsupported }),
    },
    excluded: {
      Icon: AlertTriangle,
      tone: "text-warning",
      text: t("ingest.excludedNotSafe", { count: report.excluded }),
    },
    skippedUnverified: {
      Icon: AlertTriangle,
      tone: "text-warning",
      text: t("ingest.skippedNotSafe", { count: report.skippedUnverified }),
    },
    unverified: {
      Icon: AlertTriangle,
      tone: "text-warning",
      text: t("ingest.unverifiedNotSafe", { count: report.unverifiedFiles }),
    },
    completed: { Icon: CheckCircle2, tone: "text-text-primary", text: t("ingest.completed") },
  }[outcome];
  return (
    <div role="status" className="mr-auto min-w-0 text-xs">
      <div className={clsx("flex items-center gap-2 font-medium", tone)}>
        <Icon size={ICON.md} className="shrink-0" />
        <span>{text}</span>
      </div>
      {outcome === "safe" && report.excludedPaired > 0 && (
        <div className="mt-1 text-warning">{t("ingest.pairedLeftOnCard", { count: report.excludedPaired })}</div>
      )}
      {erased === null && report.discarded > 0 && (
        <div className="mt-1 text-text-secondary">
          {t("ingest.discardedNote", { count: report.discarded })}
          {onReimport && (
            <button type="button" onClick={onReimport} className="ml-2 text-accent hover:underline">
              {t("ingest.reimport")}
            </button>
          )}
        </div>
      )}
      {ejectMsg && <div className="mt-1 break-words text-text-secondary">{ejectMsg}</div>}
    </div>
  );
}

/** One kind of file on the card, on a single line. */
function CategoryRow({
  checked,
  disabled,
  onChange,
  title,
  note,
  count,
  bytes,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
  title: string;
  note?: string;
  count: number;
  bytes: number;
}) {
  return (
    <label
      className={clsx(
        "flex cursor-pointer items-center gap-2 whitespace-nowrap px-3 py-2 text-xs",
        checked ? "text-text-primary" : "text-text-tertiary",
      )}
    >
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="font-medium">{title}</span>
      {note && <span className="text-text-tertiary">{note}</span>}
      <span className="ml-auto font-semibold tabular-nums">{count}</span>
      <span className="w-16 text-right tabular-nums text-text-tertiary">{formatBytes(bytes)}</span>
    </label>
  );
}
