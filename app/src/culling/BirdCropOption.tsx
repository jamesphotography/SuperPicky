/** 快速导出的「按鸟裁剪」/ "Crop to bird" in Quick Export. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird } from "lucide-react";
import clsx from "clsx";
import { quickExportBirdCrops, type SuperPickyRecord } from "../api";
import { errorText } from "../errorText";
import type { Crops } from "../export/birdCrop";
import { ICON } from "../ui";

export interface BirdCrops {
  /** 所选照片里有能裁剪的鸟 / Some selected photo has a bird to crop to. */
  available: boolean;
  on: boolean;
  toggle: () => void;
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
  const [crops, setCrops] = useState<Crops | null>(null);
  const available = useMemo(() => photoIndices.some((i) => spRecords?.[i]?.birdCrop), [photoIndices, spRecords]);
  const active = available && wanted;

  // 裁剪框由后端按网格同一规则算出；一次请求，预览和导出共用。
  // One request, shared by the preview and the export, so neither can use a different crop.
  const request = useRef<Promise<Crops> | null>(null);
  const fetchCrops = useCallback((): Promise<Crops> => {
    request.current ??= quickExportBirdCrops(generation, photoIndices).then(
      (list) => Object.fromEntries(list.flatMap((c, i) => (c ? [[photoIndices[i], c] as const] : []))),
      (e) => {
        request.current = null; // allow a retry
        throw e;
      },
    );
    return request.current;
  }, [generation, photoIndices]);
  useEffect(() => {
    request.current = null;
    setCrops(null);
  }, [fetchCrops]);
  useEffect(() => {
    if (!active) return;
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
    crops: active ? crops : null,
    load: async () => (active ? fetchCrops() : null),
  };
}

/** 「按鸟裁剪」按钮；所选照片没有鸟框时不显示 / The button; hidden when no selected photo has a bird. */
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
  );
}
