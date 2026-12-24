import { errorText } from "../errorText";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Check, ChevronDown, ChevronRight, Copy, Crown, Feather, Flag as FlagIcon, Lock, MapPin, Pencil, Plus, SlidersHorizontal, Sparkles, Tag, X } from "lucide-react";
import clsx from "clsx";
import {
  fileInfo,
  metaApplyXmp,
  metaReadBatch,
  openInMaps,
  searchSpeciesRef,
  type AestheticsRecord,
  type BatchMetaSummary,
  type Entry,
  type FileInfo,
  type SpeciesRefInfo,
  type SuperPickyRecord,
} from "../api";
import { Histogram, type ClippingHover } from "../HistogramPanel";
import {
  DEFAULT_SP_SYNC_OPTIONS,
  buildSuperPickyPatch,
  parseKeywordsInput,
  speciesToKeywords,
  speciesToTitle,
} from "../exifEditor";
import { LABELS, toggleLabel, updateMark, type Mark } from "../marks";
import { ICON } from "../ui";

export interface InfoPanelProps {
  generation: number;
  idx: number | null;
  entry: Entry | null;
  mark: Mark;
  sp?: SuperPickyRecord | null;
  aesthetics?: AestheticsRecord | null;
  rotVersion?: number;
  marksLocked?: boolean;
  onMarksLocked?: () => void;
  onOpenExifEditor?: () => void;
  clippingEnabled?: boolean;
  onToggleClipping?: () => void;
  onHoverClipping?: (mode: ClippingHover) => void;
  /** Opens the SuperPicky species editor; omitted when it is not available. */
  onEditSpecies?: () => void;
  /** Opens the BirdID panel pre-loaded with the current photo. */
  onIdentifyBird?: () => void;
}

/** Wait this long after the selection settles before reading EXIF. */
const INFO_DELAY_MS = 60;
const MORE_EXIF_KEY = "bv.infoMoreExif";
const HISTOGRAM_OPEN_KEY = "bv.infoHistogram";
const META_OPEN_KEY = "bv.infoMetadata";

