import { errorText } from "./errorText";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { save } from "@tauri-apps/plugin-dialog";
import { CheckCircle2, Download, ExternalLink, FolderOpen } from "lucide-react";
import {
  openDefault,
  reveal,
  superpickyCountries,
  superpickyExport,
  type EngineCountry,
  type EngineCountryList,
} from "./api";
import { ebirdFileName, reportFileName } from "./exportNames";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { IS_WINDOWS } from "./platform";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ErrorBanner, ICON, Switch } from "./ui";

const inputCls =
  "h-8 w-full rounded-md border border-border-color bg-bg-primary px-2.5 text-xs text-text-primary outline-none focus:border-accent disabled:opacity-50";

/**
 * 取路径最后一段作为文件夹名（同时识别 "/" 与 "\"）。
 * Extract the last path segment as the folder name (handles both "/" and "\").
 *
 * @param dir - 完整文件夹路径 / Full folder path.
 * @returns 文件夹名 / Folder base name.
 */
function folderBaseName(dir: string): string {
  const parts = dir.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : dir;
}

/**
 * 拼接保存对话框的默认路径，保留原目录使用的分隔符风格。
 * Join a directory and filename for the save dialog, preserving the directory's separator style.
 *
 * @param dir - 目标目录 / Target directory.
 * @param fileName - 默认文件名 / Default filename.
 * @returns 拼接后的默认路径 / Joined default path.
 */
function joinDefaultPath(dir: string, fileName: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  const trimmed = dir.replace(/[\\/]+$/, "");
  return trimmed ? `${trimmed}${sep}${fileName}` : fileName;
}

/**
 * 整理国家下拉选项：保留常用列表，其余国家去掉与常用重复的项并按名称排序。
 * Prepare country dropdown lists: keep the shortlist and sort the remaining countries by name without duplicates.
 *
 * @param list - 引擎返回的国家列表 / Country list returned by the engine.
 * @returns 去重后的常用与其余国家 / Deduplicated shortlist and remaining countries.
 */
function partitionCountries(list: EngineCountryList | null): {
  shortlist: EngineCountry[];
  rest: EngineCountry[];
} {
  if (!list) return { shortlist: [], rest: [] };
  const seen = new Set(list.shortlist.map((c) => c.code));
  const rest = list.countries
    .filter((c) => !seen.has(c.code))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { shortlist: list.shortlist, rest };
}

/**
 * 导出 HTML 报告对话框：可自定义报告标题与是否嵌入照片预览，导出后支持定位与打开。
 * HTML report export dialog: lets the user set the title and text-only mode, then reveal or open the saved file.
 */
