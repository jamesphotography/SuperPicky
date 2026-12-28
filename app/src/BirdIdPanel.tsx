import { errorText } from "./errorText";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as pickFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Bird,
  Camera,
  Check,
  ClipboardPaste,
  Copy,
  ImagePlus,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  ShieldAlert,
} from "lucide-react";
import {
  adhocPreviewUrl,
  birdidCleanupPaste,
  birdidPasteImage,
  birdidPreviewToken,
  birdidSaveDroppedFile,
  birdidScreenshot,
  superpickyConfigGet,
  superpickyCountries,
  superpickyIdentify,
  superpickyRegions,
  type EngineCountryList,
  type EngineRegionList,
  type IdentifyCandidate,
  type IdentifyResult,
} from "./api";
import { isBirdIdImagePath, mapBboxToDisplay } from "./birdidBbox";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { IS_MAC } from "./platform";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ErrorBanner, Switch, ICON } from "./ui";

const selectCls =
  "rounded-md border border-border-color bg-bg-primary px-2 py-1 text-xs text-text-primary focus:border-select focus:outline-none disabled:opacity-50";

const IMAGE_PICKER_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "webp",
  "heic",
  "heif",
  "hif",
  "nef",
  "nrw",
  "arw",
  "cr2",
  "cr3",
  "orf",
  "raf",
  "dng",
  "rw2",
  "pef",
  "srw",
];

interface Props {
  /** 可选：从网格/单张右键打开时带入的照片路径。Optional initial photo path from context menu. */
  initialImage?: string | null;
  onClose: () => void;
  /** 可选：点击候选行「查鸟名」时打开鸟名查询并定位。Optional callback to open Bird-name lookup for a species. */
  onLookupSpecies?: (query: string) => void;
  /** 引擎是否支持鸟名查询（species-search）。Whether the engine supports species-search. */
  canLookupSpecies?: boolean;
  /**
   * 可选：从选片目录里的照片打开识鸟面板时传入；点击候选行「确认」将无视置信度
   * 直接把该鸟种设为当前照片与同连拍组的最终鸟种并锁定。
   * Optional callback when opened for a culled-folder photo: confirming a candidate
   * sets it as the final locked species for the photo & its burst regardless of confidence.
   */
  onConfirmSpecies?: (species: { cn: string; en: string; latin: string }) => Promise<void>;
}

/**
 * 单张识鸟面板（对话框形式）：支持拖入 / 选择 / 粘贴 / 截图、国家与地区过滤、
 * YOLO 鸟体位置框、候选列表（拼音 / 保护等级 / 罕见度 / IUCN / 复制 / 查鸟名）。
 * 只读，不写照片、不写 report.db，筛选改动仅在面板内生效、不写回设置。
 *
 * Single-photo BirdID dialog: drag-drop / file picker / clipboard paste / OS
 * screenshot, country & region filtering, YOLO bounding-box overlay, and
 * candidate list. Strictly read-only: never writes photos, report.db, or settings.
 */