function formatFileSize(bytes: number | null | undefined): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatEv(ev: number | null | undefined): string | null {
  if (ev == null || !Number.isFinite(ev)) return null;
  const rounded = Math.round(ev * 10) / 10;
  if (rounded === 0) return "0 EV";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} EV`;
}

export function InfoPanel({
  generation,
  idx,
  entry,
  mark,
  sp,
  aesthetics,
  rotVersion = 0,
  marksLocked = false,
  onMarksLocked,
  onOpenExifEditor,
  clippingEnabled = false,
  onToggleClipping,
  onHoverClipping,
  onEditSpecies,
  onIdentifyBird,
}: InfoPanelProps) {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [gpsCopied, setGpsCopied] = useState(false);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);
  const copyField = (text: string | null | undefined) => {
    const val = text?.trim();
    if (!val) return;
    void navigator.clipboard
      .writeText(val)
      .then(() => {
        setCopiedText(val);
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedText(null);
          copyTimerRef.current = null;
        }, 1500);
      })
      .catch(() => {});
  };
  const copyableCls = "cursor-pointer rounded px-1 -mx-1 hover:bg-surface/80 transition-colors";
  const copyTitle = (val: string | null | undefined) =>
    val ? `${val} · ${t("info.doubleClickCopy")}` : undefined;
  const [moreExifOpen, setMoreExifOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MORE_EXIF_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [histogramOpen, setHistogramOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HISTOGRAM_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleMoreExif = () => {
    setMoreExifOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MORE_EXIF_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const toggleHistogram = () => {
    setHistogramOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(HISTOGRAM_OPEN_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    setInfo(null);
    if (idx === null) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void fileInfo(generation, idx)
        .then((i) => live && setInfo(i))
        .catch(() => {});
    }, INFO_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [generation, idx, rotVersion]);

  if (idx === null || !entry) {
    return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-text-tertiary">{t("info.none")}</div>;
  }

  const name = entry.rel.slice(entry.rel.lastIndexOf("/") + 1);
  const sizeText = formatFileSize(info?.fileSize ?? entry.size);
  const formatText = [entry.ext, ...entry.sidecars].map((e) => e.toUpperCase()).join(" + ");
  const camera = [info?.make && !info.model?.startsWith(info.make.split(" ")[0]) ? info.make.split(" ")[0] : null, info?.model]
    .filter(Boolean)
    .join(" ");
  const focalText = info?.focalLength
    ? (() => {
        const fl = Math.round(info.focalLength);
        return info.focal35mm && info.focal35mm !== fl
          ? `${fl} mm (${t("info.eq35", { mm: info.focal35mm })})`
          : `${fl} mm`;
      })()
    : null;
  const evText = formatEv(info?.exposureBias);
  const exposure = [
    info?.exposure && `${info.exposure} s`,
    info?.fNumber && `f/${+info.fNumber.toFixed(1)}`,
    info?.iso && `ISO ${info.iso}`,
    evText,
  ]
    .filter(Boolean)
    .join(" · ");
  const dimsText =
    info?.width && info?.height
      ? `${info.width} × ${info.height} (${((info.width * info.height) / 1_000_000).toFixed(1)} MP)`
      : null;

  const expProgramMap: Record<number, string> = {
    1: t("info.expProg.manual"),
    2: t("info.expProg.program"),
    3: t("info.expProg.aperture"),
    4: t("info.expProg.shutter"),
    5: t("info.expProg.creative"),
    6: t("info.expProg.action"),
    7: t("info.expProg.portrait"),
    8: t("info.expProg.landscape"),
  };
  const meteringMap: Record<number, string> = {
    1: t("info.metering.average"),
    2: t("info.metering.center"),
    3: t("info.metering.spot"),
    4: t("info.metering.multiSpot"),
    5: t("info.metering.pattern"),
    6: t("info.metering.partial"),
  };
  const expProgramText =
    info?.exposureProgram != null ? expProgramMap[info.exposureProgram] ?? null : null;
  const meteringText =
    info?.meteringMode != null ? meteringMap[info.meteringMode] ?? null : null;
  const shootingModeText = [expProgramText, meteringText].filter(Boolean).join(" · ") || null;

  const rows: [string, string | null | undefined][] = [
    [t("info.camera"), camera],
    [t("info.lens"), info?.lens],
    [t("info.focal"), focalText],
    [t("info.exposure"), exposure],
  ];

  const colorSpaceText =
    info?.colorSpace === 1
      ? "sRGB"
      : info?.colorSpace === 2
        ? "Adobe RGB"
        : info?.colorSpace === 65535
        ? t("info.colorUncalibrated")
        : null;
  const extraRows: [string, string][] = [];
  if (shootingModeText) {
    extraRows.push([t("info.expProgramLabel"), shootingModeText]);
  }
  if (info?.taken) {
    extraRows.push([t("info.taken"), info.taken]);
  }
  if (info?.whiteBalance === 0 || info?.whiteBalance === 1) {
    extraRows.push([
      t("info.wbLabel"),
      info.whiteBalance === 0 ? t("info.wbAuto") : t("info.wbManual"),
    ]);
  }
  if (info?.flashFired !== null && info?.flashFired !== undefined) {
    extraRows.push([
      t("info.flashLabel"),
      info.flashFired ? t("info.flashFired") : t("info.flashOff"),
    ]);
  }
  if (colorSpaceText) {
    extraRows.push([t("info.colorSpaceLabel"), colorSpaceText]);
  }
  if (info?.bodySerial) {
    extraRows.push([t("info.bodySerialLabel"), info.bodySerial]);
  }

  const hasGps = info?.gpsLat != null && info?.gpsLon != null;
  const gpsDisplay = hasGps
    ? `${Math.abs(info.gpsLat!).toFixed(4)}° ${info.gpsLat! >= 0 ? "N" : "S"}, ${Math.abs(info.gpsLon!).toFixed(4)}° ${info.gpsLon! >= 0 ? "E" : "W"}`
    : null;
  const gpsAltText = info?.gpsAlt != null ? `${Math.round(info.gpsAlt)} m` : null;
  const gpsCopyText = hasGps ? `${info.gpsLat!.toFixed(6)}, ${info.gpsLon!.toFixed(6)}` : "";

  const copyGps = () => {
    if (!gpsCopyText) return;
    void navigator.clipboard.writeText(gpsCopyText).then(() => {
      setGpsCopied(true);
      window.setTimeout(() => setGpsCopied(false), 1500);
    });
  };

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      {!entry.isVideo && (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={toggleHistogram}
            aria-expanded={histogramOpen}
            className="flex items-center gap-1 self-start text-xs text-text-tertiary hover:text-text-primary transition-colors"
          >
            {histogramOpen ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
            <span>{t("info.histogram")}</span>
          </button>
          {histogramOpen && (
            <Histogram
              generation={generation}
              idx={idx}
              rotVersion={rotVersion}
              clippingEnabled={clippingEnabled}
              onToggleClipping={onToggleClipping ?? (() => {})}
              onHoverClipping={onHoverClipping}
            />
          )}
        </div>
      )}

      <div className="min-w-0 space-y-1">
        <div
          onDoubleClick={() => copyField(name)}
          className={clsx("truncate text-md font-semibold", copyableCls)}
          title={copyTitle(entry.rel)}
        >
          {name}
        </div>
        <div
          onDoubleClick={() => copyField([dimsText, sizeText, formatText].filter(Boolean).join(" · "))}
          title={copyTitle([dimsText, sizeText, formatText].filter(Boolean).join(" · "))}
          className={clsx("flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-secondary tabular", copyableCls)}
        >
          {dimsText && <span>{dimsText}</span>}
          {sizeText && <span>{sizeText}</span>}
          <span className="text-text-tertiary">{formatText}</span>
        </div>
        {entry.rel.includes("/") && (
          <div
            onDoubleClick={() => copyField(entry.rel.slice(0, entry.rel.lastIndexOf("/")))}
            className={clsx("truncate text-2xs text-text-tertiary", copyableCls)}
            title={copyTitle(entry.rel)}
          >
            {entry.rel.slice(0, entry.rel.lastIndexOf("/"))}
          </div>
        )}
      </div>

      {!entry.isVideo && (
        <>
          <div className="flex items-center gap-2">
            <div className="flex" role="radiogroup" aria-label={t("info.rating")}>
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-label={t("info.stars", { count: n })}
                  className={clsx("px-0.5 text-lg leading-none", n <= mark.rating ? "text-star" : "text-text-tertiary/40 hover:text-text-tertiary")}
                  onClick={() => {
                    if (marksLocked) {
                      onMarksLocked?.();
                      return;
                    }
                    updateMark(idx, { rating: mark.rating === n ? 0 : n });
                  }}
                >
                  ★
                </button>
              ))}
            </div>
            <div className="ml-auto flex gap-1">
              <button
                type="button"
                title={`${t("info.pick")} (P)`}
                aria-pressed={mark.flag === "pick"}
                className={clsx("flex h-7 items-center gap-1 rounded-md px-2 text-sm", mark.flag === "pick" ? "bg-pick/15 text-pick" : "text-text-secondary hover:bg-card-active")}
                onClick={() => {
                  if (marksLocked) {
                    onMarksLocked?.();
                    return;
                  }
                  updateMark(idx, { flag: mark.flag === "pick" ? null : "pick" });
                }}
              >
                <FlagIcon size={ICON.sm} className={mark.flag === "pick" ? "fill-pick" : undefined} />
                {t("info.pick")}
              </button>
              <button
                type="button"
                title={`${t("info.reject")} (X)`}
                aria-pressed={mark.flag === "reject"}
                className={clsx("flex h-7 items-center gap-1 rounded-md px-2 text-sm", mark.flag === "reject" ? "bg-reject/15 text-reject" : "text-text-secondary hover:bg-card-active")}
                onClick={() => {
                  if (marksLocked) {
                    onMarksLocked?.();
                    return;
                  }
                  updateMark(idx, { flag: mark.flag === "reject" ? null : "reject" });
                }}
              >
                <X size={ICON.sm} />
                {t("info.reject")}
              </button>
            </div>
          </div>

          <div className="flex gap-1.5" role="group" aria-label={t("info.label")}>
            {LABELS.map((l, i) => (
              <button
                key={l}
                type="button"
                title={`${t(`labels.${l}`)}${i < 4 ? ` (${i + 6})` : ""}`}
                aria-pressed={mark.label === l}
                className={clsx(
                  `label-${l} h-2.5 flex-1 rounded-sm transition-opacity`,
                  mark.label === l ? "opacity-100 ring-2 ring-accent ring-offset-2 ring-offset-bg-secondary" : "opacity-35 hover:opacity-70",
                )}
                onClick={() => {
                  if (marksLocked) {
                    onMarksLocked?.();
                    return;
                  }
                  toggleLabel(idx, l);
                }}
              />
            ))}
          </div>
        </>
      )}

      {sp && (
        <SuperPickyCard
          sp={sp}
          isEn={i18n.language === "en"}
          onEditSpecies={onEditSpecies}
          onIdentifyBird={onIdentifyBird}
          onCopy={copyField}
        />
      )}
      {aesthetics && <AestheticsCard ae={aesthetics} />}

      <dl className="grid grid-cols-[max-content_1fr] gap-x-2 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="whitespace-nowrap text-text-tertiary">{k}</dt>
            <dd
              onDoubleClick={v ? () => copyField(v) : undefined}
              className={clsx("m-0 min-w-0 truncate", v && copyableCls)}
              title={copyTitle(v)}
            >
              {v || <span className="text-text-tertiary">—</span>}
            </dd>
          </div>
        ))}
        {hasGps && gpsDisplay && (
          <div className="contents">
            <dt className="whitespace-nowrap text-text-tertiary">{t("info.gps")}</dt>
            <dd className="m-0 flex min-w-0 items-center gap-1">
              <button
                type="button"
                title={t("info.openInMaps")}
                onClick={() => void openInMaps(info!.gpsLat!, info!.gpsLon!, name)}
                className="flex min-w-0 flex-1 items-center gap-1 truncate text-left text-select hover:underline"
              >
                <MapPin size={ICON.sm} className="shrink-0" />
                <span className="truncate tabular">
                  {gpsDisplay}
                  {gpsAltText ? ` · ${gpsAltText}` : ""}
                </span>
              </button>
              <button
                type="button"
                title={gpsCopied ? t("send.copied") : t("info.copyGps")}
                onClick={copyGps}
                className="shrink-0 rounded p-0.5 text-text-tertiary hover:bg-surface hover:text-text-primary"
              >
                {gpsCopied ? <Check size={ICON.sm} className="text-success" /> : <Copy size={ICON.sm} />}
              </button>
            </dd>
          </div>
        )}
      </dl>

      {!entry.isVideo && extraRows.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={toggleMoreExif}
            aria-expanded={moreExifOpen}
            className="flex items-center gap-1 self-start text-xs text-text-tertiary hover:text-text-primary transition-colors"
          >
            {moreExifOpen ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
            <span>{t("info.moreExif")}</span>
          </button>
          {moreExifOpen && (
            <dl className="grid grid-cols-[max-content_1fr] gap-x-2 gap-y-1.5 rounded-md bg-bg-primary/60 px-2.5 py-2 text-xs">
              {extraRows.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="whitespace-nowrap text-text-tertiary">{k}</dt>
                  <dd
                    onDoubleClick={() => copyField(v)}
                    className={clsx("m-0 min-w-0 truncate text-text-secondary", copyableCls)}
                    title={copyTitle(v)}
                  >
                    {v}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}

      {!entry.isVideo && (
        <InlineMetaEditor
          generation={generation}
          idx={idx}
          sp={sp ?? null}
          rotVersion={rotVersion}
          onOpenExifEditor={onOpenExifEditor}
        />
      )}

      {copiedText && (
        <div className="pointer-events-none sticky bottom-1 z-20 mx-auto flex max-w-full items-center gap-1.5 rounded-full border border-border-color bg-bg-primary/95 px-2.5 py-1 text-xs text-text-primary shadow-lg">
          <Check size={ICON.xs} className="shrink-0 text-success" />
          <span className="shrink-0 font-medium">{t("send.copied")}</span>
          <span className="truncate text-text-tertiary">{copiedText}</span>
        </div>
      )}
    </div>
  );
}

/** RGB histogram of the grid thumbnail, drawn Lightroom-style (additive). */
function SuperPickyCard({
  sp,
  isEn,
  onEditSpecies,
  onIdentifyBird,
  onCopy,
}: {
  sp: SuperPickyRecord;
  isEn: boolean;
  onEditSpecies?: () => void;
  onIdentifyBird?: () => void;
  onCopy?: (text: string) => void;
}) {
  const { t } = useTranslation();
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const species = isEn ? sp.speciesEn || sp.speciesCn : sp.speciesCn || sp.speciesEn;
  const altSpecies = isEn ? sp.altSpeciesEn || sp.altSpeciesCn : sp.altSpeciesCn || sp.altSpeciesEn;
  const sharp = sp.adjSharpness ?? sp.headSharp;
  const aesthetic = sp.adjTopiq ?? sp.nimaScore;
  const focusColor =
    sp.focusStatus === "BEST"
      ? "bg-success/20 text-success"
      : sp.focusStatus === "GOOD"
        ? "bg-info/20 text-info"
        : sp.focusStatus
          ? "bg-reject/20 text-reject"
          : "";
  const focusLabel =
    sp.focusStatus === "BEST"
      ? t("sp.focusBest")
      : sp.focusStatus === "GOOD"
        ? t("sp.focusGood")
        : sp.focusStatus
          ? t("sp.focusBad")
          : null;

  const metrics: [string, string][] = [];
  if (sharp !== null) metrics.push([t("sp.sharpness"), sharp.toFixed(1)]);
  if (aesthetic !== null) metrics.push([t("sp.aesthetic"), aesthetic.toFixed(2)]);
  if (sp.rarity !== null) metrics.push([t("sp.rarity"), sp.rarity.toFixed(1)]);
  if (sp.aestheticIndex !== null) metrics.push([t("sp.beauty"), sp.aestheticIndex.toFixed(1)]);
  if (sp.burstId !== null) {
    metrics.push([t("sp.burst"), sp.burstPos !== null ? `#${sp.burstId} · ${sp.burstPos}` : `#${sp.burstId}`]);
  }
  if (sp.exposureStatus) metrics.push([t("sp.exposure"), sp.exposureStatus]);

  const speciesActions = (
    <>
      {onIdentifyBird && (
        <button
          type="button"
          onClick={onIdentifyBird}
          title={t("birdid.title")}
          aria-label={t("birdid.title")}
          className="rounded p-0.5 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
        >
          <Bird size={ICON.xs} />
        </button>
      )}
      {onEditSpecies && (
        <button
          type="button"
          onClick={onEditSpecies}
          title={t("spSpecies.edit")}
          aria-label={t("spSpecies.edit")}
          className="rounded p-0.5 text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary"
        >
          <Pencil size={ICON.xs} />
        </button>
      )}
    </>
  );

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border-color bg-bg-primary/60 p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold tracking-wider text-text-tertiary uppercase">{t("sp.sectionTitle")}</span>
        {sp.iucn && (
          <span
            className={clsx(
              "rounded px-1.5 py-px text-2xs font-semibold",
              ["CR", "EN", "VU"].some((c) => sp.iucn?.startsWith(c))
                ? "bg-warning/20 text-warning"
                : "bg-bg-tertiary text-text-secondary",
            )}
          >
            IUCN {sp.iucn}
          </span>
        )}
      </div>

      {species ? (
        <div className="flex items-center justify-between gap-1.5">
          <span
            onDoubleClick={() => onCopy?.(species)}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 truncate rounded px-1 -mx-1 text-sm font-semibold text-text-primary hover:bg-surface/80 transition-colors"
            title={`${species} · ${t("info.doubleClickCopy")}`}
          >
            <span className="truncate">{species}</span>
            {sp.speciesLocked && (
              <span
                className="shrink-0 text-text-tertiary"
                title={t("sp.lockedHint")}
                aria-label={t("sp.lockedHint")}
              >
                <Lock size={ICON.xs} />
              </span>
            )}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {sp.speciesConf !== null && (
              <span className="tabular text-xs text-text-tertiary">
                {Math.round(sp.speciesConf <= 1 ? sp.speciesConf * 100 : sp.speciesConf)}%
              </span>
            )}
            {speciesActions}
          </div>
        </div>
      ) : altSpecies ? (
        <div className="flex items-center justify-between gap-1.5 text-text-tertiary">
          <span
            onDoubleClick={() => onCopy?.(altSpecies)}
            className="min-w-0 cursor-pointer truncate rounded px-1 -mx-1 italic hover:bg-surface/80 hover:text-text-secondary transition-colors"
            title={`${altSpecies} · ${t("info.doubleClickCopy")}`}
          >
            <span className="mr-1 not-italic rounded bg-bg-tertiary/80 px-1 py-px text-2xs text-text-tertiary">
              {t("sp.candidatePrefix")}
            </span>
            {altSpecies}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {sp.altConf !== null && (
              <span className="tabular text-xs text-text-tertiary">
                {Math.round(sp.altConf <= 1 ? sp.altConf * 100 : sp.altConf)}%
              </span>
            )}
            {speciesActions}
          </div>
        </div>
      ) : !sp.hasBird ? (
        <div className="flex items-center justify-between gap-1.5 text-text-tertiary">
          <span>{t("sp.noBird")}</span>
          <div className="flex shrink-0 items-center gap-1">{speciesActions}</div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-1.5 text-text-tertiary">
          <span>{t("sp.unidentified")}</span>
          <div className="flex shrink-0 items-center gap-1">{speciesActions}</div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {sp.picked && (
          <span className="inline-flex items-center gap-1 rounded bg-warning/20 px-1.5 py-0.5 text-xs font-medium text-warning">
            <Crown size={ICON.xs} />
            {t("sp.picked")}
          </span>
        )}
        {sp.isFlying && (
          <span className="inline-flex items-center gap-1 rounded bg-info/20 px-1.5 py-0.5 text-xs font-medium text-info">
            <Feather size={ICON.xs} />
            {t("sp.flying")}
          </span>
        )}
        {focusLabel && (
          <span className={clsx("rounded px-1.5 py-0.5 text-xs font-medium", focusColor)}>
            {focusLabel}
          </span>
        )}
      </div>

      {metrics.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          {metrics.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-1">
              <dt className="text-text-tertiary">{k}</dt>
              <dd
                onDoubleClick={() => onCopy?.(`${k}: ${v}`)}
                title={`${k}: ${v} · ${t("info.doubleClickCopy")}`}
                className="tabular m-0 cursor-pointer rounded px-1 -mx-1 font-medium text-text-primary hover:bg-surface/80 transition-colors"
              >
                {v}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {sp.caption && (
        <button
          type="button"
          onClick={() => setCaptionExpanded((v) => !v)}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onCopy?.(sp.caption!);
          }}
          aria-expanded={captionExpanded}
          title={t("info.doubleClickCopy")}
          className={clsx(
            "m-0 w-full cursor-pointer border-t border-border-color pt-1.5 text-left text-xs leading-relaxed text-text-secondary whitespace-pre-wrap hover:text-text-primary transition-colors",
            !captionExpanded && "line-clamp-2",
          )}
        >
          {sp.caption}
        </button>
      )}
    </div>
  );
}

