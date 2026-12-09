import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { FolderPlus, Play, Square, X } from "lucide-react";
import clsx from "clsx";
import { Button, ErrorBanner, IconButton, SegmentedControl } from "../ui";
import { Overview as OverviewView } from "./Overview";
import { PendingTab } from "./PendingTab";
import { LifeList } from "./LifeList";
import { TimeStats } from "./TimeStats";
import { RegionStats } from "./RegionStats";
import { SpeciesDetail } from "./SpeciesDetail";
import {
  statsAddRoot,
  statsOverview,
  statsRemoveRoot,
  statsRoots,
  statsScan,
  statsScanStatus,
  statsScanCancel,
  type Overview,
  type RootInfo,
  type ScanProgress,
  type ScanReport,
} from "./statsApi";

type Tab = "overview" | "pending" | "life" | "time" | "region";

interface Props {
  /** Open a photo in the browser: its folder and file name. */
  onOpenPhoto: (folder: string, fileName: string) => void;
  onClose: () => void;
  /** Tells the app whether the pending queue is showing (the shortcut bar follows). */
  onPendingTab?: (on: boolean) => void;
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
export function StatsPage({ onOpenPhoto, onClose, onPendingTab, blocked }: Props) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Tab>("overview");
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queueKeys, setQueueKeys] = useState(true);
  const [detail, setDetail] = useState<number | null>(null);
  /** Bumped whenever confirmations or scanned data change; kept tabs reload on it. */
  const [dataVersion, setDataVersion] = useState(0);
  const live = useRef(true);

  useEffect(() => {
    onPendingTab?.(tab === "pending" && queueKeys && detail === null);
    return () => onPendingTab?.(false);
  }, [tab, queueKeys, detail, onPendingTab]);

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
      if (live.current) setError(String(e));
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
      setError(String(e));
    }
  };

  const removeRoot = async (path: string) => {
    try {
      await statsRemoveRoot(path);
      await refresh();
    } catch (e) {
      setError(String(e));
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
      if (live.current) setError(String(e) === "busy" ? t("stats.busy") : String(e));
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

  const pending = overview?.pending ?? 0;
  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: t("stats.tabs.overview") },
    { id: "pending", label: `${t("stats.tabs.pending")} (${pending.toLocaleString()})` },
    { id: "life", label: t("stats.tabs.life") },
    { id: "time", label: t("stats.tabs.time") },
    { id: "region", label: t("stats.tabs.region") },
  ];

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto rounded-lg bg-bg-primary p-4">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold">{t("stats.title")}</h1>
        <div className="flex-1" />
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

      <div className="min-h-0 flex-1">
        {detail !== null && (
          <SpeciesDetail
            key={detail}
            classId={detail}
            onBack={() => setDetail(null)}
            onOpenPhoto={onOpenPhoto}
            onReset={dataChanged}
            blocked={blocked}
          />
        )}
        {/* The tab stays mounted (hidden) behind the detail, so its state and scroll survive. */}
        <div className={detail !== null ? "hidden" : "h-full"}>
          {tab === "overview" && (
            <OverviewView overview={overview} onSpecies={setDetail} onPending={() => setTab("pending")} active={detail === null} />
          )}
          {tab === "pending" && detail === null && (
            <PendingTab onChanged={dataChanged} blocked={blocked} onKeysActive={setQueueKeys} />
          )}
          {tab === "life" && <LifeList onSpecies={setDetail} active={detail === null} dataVersion={dataVersion} />}
          {tab === "time" && <TimeStats onSpecies={setDetail} active={detail === null} dataVersion={dataVersion} />}
          {tab === "region" && <RegionStats onSpecies={setDetail} active={detail === null} dataVersion={dataVersion} />}
        </div>
      </div>
    </div>
  );
}
