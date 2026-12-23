import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { ArrowRight, CheckCircle2, FolderPlus, Play, Square, Trash2, X } from "lucide-react";
import clsx from "clsx";
import { formatBytes } from "../ingest";
import { Button, ErrorBanner, IconButton, SegmentedControl, ICON } from "../ui";
import { Overview as OverviewView } from "./Overview";
import { NewSpeciesTab } from "./NewSpeciesTab";
import { LifeList } from "./LifeList";
import { TimeStats } from "./TimeStats";
import { RegionStats } from "./RegionStats";
import { SpeciesDetail } from "./SpeciesDetail";
import {
  statsAddRoot,
  attributionEntries,
  statsClearThumbCache,
  statsOverview,
  statsRefMeta,
  type MetaEntry,
  statsRemoveRoot,
  statsRoots,
  statsScan,
  statsScanStatus,
  statsScanCancel,
  type Overview,
  type RootInfo,
  type ScanProgress,
  type ScanReport,
  statsErrorText,
} from "./statsApi";

type Tab = "overview" | "new" | "life" | "time" | "region";

interface Props {
  /** Open a photo in the browser: its folder and file name. */
  onOpenPhoto: (folder: string, fileName: string) => void;
  onClose: () => void;
  /** Tells the app whether the 新鸟种 tab is showing (the shortcut bar follows). */
  onNewTab?: (on: boolean) => void;
  /** An app dialog is open over the page. */
  blocked?: boolean;
}

function baseName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function hasNotice(r: ScanReport | null): r is ScanReport {
  return !!r && (r.busy.length > 0 || r.unreadable.length > 0 || r.offlineRoots.length > 0 || r.truncated);
}