const PROB_COLORS = [
  "bg-success",
  "bg-info",
  "bg-warning",
  "bg-speed-orange",
  "bg-reject",
];

function AestheticsCard({ ae }: { ae: AestheticsRecord }) {
  const { t } = useTranslation();
  const levels = t("aesthetics.levels", { returnObjects: true }) as string[];
  const iaa = ae.iaaScore * 100;
  const iqa = ae.iqaScore * 100;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border-color bg-bg-primary/60 p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-2xs font-semibold tracking-wider text-warning uppercase">
          <Sparkles size={ICON.xs} />
          {t("aesthetics.cardTitle")}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded bg-bg-secondary/70 px-2 py-1.5">
          <div className="text-2xs text-text-tertiary">{t("aesthetics.iaaLabel")}</div>
          <div className={clsx("tabular text-base font-semibold", iaa >= 75 ? "text-warning" : "text-text-primary")}>
            {iaa.toFixed(1)}
            <span className="ml-0.5 text-2xs font-normal text-text-tertiary">/ 100</span>
          </div>
        </div>
        <div className="rounded bg-bg-secondary/70 px-2 py-1.5">
          <div className="text-2xs text-text-tertiary">{t("aesthetics.iqaLabel")}</div>
          <div className="tabular text-base font-semibold text-text-primary">
            {iqa.toFixed(1)}
            <span className="ml-0.5 text-2xs font-normal text-text-tertiary">/ 100</span>
          </div>
        </div>
      </div>
      <div
        className="flex h-1.5 w-full overflow-hidden rounded-full bg-bg-secondary"
        title={ae.iaaProbs
          .map((p, i) => `${Array.isArray(levels) ? (levels[i] ?? "") : ""}: ${(p * 100).toFixed(1)}%`)
          .join(" · ")}
      >
        {ae.iaaProbs.map((p, i) => (
          <div key={i} className={PROB_COLORS[i]} style={{ width: `${Math.max(0, p * 100)}%` }} />
        ))}
      </div>
      <div className="truncate font-mono text-2xs text-text-tertiary" title={ae.modelId}>
        {ae.modelId}
      </div>
    </div>
  );
}

