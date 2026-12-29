/** 快速导出的「按鸟裁剪」（支持批量比例与留白松紧）/ "Crop to bird" in Quick Export (batch aspect ratio & framing). */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird } from "lucide-react";
import clsx from "clsx";
import { quickExportBirdCrops, type SuperPickyRecord } from "../api";
import { errorText } from "../errorText";
import {
  BIRD_CROP_FRAMINGS,
  BIRD_CROP_RATIOS,
  resolveBirdCropAspect,
  resolveBirdCropRoom,
  type BirdCropFramingId,
  type BirdCropRatioId,
  type Crops,
} from "../export/birdCrop";
import { ICON } from "../ui";

export interface BirdCrops {
  /** 所选照片里有能裁剪的鸟 / Some selected photo has a bird to crop to. */
  available: boolean;
  on: boolean;
  toggle: () => void;
  /** 批量裁切比例（original = 原图比例）/ Batch crop aspect ratio preset. */
  ratioId: BirdCropRatioId;
  setRatioId: (id: BirdCropRatioId) => void;
  /** 批量四周留白松紧（standard = 默认 0.35）/ Batch framing/padding preset. */
  framingId: BirdCropFramingId;
  setFramingId: (id: BirdCropFramingId) => void;
  /** 预览用的裁剪框；没打开或还没算好时为 null / Crops for the preview; null while off or loading. */
  crops: Crops | null;
  /** 导出用的裁剪框，会等它算好；没打开时为 null / Crops for the export, once ready; null while off. */
  load: () => Promise<Crops | null>;
}

/**
 * 按鸟裁剪的状态。网格裁剪默认开启但只是显示；导出默认保留整张，由用户打开。
 * State of the bird crops. Grid crops are display only, so exports start with the whole photo.
 */
export function useBirdCrops({
  generation,
  photoIndices,
  spRecords,
  onError,
}: {
  generation: number;
  photoIndices: number[];
  spRecords: (SuperPickyRecord | null)[] | null;
  onError: (message: string) => void;
}): BirdCrops {
  const [wanted, setWanted] = useState(false);
  const [ratioId, setRatioId] = useState<BirdCropRatioId>("original");
  const [framingId, setFramingId] = useState<BirdCropFramingId>("standard");
  const [crops, setCrops] = useState<Crops | null>(null);
  const available = useMemo(() => photoIndices.some((i) => spRecords?.[i]?.birdCrop), [photoIndices, spRecords]);
  const active = available && wanted;

  const aspect = resolveBirdCropAspect(ratioId);
  const room = resolveBirdCropRoom(framingId);

  // 裁剪框由后端按保头构图规则算出；相同参数下一次请求，预览和导出共用。
  // One request per (photos, aspect, room), shared by preview and export so both match exactly.
  const request = useRef<Promise<Crops> | null>(null);
  const fetchCrops = useCallback((): Promise<Crops> => {
    request.current ??= quickExportBirdCrops(generation, photoIndices, aspect, room).then(
      (list) => Object.fromEntries(list.flatMap((c, i) => (c ? [[photoIndices[i], c] as const] : []))),
      (e) => {
        request.current = null; // allow a retry
        throw e;
      },
    );
    return request.current;
  }, [generation, photoIndices, aspect, room]);

  useEffect(() => {
    request.current = null;
  }, [fetchCrops]);

  useEffect(() => {
    if (!active) {
      setCrops(null);
      return;
    }
    let alive = true;
    fetchCrops().then(
      (c) => alive && setCrops(c),
      (e) => alive && onError(errorText(e)),
    );
    return () => {
      alive = false;
    };
  }, [active, fetchCrops, onError]);

  return {
    available,
    on: wanted,
    toggle: () => setWanted((v) => !v),
    ratioId,
    setRatioId,
    framingId,
    setFramingId,
    crops: active ? crops : null,
    load: async () => (active ? fetchCrops() : null),
  };
}

/** 「按鸟裁剪」按钮及批量比例 / 留白松紧选择；所选照片没有鸟框时不显示。 */
export function BirdCropOption({
  birds,
  disabled,
  onToggle,
}: {
  birds: BirdCrops;
  disabled: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  if (!birds.available) return null;
  return (
    <div className="inline-flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-pressed={birds.on}
        title={t("quickExport.birdCropHint")}
        disabled={disabled}
        onClick={onToggle}
        className={clsx(
          "inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors",
          birds.on
            ? "bg-accent text-button-text"
            : "border border-border-color bg-bg-secondary text-text-secondary hover:text-text-primary",
        )}
      >
        <Bird size={ICON.xs} />
        <span>{t("quickExport.birdCrop")}</span>
      </button>
      {birds.on && (
        <>
          <select
            disabled={disabled}
            value={birds.ratioId}
            aria-label={t("quickExport.birdCropRatioLabel")}
            title={t("quickExport.birdCropRatioLabel")}
            onChange={(e) => birds.setRatioId(e.target.value as BirdCropRatioId)}
            className="rounded border border-border-color bg-bg-secondary px-1.5 py-0.5 text-2xs text-text-primary"
          >
            {BIRD_CROP_RATIOS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.id === "original" ? t("quickExport.ratioOriginal") : preset.id}
              </option>
            ))}
          </select>
          <select
            disabled={disabled}
            value={birds.framingId}
            aria-label={t("quickExport.birdCropFramingLabel")}
            title={t("quickExport.birdCropFramingLabel")}
            onChange={(e) => birds.setFramingId(e.target.value as BirdCropFramingId)}
            className="rounded border border-border-color bg-bg-secondary px-1.5 py-0.5 text-2xs text-text-primary"
          >
            {BIRD_CROP_FRAMINGS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {t(`quickExport.birdCropFraming.${preset.id}`)}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}
