import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as pickDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import {
  CheckCircle2,
  Compass,
  FolderOpen,
  ImagePlus,
  Images,
  RefreshCw,
  Settings2,
  TreePine,
  X,
} from "lucide-react";
import { getSuperPickyConfig } from "../superpickyRunner";
import { Button, ErrorBanner, IconButton, SegmentedControl, ICON } from "../ui";
import {
  atlasErrorText,
  atlasGetConfig,
  atlasPrepareFiles,
  atlasRegionList,
  atlasScanInbox,
  type AtlasConfig,
  type CommitResult,
  type InboxSummary,
  type IngestCandidate,
  type IngestProgress,
  type RegionInfo,
} from "./atlasApi";
import { AtlasSettingsModal } from "./AtlasSettingsModal";
import { IngestReviewModal } from "./IngestReviewModal";
import { PortfolioView } from "./PortfolioView";
import { RegionNeedsView } from "./RegionNeedsView";
import { SpeciesArchiveDetail } from "./SpeciesArchiveDetail";
import { TreeOfLifeView } from "./TreeOfLifeView";

type Tab = "portfolio" | "tree" | "needs";

interface Props {
  onOpenPhoto?: (folder: string, fileName: string) => void;
  onClose: () => void;
}

export function AtlasPage({ onOpenPhoto, onClose }: Props) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>("portfolio");
  const [config, setConfig] = useState<AtlasConfig | null>(null);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [inbox, setInbox] = useState<InboxSummary | null>(null);
  const [detailClassId, setDetailClassId] = useState<number | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState<IngestProgress | null>(null);
  const [reviewCandidates, setReviewCandidates] = useState<IngestCandidate[] | null>(null);
  const [reviewDupes, setReviewDupes] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dataVersion, setDataVersion] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const [cfg, reg, sum] = await Promise.all([atlasGetConfig(), atlasRegionList(), atlasScanInbox()]);
      setConfig(cfg);
      setRegions(reg);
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

  const startIngest = async (paths: string[]) => {
    if (paths.length === 0) return;
    if (!config?.archiveRoot) {
      setSettingsOpen(true);
      return;
    }
    setPreparing(true);
    setProgress(null);
    setError(null);
    try {
      const res = await atlasPrepareFiles(paths, true, getSuperPickyConfig());
      if (res.candidates.length === 0) {
        setNotice(t("atlas.ingest.allDuplicates", { count: res.skippedDuplicates }));
        void refresh();
      } else {
        setReviewCandidates(res.candidates);
        setReviewDupes(res.skippedDuplicates);
      }
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setPreparing(false);
      setProgress(null);
    }
  };

  const importFiles = async () => {
    const picked = await pickDialog({
      multiple: true,
      filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "tif", "tiff", "heic", "heif"] }],
    });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    await startIngest(paths);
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
      setError(res.errors.join("\n"));
    }
  };

  const needsSetup = config !== null && !config.archiveRoot;

  return (
    <div
      className={
        detailClassId === null && (tab === "tree" || tab === "needs")
          ? "flex h-full flex-col gap-3 overflow-hidden rounded-lg bg-bg-primary p-4"
          : "flex h-full flex-col gap-3 overflow-y-auto rounded-lg bg-bg-primary p-4"
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold text-text-primary">{t("atlas.title")}</h1>
        <SegmentedControl<Tab>
          value={tab}
          onChange={(v) => {
            setDetailClassId(null);
            setTab(v);
          }}
          options={[
            { id: "portfolio", label: t("atlas.tabs.portfolio"), icon: Images },
            { id: "tree", label: t("atlas.tabs.tree"), icon: TreePine },
            { id: "needs", label: t("atlas.tabs.needs"), icon: Compass },
          ]}
        />
        <div className="flex-1" />
        <Button size="sm" variant="secondary" icon={ImagePlus} disabled={preparing} onClick={() => void importFiles()}>
          {t("atlas.importBtn")}
        </Button>
        <IconButton icon={RefreshCw} label={t("atlas.refreshInbox")} disabled={preparing} onClick={() => void refresh()} />
        <IconButton icon={Settings2} label={t("atlas.settings.title")} onClick={() => setSettingsOpen(true)} />
        <IconButton icon={X} label={t("atlas.close")} onClick={onClose} />
      </div>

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
        <div className="rounded-lg bg-bg-secondary px-3.5 py-2.5 text-sm text-text-secondary">
          {progress && progress.total > 0
            ? t("atlas.ingest.preparingProgress", {
                done: progress.done,
                total: progress.total,
                file: progress.current,
              })
            : t("atlas.ingest.preparing")}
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
            onSpecies={setDetailClassId}
          />
        ) : tab === "portfolio" ? (
          <PortfolioView
            dataVersion={dataVersion}
            regions={regions}
            onSpecies={setDetailClassId}
            onChanged={() => {
              setDataVersion((v) => v + 1);
              void refresh();
            }}
          />
        ) : tab === "tree" ? (
          <TreeOfLifeView dataVersion={dataVersion} onSpecies={setDetailClassId} />
        ) : (
          <RegionNeedsView
            dataVersion={dataVersion}
            regions={regions}
            initialRegion={config?.lastRegion ?? null}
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

      <IngestReviewModal
        open={reviewCandidates !== null}
        candidates={reviewCandidates ?? []}
        skippedDuplicates={reviewDupes}
        ingestMode={config?.ingestMode ?? "copy"}
        regions={regions}
        onCommitted={handleCommitted}
        onClose={() => setReviewCandidates(null)}
      />
    </div>
  );
}