/** Compact read-only metadata block in InfoPanel; double-click any field to edit inline. */
function InlineMetaEditor({
  generation,
  idx,
  sp,
  rotVersion,
  onOpenExifEditor,
}: {
  generation: number;
  idx: number;
  sp: SuperPickyRecord | null;
  rotVersion: number;
  onOpenExifEditor?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const preferTw = i18n.language === "zh-TW";
  const [metaOpen, setMetaOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem(META_OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggleMetaOpen = () => {
    setMetaOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(META_OPEN_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const [meta, setMeta] = useState<BatchMetaSummary | null>(null);
  const [editing, setEditing] = useState<"title" | "description" | "keywords" | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState("");
  const [keywords, setKeywords] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState("");
  const [spHits, setSpHits] = useState<SpeciesRefInfo[]>([]);
  const [savedFlash, setSavedFlash] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);
  const spSeq = useRef(0);

  const flashSaved = () => {
    setSaveErr(null);
    setSavedFlash(true);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      setSavedFlash(false);
      flashTimer.current = null;
    }, 1400);
  };

  useEffect(() => {
    return () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    };
  }, []);

  useEffect(() => {
    let live = true;
    setEditing(null);
    setSaveErr(null);
    setTagInput("");
    setSpHits([]);
    const timer = window.setTimeout(() => {
      void metaReadBatch(generation, [idx])
        .then((res) => {
          if (!live) return;
          setMeta(res);
          setTitleDraft(res.title ?? "");
          setDescDraft(res.description ?? "");
          setKeywords(res.keywordsCommon);
        })
        .catch(() => {});
    }, INFO_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [generation, idx, rotVersion]);

  useEffect(() => {
    if (editing !== "keywords") {
      setSpHits([]);
      return;
    }
    const q = tagInput.trim();
    if (!q || q.includes(",") || q.includes("，")) {
      setSpHits([]);
      return;
    }
    const seq = ++spSeq.current;
    const timer = window.setTimeout(() => {
      searchSpeciesRef(q)
        .then((rows) => {
          if (seq === spSeq.current) setSpHits(rows.slice(0, 6));
        })
        .catch(() => {
          if (seq === spSeq.current) setSpHits([]);
        });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [editing, tagInput]);

  const applyOne = async (patch: Parameters<typeof metaApplyXmp>[0]["patch"]) => {
    try {
      const res = await metaApplyXmp({ generation, indices: [idx], patch });
      if (res.failed.length > 0) {
        setSaveErr(res.failed[0].message);
      } else {
        flashSaved();
      }
    } catch (e) {
      setSaveErr(errorText(e));
    }
  };

  const commitTitle = () => {
    const next = titleDraft.trim();
    const prev = (meta?.title ?? "").trim();
    setEditing(null);
    if (next === prev) return;
    setMeta((m) => (m ? { ...m, title: next || null } : m));
    void applyOne({ title: next });
  };

  const commitDescription = () => {
    const next = descDraft.trim();
    const prev = (meta?.description ?? "").trim();
    setEditing(null);
    if (next === prev) return;
    setMeta((m) => (m ? { ...m, description: next || null } : m));
    void applyOne({ description: next });
  };

  const addTags = (raw: string) => {
    const items = parseKeywordsInput(raw).filter((k) => !keywords.includes(k));
    setTagInput("");
    setSpHits([]);
    if (items.length === 0) return;
    setKeywords((cur) => [...cur, ...items]);
    void applyOne({ keywords: { mode: "append", items } });
  };

  const removeTag = (kw: string) => {
    setKeywords((cur) => cur.filter((k) => k !== kw));
    void applyOne({ keywords: { mode: "remove", items: [kw] } });
  };

  const pickSpecies = (species: SpeciesRefInfo) => {
    const add = speciesToKeywords(species, preferTw).filter((k) => !keywords.includes(k));
    const curTitle = (meta?.title ?? "").trim();
    const nextTitle = curTitle ? undefined : speciesToTitle(species, preferTw);
    setTagInput("");
    setSpHits([]);
    if (add.length > 0) setKeywords((cur) => [...cur, ...add]);
    if (nextTitle) {
      setTitleDraft(nextTitle);
      setMeta((m) => (m ? { ...m, title: nextTitle } : m));
    }
    if (add.length > 0 || nextTitle) {
      void applyOne({
        ...(nextTitle ? { title: nextTitle } : {}),
        ...(add.length > 0 ? { keywords: { mode: "append", items: add } } : {}),
      });
    }
  };

  const spPatch = sp ? buildSuperPickyPatch(sp, DEFAULT_SP_SYNC_OPTIONS) : null;
  const applySpInline = () => {
    if (!spPatch) return;
    if (spPatch.title) {
      setTitleDraft(spPatch.title);
      setMeta((m) => (m ? { ...m, title: spPatch.title ?? null } : m));
    }
    if (spPatch.keywords && spPatch.keywords.items.length > 0) {
      setKeywords((cur) => {
        const next = [...cur];
        for (const k of spPatch.keywords!.items) {
          if (!next.includes(k)) next.push(k);
        }
        return next;
      });
    }
    void applyOne(spPatch);
  };

  const inputCls =
    "w-full rounded border border-accent bg-bg-primary px-2 py-1 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none";
  const editableCellCls =
    "m-0 min-w-0 cursor-text rounded px-1 -mx-1 hover:bg-surface/80 transition-colors";

  const authorText = [meta?.creator, meta?.rights].filter(Boolean).join(" · ");
  const locationParts = [meta?.country, meta?.state, meta?.city, meta?.location]
    .map((s) => s?.trim())
    .filter((s): s is string => Boolean(s));
  const locationText = [...new Set(locationParts)].join(" · ");
  const hasAnyMeta = Boolean(meta?.title || meta?.description || keywords.length > 0 || authorText || locationText);

  return (
    <div className="flex flex-col gap-2 border-t border-border-color pt-2.5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={toggleMetaOpen}
          aria-expanded={metaOpen}
          className="flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-text-primary transition-colors"
        >
          {metaOpen ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
          <Tag size={ICON.xs} />
          <span>{t("info.metadata")}</span>
          {!metaOpen && keywords.length > 0 && (
            <span className="tabular text-2xs text-text-tertiary">({keywords.length})</span>
          )}
          {!metaOpen && keywords.length === 0 && hasAnyMeta && (
            <span className="h-1.5 w-1.5 rounded-full bg-accent" />
          )}
          {savedFlash && (
            <span className="inline-flex items-center gap-0.5 text-success">
              <Check size={ICON.xs} />
              {t("info.metaSaved")}
            </span>
          )}
        </button>
        <div className="flex items-center gap-1">
          {spPatch && (
            <button
              type="button"
              onClick={applySpInline}
              title={t("info.fillFromSp")}
              className="rounded p-1 text-warning hover:bg-surface transition-colors"
            >
              <Sparkles size={ICON.xs} />
            </button>
          )}
          {onOpenExifEditor && (
            <button
              type="button"
              onClick={onOpenExifEditor}
              title={t("exifEditor.toolbarBtn")}
              className="rounded p-1 text-text-tertiary hover:bg-surface hover:text-text-primary transition-colors"
            >
              <SlidersHorizontal size={ICON.xs} />
            </button>
          )}
        </div>
      </div>

      {metaOpen && (
      <dl className="grid grid-cols-[max-content_1fr] gap-x-2 gap-y-1.5 text-sm">
        {/* Title */}
        <dt className="whitespace-nowrap pt-0.5 text-text-tertiary">{t("info.metaTitle")}</dt>
        {editing === "title" ? (
          <dd className="m-0 min-w-0">
            <input
              type="text"
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setTitleDraft(meta?.title ?? "");
                  setEditing(null);
                }
              }}
              placeholder={t("exifEditor.titlePlaceholder")}
              className={inputCls}
            />
          </dd>
        ) : (
          <dd
            onDoubleClick={() => {
              setTitleDraft(meta?.title ?? "");
              setEditing("title");
            }}
            title={t("info.doubleClickEdit")}
            className={clsx(editableCellCls, "truncate")}
          >
            {meta?.title ? (
              meta.title
            ) : (
              <span className="text-text-tertiary">—</span>
            )}
          </dd>
        )}

        {/* Description */}
        <dt className="whitespace-nowrap pt-0.5 text-text-tertiary">{t("info.metaDesc")}</dt>
        {editing === "description" ? (
          <dd className="m-0 min-w-0">
            <textarea
              rows={2}
              autoFocus
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              onBlur={commitDescription}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  commitDescription();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setDescDraft(meta?.description ?? "");
                  setEditing(null);
                }
              }}
              placeholder={t("exifEditor.descriptionPlaceholder")}
              className={clsx(inputCls, "resize-y")}
            />
          </dd>
        ) : (
          <dd
            onDoubleClick={() => {
              setDescDraft(meta?.description ?? "");
              setEditing("description");
            }}
            title={t("info.doubleClickEdit")}
            className={clsx(editableCellCls, "line-clamp-2 break-words")}
          >
            {meta?.description ? (
              meta.description
            ) : (
              <span className="text-text-tertiary">—</span>
            )}
          </dd>
        )}

        {/* Keywords */}
        <dt className="whitespace-nowrap pt-0.5 text-text-tertiary">{t("info.metaKeywords")}</dt>
        {editing === "keywords" ? (
          <dd className="m-0 min-w-0 space-y-1.5">
            {keywords.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {keywords.map((kw) => (
                  <span
                    key={kw}
                    className="inline-flex items-center gap-1 rounded border border-border-color bg-bg-primary px-1.5 py-0.5 text-xs text-text-primary"
                  >
                    <span className="max-w-32 truncate">{kw}</span>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => removeTag(kw)}
                      className="text-text-tertiary hover:text-reject"
                    >
                      <X size={ICON.xs} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="relative">
              <input
                type="text"
                autoFocus
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (tagInput.trim()) addTags(tagInput);
                    else setEditing(null);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setTagInput("");
                    setSpHits([]);
                    setEditing(null);
                  }
                }}
                onBlur={() => {
                  if (tagInput.trim()) addTags(tagInput);
                  setEditing(null);
                }}
                placeholder={t("info.addTagPlaceholder")}
                className={clsx(inputCls, "pr-7")}
              />
              {tagInput.trim() && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => addTags(tagInput)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-text-secondary hover:bg-surface"
                >
                  <Plus size={ICON.xs} />
                </button>
              )}
            </div>
            {spHits.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded border border-border-color bg-bg-primary divide-y divide-border-color">
                {spHits.map((s) => {
                  const zh = preferTw ? (s.zhTw ?? s.zh) : (s.zh ?? s.zhTw);
                  return (
                    <button
                      key={s.classId}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickSpecies(s)}
                      className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs hover:bg-surface"
                    >
                      <Bird size={ICON.xs} className="shrink-0 text-success" />
                      <span className="truncate font-medium text-text-primary">{zh || s.en}</span>
                      {zh && <span className="truncate text-text-tertiary">{s.en}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </dd>
        ) : (
          <dd
            onDoubleClick={() => setEditing("keywords")}
            title={t("info.doubleClickEdit")}
            className={clsx(editableCellCls, "break-words")}
          >
            {keywords.length > 0 ? (
              keywords.join(", ")
            ) : (
              <span className="text-text-tertiary">—</span>
            )}
          </dd>
        )}

        {/* Author / Location (read-only summary; double-click opens full editor) */}
        {authorText && (
          <>
            <dt className="whitespace-nowrap text-text-tertiary">{t("info.metaAuthor")}</dt>
            <dd
              onDoubleClick={onOpenExifEditor}
              title={authorText}
              className={clsx(editableCellCls, "truncate")}
            >
              {authorText}
            </dd>
          </>
        )}
        {locationText && (
          <>
            <dt className="whitespace-nowrap text-text-tertiary">{t("info.metaLocation")}</dt>
            <dd
              onDoubleClick={onOpenExifEditor}
              title={locationText}
              className={clsx(editableCellCls, "truncate")}
            >
              {locationText}
            </dd>
          </>
        )}
      </dl>
      )}

      {saveErr && <div className="text-xs text-reject">{saveErr}</div>}
    </div>
  );
}
