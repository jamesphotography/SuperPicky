import { errorText } from "./errorText";
import { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import {
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  Focus,
  FolderOpen,
  ImageDown,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Type,
  X,
} from "lucide-react";
import clsx from "clsx";
import { AnimationButton, BirdCropOption, ShareButtons, useBirdCrops } from "@culling";
import {
  fileInfo,
  listSystemFonts,
  onQuickExportProgress,
  previewUrl,
  quickExportCancel,
  quickExportStart,
  renameReadTokens,
  setPreviewWanted,
  reveal,
  type Entry,
  type ExportConflictMode,
  type ExportMetadataMode,
  type FileInfo,
  type QuickExportProgress,
  type QuickExportReport,
  type SuperPickyRecord,
  type WatermarkPosition,
  type WatermarkStampPayload,
} from "./api";
import {
  WATERMARK_TOKENS,
  deleteWatermarkPreset,
  hasPerPhotoTokens,
  loadQuickExportPrefs,
  newWatermarkPreset,
  renderWatermarkStamp,
  resolveTargetLongEdge,
  resolveWatermarkText,
  saveQuickExportPrefs,
  saveWatermarkPreset,
  useWatermarkPresets,
  watermarkFontFamily,
  type QuickExportPrefs,
  type WatermarkContext,
  type WatermarkFont,
  type WatermarkPreset,
} from "./export/watermarks";
import {
  ASPECT_RATIO_PRESETS,
  IDENTITY_CROP,
  MAX_STRAIGHTEN_DEG,
  clampStraightenDeg,
  croppedDimensions,
  fitRectToAspect,
  inscribedScale,
  isIdentityCrop,
  resolveAspectRatio,
  type AspectRatioId,
  type CropSpec,
} from "./export/cropMath";
import { cropFor, cropsToExport, dropResets } from "./export/birdCrop";
import { CropOverlay } from "./export/CropOverlay";
import { isCollectionRoot } from "./collections";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { useEscape } from "./metadata/shared";
import { useFocusPoint } from "./focus";
import { previewLine, straightenFocus } from "./export/focusPreview";
import { ExportFocusOverlay } from "./export/ExportFocusOverlay";
import { Button, ICON } from "./ui";

const FIELD_CLS =
  "rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none";

const NINE_GRID: WatermarkPosition[] = [
  "topLeft",
  "topCenter",
  "topRight",
  "midLeft",
  "center",
  "midRight",
  "bottomLeft",
  "bottomCenter",
  "bottomRight",
];

const SIZE_PRESETS: { id: QuickExportPrefs["sizePreset"]; labelKey?: string; label?: string }[] = [
  { id: "original", labelKey: "quickExport.sizeOriginal" },
  { id: "3840", label: "4K (3840)" },
  { id: "2560", label: "2560px" },
  { id: "2048", labelKey: "quickExport.size2048" },
  { id: "1440", labelKey: "quickExport.size1440" },
  { id: "1080", labelKey: "quickExport.size1080" },
  { id: "custom", labelKey: "quickExport.sizeCustom" },
];

export interface QuickExportDialogProps {
  generation: number;
  folderRoot: string;
  indices: number[];
  entries: Entry[];
  spRecords: (SuperPickyRecord | null)[] | null;
  onClose: () => void;
}

export function QuickExportDialog({
  generation,
  folderRoot,
  indices,
  entries,
  spRecords,
  onClose,
}: QuickExportDialogProps) {
  const { t } = useTranslation();
  const presets = useWatermarkPresets();
  const [prefs, setPrefs] = useState<QuickExportPrefs>(loadQuickExportPrefs);
  const [editingWm, setEditingWm] = useState(false);

  const [previewPos, setPreviewPos] = useState(0);
  const [crops, setCrops] = useState<Record<number, CropSpec>>({});
  const [cropOpen, setCropOpen] = useState(false);
  const [aspectId, setAspectId] = useState<AspectRatioId>("original");
  const [aspectFlipped, setAspectFlipped] = useState(false);
  const [straightening, setStraightening] = useState(false);

  const [sampleInfo, setSampleInfo] = useState<FileInfo | null>(null);
  const [sampleNatural, setSampleNatural] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fontDropdownOpen, setFontDropdownOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<QuickExportProgress | null>(null);
  const [report, setReport] = useState<QuickExportReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const wmTextRef = useRef<HTMLTextAreaElement>(null);
  const previewImgRef = useRef<HTMLImageElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const [previewBox, setPreviewBox] = useState({ w: 0, h: 0 });
  const [leftPct, setLeftPct] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("bv.quickExportSplit"));
      if (Number.isFinite(saved) && saved >= 24 && saved <= 58) return saved;
    } catch {
      // ignore
    }
    return 36;
  });
  const splitDragRef = useRef<{ pointerId: number; startX: number; startPct: number; totalW: number } | null>(null);

  // 动图或分享窗口盖在上面时，Esc 只关它 / while another dialog is on top, Escape closes only that
  const [coveredBy, setCoveredBy] = useState(false);
  useEscape(() => {
    if (!running) onClose();
  }, !coveredBy);

  useEffect(() => {
    saveQuickExportPrefs(prefs);
  }, [prefs]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void onQuickExportProgress((p) => setProgress(p)).then((u) => {
      unlisten = u;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const activeWatermark: WatermarkPreset | null = useMemo(() => {
    if (!prefs.watermarkEnabled) return null;
    return presets.find((p) => p.id === prefs.watermarkId) ?? presets[0] ?? null;
  }, [prefs.watermarkEnabled, prefs.watermarkId, presets]);

  const photoIndices = useMemo(
    () => indices.filter((i) => !entries[i]?.isVideo),
    [indices, entries],
  );
  // 预览服务只解码声明过的照片，不先声明，网格里多选来的会是坏图
  // The preview server only decodes declared photos; undeclared ones picked in the grid would show broken.
  const [declared, setDeclared] = useState(false);
  useEffect(() => {
    let alive = true;
    void setPreviewWanted(generation, photoIndices)
      .catch(() => {})
      .then(() => alive && setDeclared(true));
    return () => {
      alive = false;
    };
  }, [generation, photoIndices]);
  const safePreviewPos = Math.min(previewPos, Math.max(0, photoIndices.length - 1));
  const sampleIdx = photoIndices[safePreviewPos] ?? null;
  const skippedVideos = indices.length - photoIndices.length;

  const birds = useBirdCrops({ generation, photoIndices, spRecords, onError: setError });
  const currentCrop: CropSpec = sampleIdx !== null ? cropFor(sampleIdx, crops, birds.crops) : IDENTITY_CROP;
  const currentCropped = !isIdentityCrop(currentCrop);
  const photoW = sampleInfo?.width ?? sampleNatural.w;
  const photoH = sampleInfo?.height ?? sampleNatural.h;
  const lockedAspect = useMemo(
    () => resolveAspectRatio(aspectId, photoW || 3, photoH || 2, aspectFlipped),
    [aspectId, photoW, photoH, aspectFlipped],
  );
  const croppedPx = useMemo(
    () => croppedDimensions(photoW, photoH, currentCrop),
    [photoW, photoH, currentCrop],
  );
  const exportPx = useMemo(() => {
    const targetLong = resolveTargetLongEdge(prefs);
    const cw = croppedPx.w;
    const ch = croppedPx.h;
    if (cw <= 0 || ch <= 0) return { w: 0, h: 0 };
    const long = Math.max(cw, ch);
    if (!targetLong || long <= targetLong) return { w: cw, h: ch };
    const s = targetLong / long;
    return { w: Math.max(1, Math.round(cw * s)), h: Math.max(1, Math.round(ch * s)) };
  }, [croppedPx, prefs]);

  const setCurrentCrop = (next: CropSpec) => {
    if (sampleIdx === null) return;
    // A reset is kept too: it means "this one whole", also while bird crops are on.
    setCrops((prev) => ({ ...prev, [sampleIdx]: next }));
  };

  const toggleBirdCrop = () => {
    if (!birds.on) setCrops(dropResets);
    birds.toggle();
  };

  const applyAspectPreset = (id: AspectRatioId, flipped: boolean) => {
    setAspectId(id);
    setAspectFlipped(flipped);
    setCropOpen(true);
    const ratio = resolveAspectRatio(id, photoW || 3, photoH || 2, flipped);
    if (ratio !== null) {
      setCurrentCrop(fitRectToAspect(currentCrop, ratio, photoW || 3, photoH || 2));
    }
  };

  // Load installed system fonts once when watermark editor is opened
  useEffect(() => {
    if (!editingWm || systemFonts.length > 0) return;
    let alive = true;
    void listSystemFonts()
      .then((list) => {
        if (alive) setSystemFonts(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [editingWm, systemFonts.length]);

  const fontMatches = useMemo(() => {
    const q = (activeWatermark?.customFont ?? "").trim().toLowerCase();
    if (q.length < 2) return [];
    const exactOrPrefix: string[] = [];
    const contains: string[] = [];
    for (const f of systemFonts) {
      const fl = f.toLowerCase();
      if (fl === q) continue; // already exact match
      if (fl.startsWith(q)) exactOrPrefix.push(f);
      else if (fl.includes(q)) contains.push(f);
    }
    return [...exactOrPrefix, ...contains].slice(0, 12);
  }, [activeWatermark?.customFont, systemFonts]);

  // Read EXIF of the first selected photo so live watermark preview resolves real EXIF tokens
  useEffect(() => {
    if (sampleIdx === null) {
      setSampleInfo(null);
      return;
    }
    let alive = true;
    void fileInfo(generation, sampleIdx)
      .then((info) => {
        if (alive) setSampleInfo(info);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [generation, sampleIdx]);

  useEffect(() => {
    const el = previewImgRef.current;
    if (!el) return;
    const update = () => setPreviewBox({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sampleIdx]);

  // 预览里的对焦框与看图界面同一套数据，画法同导出结果 / the viewer's data, drawn like the export
  const previewFocus = useFocusPoint(generation, sampleIdx, prefs.focusBox);

  const focusLong = Math.max(previewBox.w * currentCrop.w, previewBox.h * currentCrop.h);

  const sampleContext = useMemo<WatermarkContext>(() => {
    if (sampleIdx === null) return {};
    const entry = entries[sampleIdx];
    const rel = entry?.rel ?? "";
    const fileName = rel.slice(rel.lastIndexOf("/") + 1);
    const stem = fileName.includes(".") ? fileName.slice(0, fileName.lastIndexOf(".")) : fileName;
    const sp = spRecords?.[sampleIdx] ?? null;
    const camera = [
      sampleInfo?.make && !sampleInfo.model?.startsWith(sampleInfo.make.split(" ")[0])
        ? sampleInfo.make.split(" ")[0]
        : null,
      sampleInfo?.model,
    ]
      .filter(Boolean)
      .join(" ");
    return {
      taken: sampleInfo?.taken,
      camera: camera || null,
      lens: sampleInfo?.lens,
      focalLength: sampleInfo?.focalLength,
      exposure: sampleInfo?.exposure,
      fNumber: sampleInfo?.fNumber,
      iso: sampleInfo?.iso,
      species: sp?.speciesCn ?? sp?.speciesEn ?? null,
      speciesEn: sp?.speciesEn ?? null,
      name: stem,
    };
  }, [sampleIdx, entries, spRecords, sampleInfo]);

  const updateActiveWm = (patch: Partial<WatermarkPreset>) => {
    if (!activeWatermark) return;
    saveWatermarkPreset({ ...activeWatermark, ...patch });
  };

  const insertWmToken = (tok: string) => {
    if (!activeWatermark) return;
    const el = wmTextRef.current;
    if (!el) {
      updateActiveWm({ text: activeWatermark.text + tok });
      return;
    }
    const start = el.selectionStart ?? activeWatermark.text.length;
    const end = el.selectionEnd ?? activeWatermark.text.length;
    const next = activeWatermark.text.slice(0, start) + tok + activeWatermark.text.slice(end);
    updateActiveWm({ text: next });
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + tok.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleCreateWm = () => {
    const created = newWatermarkPreset(
      t("quickExport.wmNewName", { n: presets.length + 1 }),
    );
    saveWatermarkPreset(created);
    setPrefs((p) => ({ ...p, watermarkEnabled: true, watermarkId: created.id }));
    setEditingWm(true);
  };

  const handleDeleteWm = () => {
    if (!activeWatermark || presets.length <= 1) return;
    const rest = presets.filter((p) => p.id !== activeWatermark.id);
    deleteWatermarkPreset(activeWatermark.id);
    setPrefs((p) => ({ ...p, watermarkId: rest[0]?.id ?? "" }));
    setEditingWm(false);
  };

  const defaultBaseDir = useMemo(() => {
    if (!isCollectionRoot(folderRoot)) return folderRoot;
    const first = sampleIdx !== null ? entries[sampleIdx] : photoIndices[0] !== undefined ? entries[photoIndices[0]] : null;
    const rel = first?.rel ?? "";
    const slash = Math.max(rel.lastIndexOf("/"), rel.lastIndexOf("\\"));
    return slash > 0 ? rel.slice(0, slash) : "";
  }, [folderRoot, sampleIdx, photoIndices, entries]);

  const handlePickOutputDir = async () => {
    const picked = await open({
      directory: true,
      defaultPath: prefs.customDir || defaultBaseDir || undefined,
    });
    if (typeof picked === "string" && picked) {
      setPrefs((p) => ({ ...p, useCustomDir: true, customDir: picked }));
    }
  };

  const sep = defaultBaseDir.includes("\\") ? "\\" : "/";
  const trimmedRoot =
    defaultBaseDir.endsWith("/") || defaultBaseDir.endsWith("\\")
      ? defaultBaseDir.slice(0, -1)
      : defaultBaseDir;
  const effectiveOutDir =
    prefs.useCustomDir && prefs.customDir.trim()
      ? prefs.customDir.trim()
      : trimmedRoot
        ? `${trimmedRoot}${sep}Export`
        : "Export";

  const handleExport = async () => {
    if (running || photoIndices.length === 0) return;
    setRunning(true);
    setError(null);
    setReport(null);
    setProgress({ done: 0, total: photoIndices.length, currentFile: "" });

    try {
      const targetLong = resolveTargetLongEdge(prefs);
      const baseLongEdge = targetLong ?? 3000;
      let sharedStamp: WatermarkStampPayload | null = null;
      let perItemWatermarks: Record<number, WatermarkStampPayload> | undefined;

      if (activeWatermark) {
        if (hasPerPhotoTokens(activeWatermark.text)) {
          const tokRes = await renameReadTokens(
            generation,
            photoIndices.map((i) => [i, entries[i]?.sidecars ?? []]),
          );
          perItemWatermarks = {};
          for (const item of tokRes.items) {
            const sp = spRecords?.[item.index] ?? null;
            const stamp = renderWatermarkStamp(activeWatermark, baseLongEdge, {
              taken: item.taken,
              camera: item.camera,
              lens: item.lens,
              focalLength: item.focalLength,
              exposure: item.exposure,
              fNumber: item.fNumber,
              iso: item.iso,
              species: sp?.speciesCn ?? item.xmpTitle ?? sp?.speciesEn ?? null,
              speciesEn: sp?.speciesEn ?? null,
              name: item.stem,
            });
            if (stamp) perItemWatermarks[item.index] = stamp;
          }
        } else {
          sharedStamp = renderWatermarkStamp(activeWatermark, baseLongEdge);
        }
      }

      // Waits for the bird crops; if they fail the export stops instead of quietly exporting whole photos.
      const perItemCrops = cropsToExport(photoIndices, crops, await birds.load());

      const res = await quickExportStart({
        generation,
        indices: photoIndices,
        // 写到界面上显示的那个位置；含子文件夹浏览时，留空会落到第一张照片所在的子文件夹。
        // Exactly the folder shown above: empty would mean the first photo's own subfolder.
        outputDir: effectiveOutDir === "Export" ? "" : effectiveOutDir,
        maxLongEdge: targetLong,
        quality: prefs.quality,
        metadataMode: prefs.metadataMode,
        conflictMode: prefs.conflictMode,
        watermark: sharedStamp,
        perItemWatermarks,
        perItemCrops: Object.keys(perItemCrops).length > 0 ? perItemCrops : undefined,
        focusBox: prefs.focusBox,
      });
      setReport(res);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  };

  const previewOverlayStyle = useMemo(() => {
    if (!activeWatermark || previewBox.w === 0 || previewBox.h === 0) return null;
    const text = resolveWatermarkText(activeWatermark.text, sampleContext);
    if (!text) return null;
    const effW = previewBox.w * currentCrop.w;
    const effH = previewBox.h * currentCrop.h;
    const longEdge = Math.max(effW, effH);
    const shortEdge = Math.min(effW, effH);
    const fontSize = Math.max(4, (longEdge * activeWatermark.sizePct) / 100);
    const margin = (shortEdge * activeWatermark.marginPct) / 100;

    const pos = activeWatermark.position;
    const isLeft = pos === "topLeft" || pos === "midLeft" || pos === "bottomLeft";
    const isRight = pos === "topRight" || pos === "midRight" || pos === "bottomRight";
    const isTop = pos === "topLeft" || pos === "topCenter" || pos === "topRight";
    const isBottom = pos === "bottomLeft" || pos === "bottomCenter" || pos === "bottomRight";

    const originX = isLeft ? "left" : isRight ? "right" : "center";
    const originY = isTop ? "top" : isBottom ? "bottom" : "center";
    const translate =
      !isLeft && !isRight && !isTop && !isBottom
        ? "translate(-50%, -50%)"
        : !isLeft && !isRight
          ? "translateX(-50%)"
          : !isTop && !isBottom
            ? "translateY(-50%)"
            : "";

    const style: React.CSSProperties = {
      position: "absolute",
      fontFamily: watermarkFontFamily(activeWatermark.font, activeWatermark.customFont),
      fontSize: `${fontSize}px`,
      fontWeight: activeWatermark.bold ? 700 : 500,
      fontStyle: activeWatermark.italic ? "italic" : "normal",
      letterSpacing: `${activeWatermark.letterSpacing}em`,
      opacity: activeWatermark.opacity,
      lineHeight: 1.28,
      whiteSpace: "pre",
      textAlign: isRight ? "right" : isLeft ? "left" : "center",
      textShadow: activeWatermark.shadow
        ? activeWatermark.color === "black"
          ? "0 1px 4px rgba(255,255,255,0.7)"
          : "0 1px 4px rgba(0,0,0,0.75)"
        : "none",
      left: isLeft ? `${margin}px` : isRight ? undefined : "50%",
      right: isRight ? `${margin}px` : undefined,
      top: isTop ? `${margin}px` : isBottom ? undefined : "50%",
      bottom: isBottom ? `${margin}px` : undefined,
      transformOrigin: `${originX} ${originY}`,
      transform: `${translate} scale(${activeWatermark.scaleX}, ${activeWatermark.scaleY})`.trim(),
    };
    return { text, style, color: activeWatermark.color };
  }, [activeWatermark, previewBox, sampleContext, currentCrop.w, currentCrop.h]);

  return (
      <DialogShell
        title={t("quickExport.title")}
        onClose={() => {
          if (!running) onClose();
        }}
        widthClass={DIALOG_WIDTH.panel}
        expandable
        defaultExpanded
      >
        <div className="flex min-h-0 flex-1 flex-col gap-3 text-sm text-text-primary">
        {photoIndices.length === 0 ? (
          <div className="py-16 text-center text-text-tertiary">
            {t("quickExport.noPhotos")}
          </div>
        ) : (
          <div ref={splitRef} className="flex flex-1 min-h-0 flex-col md:flex-row overflow-hidden">
            {/* Left pane: Export & Watermark configuration */}
            <div
              className="overflow-y-auto pr-2 space-y-3.5 shrink-0 md:min-w-[20rem]"
              style={{ width: `${leftPct}%` }}
            >
              {/* Size & Quality */}
              <div className="border-b border-border-color pb-4 space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold tracking-wide text-text-primary">
                    {t("quickExport.sectionSize")}
                  </span>
                  <span className="text-xs text-text-tertiary">
                    {t("quickExport.longEdgeNoUpscale")}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {SIZE_PRESETS.map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => setPrefs((p) => ({ ...p, sizePreset: sp.id }))}
                      className={clsx(
                        "rounded px-2.5 py-1 text-xs transition-colors",
                        prefs.sizePreset === sp.id
                          ? "bg-accent text-button-text font-medium"
                          : "border border-border-color bg-bg-primary/60 text-text-secondary hover:border-text-tertiary hover:text-text-primary",
                      )}
                    >
                      {sp.labelKey ? t(sp.labelKey) : sp.label}
                    </button>
                  ))}
                </div>
                {prefs.sizePreset === "custom" && (
                  <label className="flex items-center gap-2 text-xs text-text-secondary">
                    <span>{t("quickExport.customLongEdge")}</span>
                    <input
                      type="number"
                      min={256}
                      max={20000}
                      step={64}
                      value={prefs.customLongEdge}
                      onChange={(e) =>
                        setPrefs((p) => ({
                          ...p,
                          customLongEdge: Number(e.target.value) || 2048,
                        }))
                      }
                      className={clsx(FIELD_CLS, "w-28 py-1 text-xs")}
                    />
                    <span>px</span>
                  </label>
                )}
                <div className="flex items-center gap-3 pt-1">
                  <span className="shrink-0 text-xs text-text-secondary">
                    {t("quickExport.quality")}
                  </span>
                  <input
                    type="range"
                    min={60}
                    max={100}
                    value={prefs.quality}
                    onChange={(e) =>
                      setPrefs((p) => ({ ...p, quality: Number(e.target.value) }))
                    }
                    className="flex-1"
                  />
                  <span className="w-10 text-right font-mono text-xs tabular text-text-primary">
                    {prefs.quality}%
                  </span>
                </div>
              </div>

              {/* Privacy / Metadata & Output Folder */}
              <div className="border-b border-border-color pb-4 space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold tracking-wide text-text-primary">
                  <ShieldCheck size={ICON.sm} className="text-text-secondary" />
                  <span>{t("quickExport.sectionPrivacy")}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-xs text-text-tertiary">
                      {t("quickExport.metadataLabel")}
                    </span>
                    <select
                      value={prefs.metadataMode}
                      onChange={(e) =>
                        setPrefs((p) => ({
                          ...p,
                          metadataMode: e.target.value as ExportMetadataMode,
                        }))
                      }
                      className={clsx(FIELD_CLS, "w-full text-xs")}
                    >
                      <option value="keepAll">{t("quickExport.metaKeepAll")}</option>
                      <option value="stripGps">{t("quickExport.metaStripGps")}</option>
                      <option value="stripAll">{t("quickExport.metaStripAll")}</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs text-text-tertiary">
                      {t("quickExport.conflictLabel")}
                    </span>
                    <select
                      value={prefs.conflictMode}
                      onChange={(e) =>
                        setPrefs((p) => ({
                          ...p,
                          conflictMode: e.target.value as ExportConflictMode,
                        }))
                      }
                      className={clsx(FIELD_CLS, "w-full text-xs")}
                    >
                      <option value="autoSuffix">{t("batchRename.conflictAutoSuffix")}</option>
                      <option value="overwrite">{t("quickExport.conflictOverwrite")}</option>
                      <option value="skip">{t("batchRename.conflictSkip")}</option>
                    </select>
                  </label>
                </div>

                <div className="space-y-1.5 border-t border-border-color pt-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-text-tertiary">{t("quickExport.outputFolder")}</span>
                    <div className="flex items-center gap-2">
                      {prefs.useCustomDir && (
                        <button
                          type="button"
                          onClick={() => setPrefs((p) => ({ ...p, useCustomDir: false }))}
                          className="text-text-tertiary hover:text-text-primary underline"
                        >
                          {t("quickExport.useDefaultSubfolder")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handlePickOutputDir()}
                        className="inline-flex items-center gap-1 text-text-secondary hover:text-text-primary underline"
                      >
                        <FolderOpen size={ICON.xs} />
                        {t("quickExport.chooseFolder")}
                      </button>
                    </div>
                  </div>
                  <div
                    className="truncate rounded-md border border-border-color bg-bg-secondary px-2.5 py-1.5 font-mono text-xs text-text-secondary"
                    title={effectiveOutDir}
                  >
                    {effectiveOutDir}
                  </div>
                </div>
              </div>

              {/* Camera focus box */}
              <div className="border-b border-border-color pb-4">
                <label className="flex items-center gap-2 font-semibold text-text-primary cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={prefs.focusBox}
                    onChange={(e) => setPrefs((p) => ({ ...p, focusBox: e.target.checked }))}
                  />
                  <Focus size={ICON.sm} className="text-text-secondary" />
                  <span>{t("quickExport.focusBox")}</span>
                </label>
              </div>

              {/* Text Watermark (Create / Edit / Delete + LR-style Typography & EXIF Tokens) */}
              <div className="pb-2 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 font-semibold text-text-primary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={prefs.watermarkEnabled}
                      onChange={(e) =>
                        setPrefs((p) => ({ ...p, watermarkEnabled: e.target.checked }))
                      }
                    />
                    <Type size={ICON.sm} className="text-text-secondary" />
                    <span>{t("quickExport.watermarkTitle")}</span>
                  </label>
                  {prefs.watermarkEnabled && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={handleCreateWm}
                        title={t("quickExport.wmNew")}
                        className="inline-flex items-center gap-1 rounded-md border border-border-color bg-bg-secondary px-2 py-1 text-xs text-text-secondary hover:bg-surface hover:text-text-primary"
                      >
                        <Plus size={ICON.xs} />
                        {t("quickExport.wmNew")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingWm((v) => !v)}
                        className={clsx(
                          "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors",
                          editingWm
                            ? "border-accent bg-accent text-button-text font-medium"
                            : "border-border-color bg-bg-primary/60 text-text-secondary hover:border-text-tertiary hover:text-text-primary",
                        )}
                      >
                        <Pencil size={ICON.xs} />
                        {t("quickExport.wmEdit")}
                      </button>
                      {presets.length > 1 && (
                        <button
                          type="button"
                          onClick={handleDeleteWm}
                          title={t("quickExport.wmDelete")}
                          className="rounded-md border border-border-color bg-bg-secondary p-1 text-text-tertiary hover:text-reject"
                        >
                          <Trash2 size={ICON.xs} />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {prefs.watermarkEnabled && activeWatermark && (
                  <>
                    <select
                      value={activeWatermark.id}
                      onChange={(e) =>
                        setPrefs((p) => ({ ...p, watermarkId: e.target.value }))
                      }
                      className={clsx(FIELD_CLS, "w-full text-sm")}
                    >
                      {presets.map((wm) => (
                        <option key={wm.id} value={wm.id}>
                          {wm.name || wm.text}
                        </option>
                      ))}
                    </select>

                    {editingWm && (
                      <div className="space-y-3 border-t border-border-color pt-3">
                        {/* Preset name + Font family + Custom system font */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <label className="space-y-1">
                            <span className="text-xs text-text-tertiary">
                              {t("quickExport.wmPresetName")}
                            </span>
                            <input
                              type="text"
                              value={activeWatermark.name}
                              onChange={(e) => updateActiveWm({ name: e.target.value })}
                              className={clsx(FIELD_CLS, "w-full text-xs")}
                            />
                          </label>
                          <label className="space-y-1">
                            <span className="text-xs text-text-tertiary">
                              {t("quickExport.wmFont")}
                            </span>
                            <select
                              value={activeWatermark.font}
                              onChange={(e) =>
                                updateActiveWm({ font: e.target.value as WatermarkFont })
                              }
                              className={clsx(FIELD_CLS, "w-full text-xs")}
                            >
                              <option value="sans">{t("quickExport.fontSans")}</option>
                              <option value="serif">{t("quickExport.fontSerif")}</option>
                              <option value="mono">{t("quickExport.fontMono")}</option>
                              <option value="handwriting">{t("quickExport.fontHandwriting")}</option>
                            </select>
                          </label>
                          <div className="relative space-y-1">
                            <span className="text-xs text-text-tertiary">
                              {t("quickExport.wmCustomFont")}
                            </span>
                            <input
                              type="text"
                              value={activeWatermark.customFont}
                              onFocus={() => setFontDropdownOpen(true)}
                              onBlur={() => setFontDropdownOpen(false)}
                              onChange={(e) => {
                                updateActiveWm({ customFont: e.target.value });
                                setFontDropdownOpen(true);
                              }}
                              placeholder="Optima / PingFang…"
                              className={clsx(FIELD_CLS, "w-full text-xs")}
                            />
                            {fontDropdownOpen && fontMatches.length > 0 && (
                              <div className="absolute left-0 right-0 top-full z-20 mt-1 max-h-44 overflow-y-auto rounded-lg border border-border-color bg-bg-secondary shadow-xl divide-y divide-border-color">
                                {fontMatches.map((f) => (
                                  <button
                                    key={f}
                                    type="button"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => {
                                      updateActiveWm({ customFont: f });
                                      setFontDropdownOpen(false);
                                    }}
                                    style={{ fontFamily: `"${f}", sans-serif` }}
                                    className="block w-full truncate px-2.5 py-1.5 text-left text-xs text-text-primary hover:bg-surface transition-colors"
                                  >
                                    {f}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Watermark text + clickable EXIF / species token chips */}
                        <div className="space-y-1.5">
                          <span className="block text-xs text-text-tertiary">
                            {t("quickExport.wmTextLabel")}
                          </span>
                          <textarea
                            ref={wmTextRef}
                            rows={2}
                            value={activeWatermark.text}
                            onChange={(e) => updateActiveWm({ text: e.target.value })}
                            placeholder="© {year} James · {camera} · {focal} · {exposure}"
                            className={clsx(FIELD_CLS, "w-full resize-y font-mono text-xs")}
                          />
                          <div className="flex flex-wrap items-center gap-1">
                            {WATERMARK_TOKENS.map((tok) => (
                              <button
                                key={tok}
                                type="button"
                                onClick={() => insertWmToken(tok)}
                                className="rounded border border-border-color bg-bg-secondary px-1.5 py-0.5 font-mono text-2xs text-text-secondary hover:bg-surface hover:text-text-primary transition-colors"
                              >
                                {tok}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* 9-grid position + color/bold/italic/shadow + typography sliders */}
                        <div className="flex flex-wrap items-start gap-3">
                          <div className="space-y-1">
                            <span className="block text-xs text-text-tertiary">
                              {t("quickExport.wmPosition")}
                            </span>
                            <div className="grid grid-cols-3 gap-1 rounded-lg border border-border-color bg-bg-secondary p-1.5">
                              {NINE_GRID.map((pos) => (
                                <button
                                  key={pos}
                                  type="button"
                                  onClick={() => updateActiveWm({ position: pos })}
                                  aria-label={pos}
                                  className={clsx(
                                    "h-5 w-6 rounded-sm transition-colors",
                                    activeWatermark.position === pos
                                      ? "bg-accent"
                                      : "bg-surface hover:bg-card-active",
                                  )}
                                />
                              ))}
                            </div>
                          </div>

                          <div className="flex flex-1 min-w-52 flex-col gap-2 text-xs text-text-secondary">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => updateActiveWm({ color: "white" })}
                                className={clsx(
                                  "rounded-md border px-2 py-1",
                                  activeWatermark.color === "white"
                                    ? "border-accent bg-accent text-button-text font-medium"
                                    : "border-border-color bg-bg-primary/60",
                                )}
                              >
                                {t("quickExport.wmWhite")}
                              </button>
                              <button
                                type="button"
                                onClick={() => updateActiveWm({ color: "black" })}
                                className={clsx(
                                  "rounded-md border px-2 py-1",
                                  activeWatermark.color === "black"
                                    ? "border-accent bg-accent text-button-text font-medium"
                                    : "border-border-color bg-bg-primary/60",
                                )}
                              >
                                {t("quickExport.wmBlack")}
                              </button>
                              <button
                                type="button"
                                onClick={() => updateActiveWm({ bold: !activeWatermark.bold })}
                                className={clsx(
                                  "rounded-md border px-2 py-1 font-bold",
                                  activeWatermark.bold
                                    ? "border-accent bg-accent text-button-text"
                                    : "border-border-color bg-bg-primary/60",
                                )}
                              >
                                B
                              </button>
                              <button
                                type="button"
                                onClick={() => updateActiveWm({ italic: !activeWatermark.italic })}
                                className={clsx(
                                  "rounded-md border px-2 py-1 italic",
                                  activeWatermark.italic
                                    ? "border-accent bg-accent text-button-text"
                                    : "border-border-color bg-bg-primary/60",
                                )}
                              >
                                I
                              </button>
                              <label className="flex items-center gap-1.5 cursor-pointer select-none ml-1">
                                <input
                                  type="checkbox"
                                  checked={activeWatermark.shadow}
                                  onChange={(e) => updateActiveWm({ shadow: e.target.checked })}
                                />
                                {t("quickExport.wmShadow")}
                              </label>
                            </div>

                            <div className="grid grid-cols-1 gap-1.5">
                              <label className="flex items-center gap-2">
                                <span className="w-12 shrink-0 text-text-tertiary">
                                  {t("quickExport.wmSize")}
                                </span>
                                <input
                                  type="range"
                                  min={0.4}
                                  max={8.0}
                                  step={0.1}
                                  value={activeWatermark.sizePct}
                                  onChange={(e) =>
                                    updateActiveWm({ sizePct: Number(e.target.value) })
                                  }
                                  className="flex-1"
                                />
                                <span className="w-11 text-right font-mono tabular">
                                  {activeWatermark.sizePct.toFixed(1)}%
                                </span>
                              </label>

                              <label className="flex items-center gap-2">
                                <span className="w-12 shrink-0 text-text-tertiary">
                                  {t("quickExport.wmScaleX")}
                                </span>
                                <input
                                  type="range"
                                  min={0.6}
                                  max={1.6}
                                  step={0.05}
                                  value={activeWatermark.scaleX}
                                  onChange={(e) =>
                                    updateActiveWm({ scaleX: Number(e.target.value) })
                                  }
                                  className="flex-1"
                                />
                                <button
                                  type="button"
                                  onClick={() => updateActiveWm({ scaleX: 1.0 })}
                                  title={t("quickExport.clickReset")}
                                  className="w-11 text-right font-mono tabular hover:text-text-primary"
                                >
                                  {Math.round(activeWatermark.scaleX * 100)}%
                                </button>
                              </label>

                              <label className="flex items-center gap-2">
                                <span className="w-12 shrink-0 text-text-tertiary">
                                  {t("quickExport.wmScaleY")}
                                </span>
                                <input
                                  type="range"
                                  min={0.6}
                                  max={1.6}
                                  step={0.05}
                                  value={activeWatermark.scaleY}
                                  onChange={(e) =>
                                    updateActiveWm({ scaleY: Number(e.target.value) })
                                  }
                                  className="flex-1"
                                />
                                <button
                                  type="button"
                                  onClick={() => updateActiveWm({ scaleY: 1.0 })}
                                  title={t("quickExport.clickReset")}
                                  className="w-11 text-right font-mono tabular hover:text-text-primary"
                                >
                                  {Math.round(activeWatermark.scaleY * 100)}%
                                </button>
                              </label>

                              <label className="flex items-center gap-2">
                                <span className="w-12 shrink-0 text-text-tertiary">
                                  {t("quickExport.wmLetterSpacing")}
                                </span>
                                <input
                                  type="range"
                                  min={-0.1}
                                  max={1.5}
                                  step={0.02}
                                  value={activeWatermark.letterSpacing}
                                  onChange={(e) =>
                                    updateActiveWm({ letterSpacing: Number(e.target.value) })
                                  }
                                  className="flex-1"
                                />
                                <button
                                  type="button"
                                  onClick={() => updateActiveWm({ letterSpacing: 0.05 })}
                                  title={t("quickExport.clickReset")}
                                  className="w-11 text-right font-mono tabular hover:text-text-primary"
                                >
                                  {activeWatermark.letterSpacing.toFixed(2)}
                                </button>
                              </label>

                              <label className="flex items-center gap-2">
                                <span className="w-12 shrink-0 text-text-tertiary">
                                  {t("quickExport.wmOpacity")}
                                </span>
                                <input
                                  type="range"
                                  min={0.1}
                                  max={1.0}
                                  step={0.05}
                                  value={activeWatermark.opacity}
                                  onChange={(e) =>
                                    updateActiveWm({ opacity: Number(e.target.value) })
                                  }
                                  className="flex-1"
                                />
                                <span className="w-11 text-right font-mono tabular">
                                  {Math.round(activeWatermark.opacity * 100)}%
                                </span>
                              </label>

                              <label className="flex items-center gap-2">
                                <span className="w-12 shrink-0 text-text-tertiary">
                                  {t("quickExport.wmMargin")}
                                </span>
                                <input
                                  type="range"
                                  min={1.0}
                                  max={10.0}
                                  step={0.5}
                                  value={activeWatermark.marginPct}
                                  onChange={(e) =>
                                    updateActiveWm({ marginPct: Number(e.target.value) })
                                  }
                                  className="flex-1"
                                />
                                <span className="w-11 text-right font-mono tabular">
                                  {activeWatermark.marginPct.toFixed(1)}%
                                </span>
                              </label>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Draggable vertical divider */}
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={(e) => {
                if (e.button !== 0 || !splitRef.current) return;
                const totalW = splitRef.current.clientWidth;
                if (totalW <= 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                splitDragRef.current = { pointerId: e.pointerId, startX: e.clientX, startPct: leftPct, totalW };
              }}
              onPointerMove={(e) => {
                const d = splitDragRef.current;
                if (!d || d.pointerId !== e.pointerId) return;
                const next = Math.max(24, Math.min(58, d.startPct + ((e.clientX - d.startX) / d.totalW) * 100));
                setLeftPct(next);
              }}
              onPointerUp={(e) => {
                const d = splitDragRef.current;
                if (!d || d.pointerId !== e.pointerId) return;
                splitDragRef.current = null;
                try {
                  localStorage.setItem("bv.quickExportSplit", String(Math.round(leftPct)));
                } catch {
                  // ignore
                }
              }}
              onPointerCancel={() => {
                splitDragRef.current = null;
              }}
              className="hidden md:flex w-3 shrink-0 cursor-col-resize items-center justify-center group select-none"
            >
              <div className="h-12 w-0.5 rounded-full bg-border-color transition-colors group-hover:bg-text-secondary" />
            </div>

            {/* Right pane: Live WYSIWYG Preview, Crop & Straighten, Status */}
            <div className="flex flex-1 min-w-0 flex-col gap-2.5 min-h-0">
              {/* 图片按这个框的宽高（cqw / cqh）缩小：外层高度不固定，百分比高度不起作用，会切掉上下边。
                  The picture is sized from this box (cqw / cqh): a percentage height has nothing fixed
                  to refer to in the shrink-wrapped parent, which cut off its top and bottom. */}
              <div className="relative flex flex-1 min-h-60 [container-type:size] items-center justify-center overflow-hidden rounded-md border border-border-color bg-bg-primary p-1.5">
                {sampleIdx !== null && (() => {
                  const rotScale =
                    currentCrop.angleDeg !== 0 && (photoW > 0 || previewBox.w > 0)
                      ? 1 / inscribedScale(photoW || previewBox.w, photoH || previewBox.h, currentCrop.angleDeg)
                      : 1;
                  const wmNode = previewOverlayStyle ? (
                    <div
                      style={previewOverlayStyle.style}
                      className={clsx(
                        "pointer-events-none select-none",
                        previewOverlayStyle.color === "black" ? "text-black" : "text-white",
                      )}
                    >
                      {previewOverlayStyle.text}
                    </div>
                  ) : null;
                  return (
                    <div className="relative inline-flex max-h-full max-w-full items-center justify-center overflow-hidden rounded">
                      <img
                        ref={previewImgRef}
                        src={declared ? previewUrl(generation, sampleIdx, 1024) : undefined}
                        alt=""
                        onLoad={(e) => {
                          const img = e.currentTarget;
                          setPreviewBox({ w: img.clientWidth, h: img.clientHeight });
                          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                            setSampleNatural({ w: img.naturalWidth, h: img.naturalHeight });
                          }
                        }}
                        style={
                          currentCrop.angleDeg !== 0
                            ? { transform: `rotate(${currentCrop.angleDeg}deg) scale(${rotScale})` }
                            : undefined
                        }
                        className="max-h-[100cqh] max-w-[100cqw] object-contain select-none"
                        draggable={false}
                      />
                      {prefs.focusBox && previewFocus && (
                        // 在裁剪框和水印下面 / sits under the crop frame and watermark
                        <div className="pointer-events-none absolute inset-0">
                          <ExportFocusOverlay
                            info={straightenFocus(previewFocus, currentCrop.angleDeg, rotScale, previewBox.w, previewBox.h)}
                            width={previewBox.w}
                            height={previewBox.h}
                            line={previewLine(Math.max(exportPx.w, exportPx.h), focusLong)}
                            long={focusLong}
                          />
                        </div>
                      )}
                      {cropOpen || currentCropped ? (
                        <CropOverlay
                          crop={currentCrop}
                          aspectRatio={lockedAspect}
                          photoW={photoW || previewBox.w || 3}
                          photoH={photoH || previewBox.h || 2}
                          showFineGrid={straightening}
                          watermarkOverlay={wmNode}
                          onChange={(next) => {
                            if (!cropOpen) setCropOpen(true);
                            setCurrentCrop(next);
                          }}
                        />
                      ) : (
                        wmNode
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Crop & Straighten Controls */}
              <div className="rounded-md border border-border-color bg-bg-primary/50 p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setCropOpen((v) => !v)}
                      className={clsx(
                        "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
                        cropOpen || currentCropped
                          ? "bg-accent text-button-text"
                          : "border border-border-color bg-bg-secondary text-text-secondary hover:text-text-primary",
                      )}
                    >
                      <Crop size={ICON.xs} />
                      <span>{t("quickExport.cropToggle")}</span>
                    </button>
                    <BirdCropOption birds={birds} disabled={running} onToggle={toggleBirdCrop} />
                    {exportPx.w > 0 && (
                      <span className="tabular text-2xs text-text-tertiary">
                        {currentCropped
                          ? `${croppedPx.w}×${croppedPx.h} → ${exportPx.w}×${exportPx.h}`
                          : `${exportPx.w}×${exportPx.h}`}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {currentCropped && (
                      <button
                        type="button"
                        onClick={() => setCurrentCrop(IDENTITY_CROP)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-text-secondary hover:bg-surface hover:text-text-primary"
                      >
                        <RotateCcw size={ICON.xs} />
                        <span>{t("quickExport.cropReset")}</span>
                      </button>
                    )}
                    {photoIndices.length > 1 && (
                      <div className="flex items-center gap-1 rounded border border-border-color bg-bg-secondary px-1 py-0.5">
                        <button
                          type="button"
                          disabled={safePreviewPos <= 0}
                          onClick={() => setPreviewPos((p) => Math.max(0, p - 1))}
                          className="rounded p-0.5 text-text-secondary hover:text-text-primary disabled:opacity-30"
                        >
                          <ChevronLeft size={ICON.xs} />
                        </button>
                        <span className="tabular px-1 text-2xs text-text-primary">
                          {safePreviewPos + 1} / {photoIndices.length}
                        </span>
                        <button
                          type="button"
                          disabled={safePreviewPos >= photoIndices.length - 1}
                          onClick={() => setPreviewPos((p) => Math.min(photoIndices.length - 1, p + 1))}
                          className="rounded p-0.5 text-text-secondary hover:text-text-primary disabled:opacity-30"
                        >
                          <ChevronRight size={ICON.xs} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {cropOpen && (
                  <div className="space-y-2 border-t border-border-color pt-2">
                    <div className="flex flex-wrap items-center gap-1">
                      {ASPECT_RATIO_PRESETS.map((ap) => (
                        <button
                          key={ap.id}
                          type="button"
                          onClick={() => applyAspectPreset(ap.id, aspectFlipped)}
                          className={clsx(
                            "rounded px-2 py-0.5 text-2xs transition-colors",
                            aspectId === ap.id
                              ? "bg-accent font-medium text-button-text"
                              : "border border-border-color bg-bg-secondary text-text-secondary hover:text-text-primary",
                          )}
                        >
                          {ap.id === "original"
                            ? t("quickExport.ratioOriginal")
                            : ap.id === "free"
                              ? t("quickExport.ratioFree")
                              : ap.id}
                        </button>
                      ))}
                      <button
                        type="button"
                        disabled={aspectId === "free" || aspectId === "1:1"}
                        title={t("quickExport.cropFlip")}
                        onClick={() => applyAspectPreset(aspectId, !aspectFlipped)}
                        className="inline-flex items-center gap-1 rounded border border-border-color bg-bg-secondary px-2 py-0.5 text-2xs text-text-secondary hover:text-text-primary disabled:opacity-35"
                      >
                        <ArrowLeftRight size={ICON.xs} />
                        <span>{t("quickExport.cropFlipShort")}</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span className="shrink-0 text-2xs text-text-secondary">
                        {t("quickExport.straightenLabel")}
                      </span>
                      <input
                        type="range"
                        min={-MAX_STRAIGHTEN_DEG}
                        max={MAX_STRAIGHTEN_DEG}
                        step={0.1}
                        value={currentCrop.angleDeg}
                        onPointerDown={() => setStraightening(true)}
                        onPointerUp={() => setStraightening(false)}
                        onPointerCancel={() => setStraightening(false)}
                        onBlur={() => setStraightening(false)}
                        onChange={(e) =>
                          setCurrentCrop({
                            ...currentCrop,
                            angleDeg: clampStraightenDeg(Number(e.target.value)),
                          })
                        }
                        className="flex-1 accent-select"
                      />
                      <button
                        type="button"
                        title={t("quickExport.straightenReset")}
                        onClick={() => setCurrentCrop({ ...currentCrop, angleDeg: 0 })}
                        className="tabular w-12 rounded bg-bg-secondary px-1.5 py-0.5 text-right font-mono text-2xs text-text-primary hover:bg-surface"
                      >
                        {currentCrop.angleDeg > 0 ? `+${currentCrop.angleDeg.toFixed(1)}°` : `${currentCrop.angleDeg.toFixed(1)}°`}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="rounded-md border border-border-color bg-bg-primary/50 px-3 py-2.5 space-y-2 text-xs text-text-secondary">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-text-primary">
                    {t("quickExport.summaryPhotos", { count: photoIndices.length })}
                  </span>
                  {skippedVideos > 0 && (
                    <span className="text-text-tertiary">
                      {t("exifEditor.videosSkipped", { count: skippedVideos })}
                    </span>
                  )}
                </div>

                {running && progress && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-text-tertiary">
                        {progress.currentFile}
                      </span>
                      <span className="shrink-0 tabular text-text-primary">
                        {progress.done} / {progress.total}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-secondary">
                      <div
                        className="h-full bg-accent transition-all"
                        style={{
                          width: `${progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {report && (
                  <div className="space-y-2 border-t border-border-color pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-success">
                        {report.cancelled
                          ? t("quickExport.doneCancelled", { count: report.exported })
                          : t("quickExport.doneSummary", {
                              exported: report.exported,
                              skipped: report.skipped,
                            })}
                      </span>
                      <button
                        type="button"
                        onClick={() => void reveal(report.outputDir)}
                        className="inline-flex items-center gap-1 rounded bg-accent px-2.5 py-1 text-xs font-medium text-button-text hover:opacity-90"
                      >
                        <FolderOpen size={ICON.xs} />
                        {t("quickExport.revealOutput")}
                      </button>
                    </div>
                    {report.noFocus > 0 && (
                      <div className="text-warning">{t("quickExport.doneNoFocus", { count: report.noFocus })}</div>
                    )}
                    {report.failed.length > 0 && (
                      <div className="text-reject">
                        {t("quickExport.doneFailed", { count: report.failed.length })}
                      </div>
                    )}
                  </div>
                )}

                {error && <div className="text-reject">{error}</div>}
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-border-color pt-3">
          {running ? (
            <Button variant="secondary" onClick={() => void quickExportCancel()}>
              <X size={ICON.sm} />
              {t("quickExport.cancelExport")}
            </Button>
          ) : (
            <>
              <div className="mr-auto flex items-center gap-2.5">
                <ShareButtons
                  generation={generation}
                  indices={photoIndices}
                  current={declared ? sampleIdx : null}
                  entries={entries}
                  spRecords={spRecords}
                  loadCrops={async () => cropsToExport(photoIndices, crops, await birds.load())}
                  onOpenChange={setCoveredBy}
                  onError={setError}
                />
                <AnimationButton generation={generation} indices={photoIndices} entries={entries} spRecords={spRecords} onOpenChange={setCoveredBy} />
              </div>
              <Button variant="ghost" onClick={onClose}>
                {report ? t("exifEditor.close") : t("exifEditor.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => void handleExport()}
                disabled={photoIndices.length === 0}
              >
                {report ? <Check size={ICON.sm} /> : <ImageDown size={ICON.sm} />}
                {t("quickExport.exportBtn", { count: photoIndices.length })}
              </Button>
            </>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