export function BirdIdPanel({
  initialImage = null,
  onClose,
  onLookupSpecies,
  canLookupSpecies = false,
  onConfirmSpecies,
}: Props) {
  const { t, i18n } = useTranslation();
  const isEnglish = i18n.language.startsWith("en");

  const [imagePath, setImagePath] = useState<string | null>(initialImage);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const previewBoxRef = useRef<HTMLDivElement | null>(null);

  // 临时筛选选项（初值读自引擎设置，仅在面板内生效、不写回）。
  // Panel-local filter options (seeded from engine config, never saved back).
  const [country, setCountry] = useState<string | null>(null);
  const [region, setRegion] = useState<string | null>(null);
  const [useGps, setUseGps] = useState(true);
  const [useEbird, setUseEbird] = useState(true);
  const [useYolo, setUseYolo] = useState(true);
  const [configLoaded, setConfigLoaded] = useState(false);

  const [countries, setCountries] = useState<EngineCountryList | null>(null);
  const [regions, setRegions] = useState<EngineRegionList | null>(null);

  const [identifying, setIdentifying] = useState(false);
  const [result, setResult] = useState<IdentifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [confirmingIdx, setConfirmingIdx] = useState<number | null>(null);
  const canConfirmCurrent = Boolean(onConfirmSpecies && initialImage && imagePath === initialImage);

  const reqSeqRef = useRef(0);

  // 关闭面板时清理本次粘贴 / 截图生成的临时 PNG。
  // Clean up temporary paste/screenshot PNGs when closing the dialog.
  useEffect(() => {
    return () => {
      void birdidCleanupPaste().catch(() => {});
    };
  }, []);

  // 读取引擎当前识鸟默认设置（只读，不写回）。
  // Seed defaults from engine config (read-only).
  useEffect(() => {
    let stale = false;
    void superpickyConfigGet(getSuperPickyConfig(i18n.language))
      .then((sections) => {
        if (stale || !sections) return;
        for (const sec of sections) {
          for (const f of sec.fields) {
            if (f.key === "birdid_location" && f.value && typeof f.value === "object") {
              const loc = f.value as { country?: string | null; region?: string | null };
              setCountry(loc.country ?? null);
              setRegion(loc.region ?? null);
            } else if (f.key === "birdid_source") {
              setUseEbird(f.value !== "global");
            }
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!stale) setConfigLoaded(true);
      });
    return () => {
      stale = true;
    };
  }, [i18n.language]);

  // 加载国家与省州下拉数据。
  // Load country and region lists from the engine.
  useEffect(() => {
    let stale = false;
    void superpickyCountries(getSuperPickyConfig(i18n.language))
      .then((c) => {
        if (!stale) setCountries(c);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [i18n.language]);

  const hasRegions = useMemo(
    () => countries?.countries.find((c) => c.code === country)?.has_regions ?? false,
    [countries, country],
  );

  useEffect(() => {
    setRegions(null);
    if (!country || !hasRegions) return;
    let stale = false;
    void superpickyRegions(country, getSuperPickyConfig(i18n.language))
      .then((r) => {
        if (!stale) setRegions(r);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [country, hasRegions, i18n.language]);

  // 监测预览容器尺寸以准确换算 bbox。
  // Observe preview container size for accurate bbox overlay placement.
  useEffect(() => {
    const el = previewBoxRef.current;
    if (!el) return;
    const update = () => {
      setBoxSize({ w: el.clientWidth, h: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [previewSrc]);

  // 为当前照片注册白名单 preview:// token（RAW 也走内嵌预览）。
  // Register the current image with the whitelisted preview:// protocol.
  useEffect(() => {
    if (!imagePath) {
      setPreviewSrc(null);
      setNaturalSize(null);
      return;
    }
    let stale = false;
    setNaturalSize(null);
    void birdidPreviewToken(imagePath)
      .then((token) => {
        if (!stale) setPreviewSrc(adhocPreviewUrl(token, 1600));
      })
      .catch(() => {
        if (!stale) setPreviewSrc(null);
      });
    return () => {
      stale = true;
    };
  }, [imagePath]);

  // 发起识别（新请求覆盖旧结果）。
  // Run identification; newer requests supersede older in-flight results.
  const runIdentify = useCallback(
    async (targetPath: string) => {
      const seq = ++reqSeqRef.current;
      setIdentifying(true);
      setError(null);
      setHint(null);
      try {
        const res = await superpickyIdentify(
          targetPath,
          {
            top: 5,
            useYolo,
            useGps,
            useEbird,
            country,
            region: country ? region : null,
          },
          getSuperPickyConfig(i18n.language),
        );
        if (seq !== reqSeqRef.current) return;
        if (res !== null) setResult(res);
      } catch (e) {
        if (seq !== reqSeqRef.current) return;
        setResult(null);
        setError(errorText(e));
      } finally {
        if (seq === reqSeqRef.current) setIdentifying(false);
      }
    },
    [country, region, useEbird, useGps, useYolo, i18n.language],
  );

  // 照片或过滤条件变化时自动识别（等引擎默认设置读完再触发首次识别）。
  // Trigger identification whenever the image or filter options change once config is seeded.
  useEffect(() => {
    if (!configLoaded || !imagePath) return;
    void runIdentify(imagePath);
  }, [configLoaded, imagePath, runIdentify]);

  // 监听 Tauri 原生文件拖放事件（只接受图片与 RAW 扩展名）。
  // Listen for native Tauri drag-and-drop events (image & RAW extensions only).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
        } else if (payload.type === "leave") {
          setDragging(false);
        } else if (payload.type === "drop") {
          setDragging(false);
          const match = payload.paths.find((p) => isBirdIdImagePath(p));
          if (match) {
            setImagePath(match);
            setResult(null);
            setHint(null);
          } else if (payload.paths.length > 0) {
            setHint(t("birdid.unsupportedDrop"));
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, [t]);

  const handleChooseFile = async () => {
    try {
      const picked = await pickFileDialog({
        multiple: false,
        filters: [{ name: t("birdid.fileFilterName"), extensions: IMAGE_PICKER_EXTENSIONS }],
      });
      if (typeof picked === "string" && picked) {
        setImagePath(picked);
        setResult(null);
        setHint(null);
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  const handlePaste = useCallback(async () => {
    setError(null);
    setHint(null);
    try {
      const saved = await birdidPasteImage();
      if (saved) {
        setImagePath(saved);
        setResult(null);
      } else {
        setHint(t("birdid.clipboardEmpty"));
      }
    } catch (e) {
      setError(errorText(e));
    }
  }, [t]);

  const handleScreenshot = async () => {
    setError(null);
    setHint(null);
    try {
      const saved = await birdidScreenshot();
      if (saved) {
        setImagePath(saved);
        setResult(null);
      } else if (!IS_MAC) {
        setHint(t("birdid.screenshotWinHint"));
      }
    } catch (e) {
      setError(errorText(e));
    }
  };

  // 面板内 ⌘V / Ctrl+V 粘贴图片。
  // In-panel Cmd+V / Ctrl+V clipboard image paste.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "v") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA") return;
        e.preventDefault();
        void handlePaste();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlePaste]);

  const displayBox = useMemo(
    () =>
      mapBboxToDisplay(
        result?.bbox,
        result?.image_size,
        boxSize.w,
        boxSize.h,
        naturalSize?.w,
        naturalSize?.h,
      ),
    [result?.bbox, result?.image_size, boxSize.w, boxSize.h, naturalSize?.w, naturalSize?.h],
  );

  // 解析 geo_filter 的区域显示名。
  // Resolve human-readable region name for the geo_filter status line.
  const geoFilterLine = useMemo(() => {
    const gf = result?.geo_filter;
    if (!gf) return null;
    if (!gf.enabled) return t("birdid.geoDisabled");
    const code = gf.region_code ?? "";
    let label = code;
    if (code) {
      const regMatch = regions?.regions.find((r) => r.code === code);
      const countryMatch = countries?.countries.find((c) => c.code === code);
      label = regMatch?.name ?? countryMatch?.name ?? code;
    }
    if (gf.species_count != null) {
      return t("birdid.geoFilteredCount", { region: label || t("birdid.geoUnknown"), count: gf.species_count });
    }
    return t("birdid.geoFiltered", { region: label || t("birdid.geoUnknown") });
  }, [result?.geo_filter, regions, countries, t]);

  const primaryNameOf = (c: IdentifyCandidate): string => {
    if (isEnglish) return c.en_name || c.cn_name || c.scientific_name || "—";
    return c.cn_name || c.en_name || c.scientific_name || "—";
  };

  const secondaryNameOf = (c: IdentifyCandidate): string | null => {
    if (isEnglish) return c.cn_name && c.cn_name !== c.en_name ? c.cn_name : null;
    return c.en_name && c.en_name !== c.cn_name ? c.en_name : null;
  };

  const handleCopy = (idx: number, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedIdx(idx);
      window.setTimeout(() => {
        setCopiedIdx((cur) => (cur === idx ? null : cur));
      }, 1400);
    });
  };

  const rarityLabel = (tier: string | null): string | null => {
    if (!tier) return null;
    const key = `birdid.rarity.${tier}`;
    const tr = t(key);
    return tr === key ? tier : tr;
  };

  return (
    <DialogShell title={t("birdid.title")} onClose={onClose} widthClass={DIALOG_WIDTH.form} expandable>
      <div className="flex h-[min(80vh,48rem)] flex-col gap-3">
        {/* 工具栏：图片来源按钮 / Image source actions */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="secondary" icon={ImagePlus} disabled={identifying} onClick={() => void handleChooseFile()}>
              {t("birdid.choosePhoto")}
            </Button>
            <Button size="sm" variant="secondary" icon={ClipboardPaste} disabled={identifying} onClick={() => void handlePaste()}>
              {t("birdid.paste")}
            </Button>
            <Button size="sm" variant="secondary" icon={Camera} disabled={identifying} onClick={() => void handleScreenshot()}>
              {t("birdid.screenshot")}
            </Button>
          </div>
          {imagePath && (
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              disabled={identifying}
              onClick={() => void runIdentify(imagePath)}
            >
              {t("birdid.reidentify")}
            </Button>
          )}
        </div>

        {/* 过滤控件：国家/地区 + 开关（临时生效，不写回设置） / Temporary filter controls */}
        <div className="flex flex-col gap-2 rounded-md border border-border-color bg-bg-primary/40 p-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-text-secondary">{t("birdid.regionLabel")}</span>
            <select
              className={selectCls}
              value={country ?? ""}
              disabled={identifying || !useEbird}
              onChange={(e) => {
                setCountry(e.target.value || null);
                setRegion(null);
              }}
            >
              <option value="">{t("birdid.regionAuto")}</option>
              {countries && countries.shortlist.length > 0 && (
                <optgroup label={t("engineSettings.commonCountries")}>
                  {countries.shortlist.map((c) => (
                    <option key={`s-${c.code}`} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {countries && (
                <optgroup label={t("engineSettings.allCountries")}>
                  {countries.countries.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            {country && regions && (
              <select
                className={selectCls}
                value={region ?? ""}
                disabled={identifying || !useEbird}
                onChange={(e) => setRegion(e.target.value || null)}
              >
                <option value="">{regions.entire_label}</option>
                {regions.regions.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Switch checked={useGps} disabled={identifying} onChange={setUseGps} label={t("birdid.optGps")} />
            <Switch checked={useEbird} disabled={identifying} onChange={setUseEbird} label={t("birdid.optEbird")} />
            <Switch checked={useYolo} disabled={identifying} onChange={setUseYolo} label={t("birdid.optYolo")} />
          </div>
        </div>

        {hint && (
          <div className="rounded-md border border-border-color bg-bg-primary/60 px-3 py-1.5 text-xs text-text-secondary">
            {hint}
          </div>
        )}

        {error && <ErrorBanner compact message={error} />}

        {/* 主体双栏：左图 + 右候选列表 / Main two-column layout */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-2">
          {/* 左侧预览与定位框 / Left image preview + bbox */}
          <div className="flex min-h-0 flex-col gap-2">
            <div
              ref={previewBoxRef}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("Files")) {
                  e.preventDefault();
                  setDragging(true);
                }
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const files = Array.from(e.dataTransfer.files);
                if (files.length === 0) return;
                const match = files.find((f) => isBirdIdImagePath(f.name));
                if (!match) {
                  setHint(t("birdid.unsupportedDrop"));
                  return;
                }
                void match
                  .arrayBuffer()
                  .then((buf) => birdidSaveDroppedFile(match.name, new Uint8Array(buf)))
                  .then((savedPath) => {
                    setImagePath(savedPath);
                    setResult(null);
                    setHint(null);
                  })
                  .catch((err) => setError(errorText(err)));
              }}
              className={`relative flex min-h-0 flex-1 w-full items-center justify-center overflow-hidden rounded-md border bg-bg-primary/80 transition-colors ${
                dragging ? "border-select bg-select/10" : "border-border-color"
              }`}
            >
              {previewSrc ? (
                <>
                  <img
                    src={previewSrc}
                    alt={t("birdid.previewAlt")}
                    className="max-h-full max-w-full object-contain select-none"
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                    }}
                  />
                  {displayBox && (
                    <svg
                      aria-hidden
                      className="pointer-events-none absolute inset-0 h-full w-full"
                      viewBox={`0 0 ${boxSize.w} ${boxSize.h}`}
                    >
                      <rect
                        x={displayBox.x}
                        y={displayBox.y}
                        width={displayBox.width}
                        height={displayBox.height}
                        rx={3}
                        fill="none"
                        stroke="rgba(0,0,0,0.65)"
                        strokeWidth={4}
                      />
                      <rect
                        x={displayBox.x}
                        y={displayBox.y}
                        width={displayBox.width}
                        height={displayBox.height}
                        rx={3}
                        fill="none"
                        style={{ stroke: "var(--color-select)" }}
                        strokeWidth={2}
                      />
                    </svg>
                  )}
                </>
              ) : (
                <div className="flex flex-col items-center gap-2 px-4 text-center text-xs text-text-tertiary">
                  <Bird size={ICON.lg} />
                  <span>{t("birdid.dropHint")}</span>
                </div>
              )}
              {identifying && (
                <div className="absolute inset-0 flex items-center justify-center bg-bg-primary/60">
                  <div className="flex items-center gap-2 rounded-md border border-border-color bg-bg-secondary px-3 py-1.5 text-xs font-medium text-text-primary">
                    <Loader2 size={ICON.sm} className="animate-spin text-select" />
                    <span>{t("birdid.identifying")}</span>
                  </div>
                </div>
              )}
            </div>

            {/* 地理过滤与 GPS 信息 / Geo filter & GPS lines */}
            {geoFilterLine && (
              <div className="text-xs text-text-secondary">{geoFilterLine}</div>
            )}
            {result?.gps && (
              <div className="flex items-center gap-1.5 font-mono text-xs text-text-tertiary">
                <MapPin size={ICON.xs} className="shrink-0" />
                <span>
                  {result.gps.lat.toFixed(4)}, {result.gps.lon.toFixed(4)}
                  {result.gps.subnational_code
                    ? ` (${result.gps.subnational_code})`
                    : result.gps.country_code
                      ? ` (${result.gps.country_code})`
                      : ""}
                </span>
              </div>
            )}
          </div>

          {/* 右侧候选列表 / Right candidate list */}
          <div className="flex max-h-80 flex-col gap-2 overflow-y-auto pr-0.5">
            {identifying && !result && (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-text-tertiary">
                <Loader2 size={ICON.sm} className="animate-spin" />
                <span>{t("birdid.identifying")}</span>
              </div>
            )}

            {!identifying && result && result.results.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 rounded-md border border-border-color bg-bg-primary/40 p-4 text-center text-xs text-text-tertiary">
                <Bird size={ICON.md} />
                <span>{t("birdid.noResults")}</span>
              </div>
            )}

            {!identifying && !result && !imagePath && (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 rounded-md border border-border-color bg-bg-primary/40 p-4 text-center text-xs text-text-tertiary">
                <span>{t("birdid.emptyRight")}</span>
              </div>
            )}

            {result?.results.map((item, idx) => {
              const primary = primaryNameOf(item);
              const secondary = secondaryNameOf(item);
              const pct = Math.max(0, Math.min(100, item.confidence));
              const rarity = rarityLabel(item.rarity_tier);
              return (
                <div
                  key={`${item.scientific_name ?? primary}-${idx}`}
                  className="flex flex-col gap-1.5 rounded-md border border-border-color bg-bg-primary/50 p-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-1.5">
                        <span className="font-semibold text-text-primary">{primary}</span>
                        {secondary && <span className="text-text-secondary">{secondary}</span>}
                      </div>
                      {item.pinyin && (
                        <div className="text-text-tertiary">{item.pinyin}</div>
                      )}
                      {item.scientific_name && (
                        <div className="italic text-text-tertiary">{item.scientific_name}</div>
                      )}
                    </div>
                    <span className="shrink-0 tabular font-semibold text-select">
                      {pct.toFixed(1)}%
                    </span>
                  </div>

                  {/* 置信度条 / Confidence bar */}
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-tertiary">
                    <div
                      className="h-full rounded-full bg-select"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {/* 标签与操作行 / Badges & actions */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      {item.china_protection && (
                        <span className="inline-flex items-center gap-0.5 rounded bg-reject/15 px-1.5 py-0.5 font-medium text-reject">
                          <ShieldAlert size={ICON.xs} />
                          {item.china_protection}
                        </span>
                      )}
                      {rarity && (
                        <span className="rounded bg-bg-tertiary px-1.5 py-0.5 text-text-secondary">
                          {rarity}
                        </span>
                      )}
                      {item.iucn && (
                        <span className="rounded bg-info/15 px-1.5 py-0.5 font-mono text-info">
                          IUCN {item.iucn}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      {canConfirmCurrent && (
                        <Button
                          size="sm"
                          variant="primary"
                          icon={confirmingIdx === idx ? Loader2 : Check}
                          disabled={confirmingIdx !== null}
                          title={t("birdid.confirmHint")}
                          onClick={async () => {
                            if (!onConfirmSpecies || confirmingIdx !== null) return;
                            setConfirmingIdx(idx);
                            setError(null);
                            try {
                              await onConfirmSpecies({
                                cn: item.cn_name ?? "",
                                en: item.en_name ?? "",
                                latin: item.scientific_name ?? "",
                              });
                            } catch (e) {
                              setError(errorText(e));
                              setConfirmingIdx(null);
                            }
                          }}
                        >
                          {t("birdid.confirm")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={copiedIdx === idx ? Check : Copy}
                        onClick={() => handleCopy(idx, primary)}
                      >
                        {copiedIdx === idx ? t("send.copied") : t("birdid.copy")}
                      </Button>
                      {onLookupSpecies && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Search}
                          disabled={!canLookupSpecies}
                          title={!canLookupSpecies ? t("birdid.engineUnsupported") : undefined}
                          onClick={() => onLookupSpecies(item.scientific_name || primary)}
                        >
                          {t("birdid.lookup")}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DialogShell>
  );
}