export function ReportExportDialog({ dir, onClose }: { dir: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const folderName = useMemo(() => folderBaseName(dir), [dir]);
  const [title, setTitle] = useState(folderName);
  const [textOnly, setTextOnly] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTitle(folderName);
    setSavedPath(null);
    setError(null);
  }, [dir, folderName]);

  const handleExport = async (): Promise<void> => {
    const zh = i18n.language.startsWith("zh");
    const defaultPath = joinDefaultPath(dir, reportFileName(folderName, zh));
    const output = await save({
      defaultPath,
      filters: [{ name: "HTML", extensions: ["html"] }],
    });
    if (!output) return;
    setExporting(true);
    setError(null);
    setSavedPath(null);
    try {
      await superpickyExport(
        "report",
        dir,
        output,
        { title: title.trim() || null, textOnly, force: true },
        getSuperPickyConfig(i18n.language),
      );
      setSavedPath(output);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <DialogShell title={t("export.reportTitle")} onClose={onClose} widthClass={DIALOG_WIDTH.form}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-text-secondary" htmlFor="export-report-title">
            {t("export.reportTitleField")}
          </label>
          <input
            id="export-report-title"
            type="text"
            className={inputCls}
            value={title}
            disabled={exporting}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <Switch
          checked={textOnly}
          onChange={setTextOnly}
          disabled={exporting}
          label={t("export.reportTextOnly")}
        />

        {error && <ErrorBanner compact message={error} />}

        {savedPath && (
          <div className="flex flex-col gap-2 rounded-md border border-success/35 bg-success/10 p-2.5 text-xs">
            <div className="flex items-start gap-1.5 text-success">
              <CheckCircle2 size={ICON.sm} className="mt-0.5 shrink-0" />
              <span className="break-all">{t("export.savedTo", { path: savedPath })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void reveal(savedPath)}>
                {IS_WINDOWS ? t("export.revealWin") : t("export.revealMac")}
              </Button>
              <Button size="sm" variant="primary" icon={ExternalLink} onClick={() => void openDefault(savedPath)}>
                {t("export.open")}
              </Button>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("batches.close")}
          </Button>
          <Button variant="primary" icon={Download} disabled={exporting} onClick={() => void handleExport()}>
            {exporting ? t("export.exporting") : t("export.exportBtn")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}

/**
 * 导出 eBird CSV 清单对话框：地点必填、国家可选、GPS 默认关闭，导出后仅提供定位文件。
 * eBird CSV export dialog: required location, optional country, GPS off by default, reveal-only on success.
 */
export function EbirdExportDialog({ dir, onClose }: { dir: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const folderName = useMemo(() => folderBaseName(dir), [dir]);
  const [location, setLocation] = useState("");
  const [country, setCountry] = useState("");
  const [includeGps, setIncludeGps] = useState(false);
  const [countryList, setCountryList] = useState<EngineCountryList | null>(null);
  const [exporting, setExporting] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void superpickyCountries(getSuperPickyConfig(i18n.language))
      .then((res) => {
        if (!cancelled) setCountryList(res);
      })
      .catch(() => {
        if (!cancelled) setCountryList(null);
      });
    return () => {
      cancelled = true;
    };
  }, [i18n.language]);

  const { shortlist, rest } = useMemo(() => partitionCountries(countryList), [countryList]);
  const canExport = !exporting && location.trim().length > 0;

  const handleExport = async (): Promise<void> => {
    const trimmedLocation = location.trim();
    if (!trimmedLocation) return;
    const defaultPath = joinDefaultPath(dir, ebirdFileName(folderName));
    const output = await save({
      defaultPath,
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (!output) return;
    setExporting(true);
    setError(null);
    setSavedPath(null);
    try {
      await superpickyExport(
        "ebird",
        dir,
        output,
        {
          location: trimmedLocation,
          country: country || null,
          includeGps,
          force: true,
        },
        getSuperPickyConfig(i18n.language),
      );
      setSavedPath(output);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <DialogShell title={t("export.ebirdTitle")} onClose={onClose} widthClass={DIALOG_WIDTH.form}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-text-secondary" htmlFor="export-ebird-location">
            {t("export.ebirdLocation")}
          </label>
          <input
            id="export-ebird-location"
            type="text"
            className={inputCls}
            value={location}
            disabled={exporting}
            placeholder={t("export.ebirdLocationPlaceholder")}
            onChange={(e) => setLocation(e.target.value.replace(/[\r\n]/g, ""))}
          />
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs text-text-secondary" htmlFor="export-ebird-country">
            {t("export.ebirdCountry")}
          </label>
          <select
            id="export-ebird-country"
            className={inputCls}
            value={country}
            disabled={exporting}
            onChange={(e) => setCountry(e.target.value)}
          >
            <option value="">{t("export.ebirdCountryNone")}</option>
            {shortlist.length > 0 && (
              <optgroup label={t("engineSettings.commonCountries")}>
                {shortlist.map((c) => (
                  <option key={`s-${c.code}`} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
            {rest.length > 0 && (
              <optgroup label={t("engineSettings.allCountries")}>
                {rest.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <Switch
            checked={includeGps}
            onChange={setIncludeGps}
            disabled={exporting}
            label={t("export.ebirdIncludeGps")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("export.ebirdGpsWarning")}</span>
        </div>

        {error && <ErrorBanner compact message={error} />}

        {savedPath && (
          <div className="flex flex-col gap-2 rounded-md border border-success/35 bg-success/10 p-2.5 text-xs">
            <div className="flex items-start gap-1.5 text-success">
              <CheckCircle2 size={ICON.sm} className="mt-0.5 shrink-0" />
              <span className="break-all">{t("export.savedTo", { path: savedPath })}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void reveal(savedPath)}>
                {IS_WINDOWS ? t("export.revealWin") : t("export.revealMac")}
              </Button>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("batches.close")}
          </Button>
          <Button variant="primary" icon={Download} disabled={!canExport} onClick={() => void handleExport()}>
            {exporting ? t("export.exporting") : t("export.exportBtn")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