/** The bird statistics page: library roots, scanning and the tabs. */
export function StatsPage({ onOpenPhoto, onClose, onNewTab, blocked }: Props) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Tab>("overview");
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sources, setSources] = useState<MetaEntry[] | null>(null);
  const [cacheMsg, setCacheMsg] = useState<string | null>(null);
  const [detail, setDetail] = useState<number | null>(null);
  /** Bumped whenever confirmations or scanned data change; kept tabs reload on it. */
  const [dataVersion, setDataVersion] = useState(0);
  const live = useRef(true);

  useEffect(() => {
    onNewTab?.(tab === "new" && detail === null);
    return () => onNewTab?.(false);
  }, [tab, detail, onNewTab]);

  const toggleSources = () => {
    setSourcesOpen((o) => !o);
    if (sources === null) {
      statsRefMeta()
        .then((m) => live.current && setSources(attributionEntries(m)))
        .catch((e) => live.current && setError(statsErrorText(e, t)));
    }
  };

  const clearCache = async () => {
    try {
      const freed = await statsClearThumbCache();
      if (live.current) setCacheMsg(t("stats.cache.cleared", { size: formatBytes(freed) }));
    } catch (e) {
      if (live.current) setError(statsErrorText(e, t));
    }
  };

  const refresh = useCallback(async () => {
    try {
      const [r, o] = await Promise.all([statsRoots(), statsOverview(new Date().getFullYear())]);
      if (!live.current) return;
      setRoots(r);
      setOverview(o);
      // A stale "scanning" flag must clear once the scan is over.
      const on = await statsScanStatus();
      if (live.current) setScanning(on);
    } catch (e) {
      if (live.current) setError(statsErrorText(e, t));
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void refresh();
    const un = listen<ScanProgress>("stats-scan-progress", (e) => {
      if (e.payload.phase === "done") {
        setDataVersion((v) => v + 1);
        setScanning(false);
        setProgress(null);
      } else {
        setScanning(true);
        setProgress(e.payload);
      }
    });
    void statsScanStatus().then((on) => live.current && setScanning(on)).catch(() => {});
    return () => {
      live.current = false;
      void un.then((f) => f());
    };
  }, [refresh]);

  const dataChanged = useCallback(() => {
    setDataVersion((v) => v + 1);
    void refresh();
  }, [refresh]);

  const addRoot = async () => {
    const picked = await open({ directory: true, multiple: false });
    if (typeof picked !== "string") return;
    try {
      await statsAddRoot(picked);
      setError(null);
      await refresh();
    } catch (e) {
      setError(statsErrorText(e, t));
    }
  };

  const removeRoot = async (path: string) => {
    try {
      await statsRemoveRoot(path);
      await refresh();
    } catch (e) {
      setError(statsErrorText(e, t));
    }
  };

  const scan = async () => {
    setScanning(true);
    setProgress(null);
    setReport(null);
    setError(null);
    try {
      const r = await statsScan();
      if (live.current) setReport(r);
    } catch (e) {
      if (live.current) setError(statsErrorText(e, t));
    } finally {
      if (live.current) {
        setScanning(false);
        setProgress(null);
      }
      setDataVersion((v) => v + 1);
      await refresh();
    }
  };

  const progressText = progress
    ? progress.phase === "discover"
      ? t("stats.progress.discover", { folders: progress.folders, found: progress.dbsFound })
      : t("stats.progress.import", { done: progress.dbsImported, found: progress.dbsFound })
    : t("stats.progress.starting");

  const lastScan = roots
    .map((r) => r.lastScanAt)
    .filter((s): s is string => !!s)
    .sort()
    .pop();

  const newCount = overview?.newSpecies ?? 0;
  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: t("stats.tabs.overview") },
    { id: "new", label: `${t("stats.tabs.new")} (${newCount.toLocaleString()})` },
    { id: "life", label: t("stats.tabs.life") },
    { id: "time", label: t("stats.tabs.time") },
    { id: "region", label: t("stats.tabs.region") },
  ];

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto rounded-lg bg-bg-primary p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold">{t("stats.title")}</h1>
        <div className="flex-1" />
        {cacheMsg && <span className="text-xs text-text-secondary">{cacheMsg}</span>}
        <Button size="sm" variant="ghost" icon={Trash2} onClick={() => void clearCache()}>
          {t("stats.cache.clear")}
        </Button>
        <IconButton icon={X} label={t("stats.close")} onClick={onClose} />
      </div>

      <section className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{t("stats.roots")}</span>
          <Button size="sm" icon={FolderPlus} onClick={() => void addRoot()} disabled={scanning}>
            {t("stats.addRoot")}
          </Button>
          <div className="flex-1" />
          {scanning ? (
            <>
              <span className="text-sm text-text-secondary">{progressText}</span>
              <Button size="sm" icon={Square} onClick={() => void statsScanCancel()}>
                {t("stats.cancel")}
              </Button>
            </>
          ) : (
            <>
              <span className="text-sm text-text-secondary">
                {lastScan
                  ? t("stats.lastScan", { time: new Date(lastScan).toLocaleString(i18n.language) })
                  : t("stats.neverScanned")}
              </span>
              <Button size="sm" variant="primary" icon={Play} onClick={() => void scan()} disabled={roots.length === 0}>
                {t("stats.scan")}
              </Button>
            </>
          )}
        </div>
        {roots.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("stats.noRoots")}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {roots.map((r) => (
              <li key={r.path} className="flex items-center gap-2 text-sm">
                <span className={clsx("truncate", !r.online && "text-text-secondary")} title={r.path}>
                  {baseName(r.path)}
                </span>
                <span className="truncate text-xs text-text-secondary">{r.path}</span>
                {!r.online && <span className="shrink-0 text-xs text-reject">{t("stats.offline")}</span>}
                <div className="flex-1" />
                <IconButton
                  icon={X}
                  size="sm"
                  label={t("stats.removeRoot")}
                  disabled={scanning}
                  onClick={() => void removeRoot(r.path)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {report && !scanning && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-pick/15 px-3 py-2 text-sm">
          <CheckCircle2 size={ICON.md} className="shrink-0 text-pick" />
          <span className="font-medium">
            {report.newSpeciesAdded > 0
              ? t("stats.report.found", { count: report.newSpeciesAdded })
              : t("stats.report.nothingNew")}
          </span>
          {report.filesMissing > 0 && (
            <span className="text-text-secondary">{t("stats.report.filesMissing", { count: report.filesMissing })}</span>
          )}
          {report.newSpeciesAdded > 0 && tab !== "new" && (
            <Button
              size="sm"
              variant="primary"
              icon={ArrowRight}
              onClick={() => {
                setDetail(null);
                setTab("new");
              }}
            >
              {t("stats.report.goConfirm")}
            </Button>
          )}
          <IconButton
            className="ml-auto"
            icon={X}
            size="sm"
            label={t("stats.close")}
            onClick={() => setReport(null)}
          />
        </div>
      )}
      {hasNotice(report) && (
        <ErrorBanner compact onDismiss={() => setReport(null)} copyText={[...report.busy, ...report.unreadable, ...report.offlineRoots].join("\n")}>
          <ul className="flex flex-col gap-0.5">
            {report.busy.length > 0 && <li>{t("stats.report.busy", { count: report.busy.length })}: {report.busy.join(", ")}</li>}
            {report.unreadable.length > 0 && (
              <li>{t("stats.report.unreadable", { count: report.unreadable.length })}: {report.unreadable.join(", ")}</li>
            )}
            {report.offlineRoots.length > 0 && (
              <li>{t("stats.report.offline", { count: report.offlineRoots.length })}: {report.offlineRoots.join(", ")}</li>
            )}
            {report.truncated && <li>{t("stats.report.truncated")}</li>}
          </ul>
        </ErrorBanner>
      )}

      <SegmentedControl
        className="w-full max-w-2xl"
        value={tab}
        onChange={(v) => {
          setDetail(null);
          setTab(v);
        }}
        options={tabs}
      />

      {/* 图鉴和新鸟种在自己里面滚动，要固定高度；其他页随内容变高，由整页滚动。
          Life list and new species scroll inside a fixed height; the other tabs grow with
          their content and the page scrolls, so nothing lands on top of them. */}
      <div className={detail === null && (tab === "life" || tab === "new") ? "min-h-[24rem] flex-1" : "flex-[1_0_auto]"}>
        {detail !== null && (
          <SpeciesDetail
            key={detail}
            classId={detail}
            onBack={() => setDetail(null)}
            onOpenPhoto={onOpenPhoto}
            onChanged={dataChanged}
            blocked={blocked}
          />
        )}
        {/* The tab stays mounted (hidden) behind the detail, so its state and scroll survive. */}
        <div className={detail !== null ? "hidden" : "h-full"}>
          {tab === "overview" && (
            <OverviewView overview={overview} onSpecies={setDetail} onNewSpecies={() => setTab("new")} active={detail === null} />
          )}
          {tab === "new" && detail === null && (
            <NewSpeciesTab onChanged={dataChanged} blocked={blocked} dataVersion={dataVersion} />
          )}
          {tab === "life" && <LifeList onSpecies={setDetail} active={detail === null} dataVersion={dataVersion} />}
          {tab === "time" && <TimeStats onSpecies={setDetail} active={detail === null} dataVersion={dataVersion} />}
          {tab === "region" && <RegionStats onSpecies={setDetail} active={detail === null} dataVersion={dataVersion} />}
        </div>
      </div>
      <div className="flex flex-col gap-1 pt-1">
        <button
          type="button"
          onClick={toggleSources}
          className="self-start text-xs text-text-secondary underline-offset-2 hover:underline"
        >
          {t("stats.sources.link")}
        </button>
        {sourcesOpen && (
          <div className="rounded-lg bg-bg-secondary p-3 text-xs text-text-secondary">
            <p className="mb-1 font-medium text-text-primary">{t("stats.sources.title")}</p>
            {sources === null ? (
              <p>{t("stats.loading")}</p>
            ) : sources.length === 0 ? (
              <p>{t("stats.sources.none")}</p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {sources.map((m) => (
                  <li key={m.key}>{m.value}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
