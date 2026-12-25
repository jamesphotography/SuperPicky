/**
 * 文件夹树里的选鸟内容：右键菜单项、「已选片」「已打分」标记。
 * The culling parts of the folder tree: context-menu entries and the "culled" / "scored" badges.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Download, FileText, Sparkles } from "lucide-react";
import { superpickyFolderStatus, type ExportKind, type FolderNode } from "../api";
import { useSettings } from "../settings";
import { isPathUnderRunningSuperPicky } from "../superpickyRunner";
import { ICON, MenuButton } from "../ui";

export interface CullingFolderMenuProps {
  /** 右键点的文件夹 / The folder the menu was opened on. */
  dir: string;
  onClose: () => void;
  onRunSuperPicky?: (path: string) => void;
  onRunAesthetics?: (path: string) => void;
  spRunningDir?: string | null;
  canExportReport?: boolean;
  canExportEbird?: boolean;
  onExport?: (kind: ExportKind, dir: string) => void;
}

/** 选片、导出报告、导出 eBird、美学打分 / Cull, export a report, export to eBird, score aesthetics. */
export function CullingFolderMenu({
  dir,
  onClose,
  onRunSuperPicky,
  onRunAesthetics,
  spRunningDir = null,
  canExportReport = false,
  canExportEbird = false,
  onExport,
}: CullingFolderMenuProps) {
  const { t } = useTranslation();
  const settings = useSettings();
  const showReport = settings.labReportExport && canExportReport;
  const showEbird = settings.labEbirdExport && canExportEbird;
  const exportEnabled = Boolean(onExport) && (showReport || showEbird);

  // 该文件夹是否直接含 .superpicky/report.db（查询中为 false，不显示导出项）。
  // Whether the folder directly holds .superpicky/report.db (false while probing).
  const [hasReportDb, setHasReportDb] = useState(false);
  useEffect(() => {
    setHasReportDb(false);
    if (!exportEnabled) return;
    let stale = false;
    void superpickyFolderStatus(dir)
      .then((st) => {
        if (!stale) setHasReportDb(st.hasReportDb);
      })
      .catch(() => {
        if (!stale) setHasReportDb(false);
      });
    return () => {
      stale = true;
    };
  }, [dir, exportEnabled]);

  const busy = isPathUnderRunningSuperPicky(dir, spRunningDir);
  /** 先关菜单再执行 / Closes the menu, then runs the action. */
  const pick = (action: (path: string) => void) => () => {
    onClose();
    action(dir);
  };

  return (
    <>
      {onRunSuperPicky && (
        <MenuButton icon={Sparkles} label={t("spRun.folderMenu")} onClick={pick(onRunSuperPicky)} />
      )}
      {onExport && hasReportDb && showReport && (
        <MenuButton
          icon={FileText}
          label={t("spRun.exportReport")}
          disabled={busy}
          title={busy ? t("export.exportBusy") : undefined}
          onClick={pick((path) => onExport("report", path))}
        />
      )}
      {onExport && hasReportDb && showEbird && (
        <MenuButton
          icon={Download}
          label={t("spRun.exportEbird")}
          disabled={busy}
          title={busy ? t("export.exportBusy") : undefined}
          onClick={pick((path) => onExport("ebird", path))}
        />
      )}
      {onRunAesthetics && (
        <MenuButton icon={Sparkles} label={t("aesthetics.folderMenu")} onClick={pick(onRunAesthetics)} />
      )}
    </>
  );
}

/** 文件夹名后面的「已选片」「已打分」标记 / Marks after a folder's name: culled, scored. */
export function CullingFolderBadges({ node, showAesthetics }: { node: FolderNode; showAesthetics: boolean }) {
  const { t } = useTranslation();
  return (
    <>
      {node.hasSuperpicky && (
        <span title={t("spRun.folderProcessedBadge")} className="inline-flex shrink-0 items-center">
          <Bird size={ICON.sm} className="text-success" aria-label={t("spRun.folderProcessedBadge")} />
        </span>
      )}
      {showAesthetics && node.aestheticsStatus && (
        <span
          title={node.aestheticsStatus === "done" ? t("aesthetics.badgeDone") : t("aesthetics.badgePartial")}
          className="inline-flex shrink-0 items-center"
        >
          <Sparkles
            size={ICON.sm}
            className={node.aestheticsStatus === "done" ? "text-warning" : "text-warning/50"}
            aria-label={node.aestheticsStatus === "done" ? t("aesthetics.badgeDone") : t("aesthetics.badgePartial")}
          />
        </span>
      )}
    </>
  );
}
