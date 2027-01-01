import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { listen } from "@tauri-apps/api/event";
import clsx from "clsx";
import { Check, CheckCircle2, MapPin, Star, TreePine, Undo2, X } from "lucide-react";
import type { Language } from "../i18n";
import { useUiScale } from "../settings";
import { Button, ErrorBanner, IconButton, ICON, Switch } from "../ui";
import {
  atlasCancelRecords,
  atlasCommitRecords,
  atlasErrorText,
  atlasPlanRecords,
  atlasRegionList,
  atlasUndoRecordBatch,
  culledConfidence,
  culledBirdUrl,
  formatShortDate,
  regionDisplayName,
  speciesName,
  type BatchRecordResult,
  type RecordPlan,
  type RegionInfo,
} from "./atlasApi";
import { batchItems, batchRows, checkNewOnly, resetChecks, speciesSummary, withSpecies, type BatchRow } from "./recordBatch";
import { SpeciesPicker } from "./SpeciesPicker";
import { useEscape } from "./escLayers";

/** 一个选片文件夹（或它的上级），或直接选中的照片 / A culled folder or one above it, or chosen photos. */
export type RecordSource = { folder: string } | { paths: string[] };

interface Props {
  /** 每次打开传新对象 / A new object for each opening. */
  source: RecordSource;
  /** 收录或撤销之后，图鉴内容变了 / The atlas changed, by recording or undoing. */
  onChanged?: () => void;
  onClose: () => void;
}

const ROW_HEIGHT = 76;
/** 出错的照片最多列几张 / Most failures listed. */
const SHOWN_ERRORS = 5;

export function RecordBatchDialog({ source, onChanged, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [plan, setPlan] = useState<RecordPlan | null>(null);
  const [rows, setRows] = useState<BatchRow[]>([]);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [region, setRegion] = useState("");
  const [doubtfulOnly, setDoubtfulOnly] = useState(false);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<BatchRecordResult | null>(null);
  const [undone, setUndone] = useState<number | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saving = progress !== null;

  useEffect(() => {
    let alive = true;
    atlasPlanRecords("folder" in source ? source.folder : null, "paths" in source ? source.paths : [])
      .then((p) => {
        if (!alive || !p) return;
        setPlan(p);
        setRows(batchRows(p.items));
      })
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    atlasRegionList()
      .then((list) => alive && setRegions(list))
      .catch(() => {});
    const un = listen<{ done: number; total: number }>("atlas-record-progress", (e) =>
      setProgress((p) => p && e.payload),
    );
    return () => {
      alive = false;
      // 关掉窗口就不再读下去 / Closing stops the reading.
      void atlasCancelRecords().catch(() => {});
      void un.then((f) => f());
    };
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps

  useEscape(true, () => {
    if (!saving && !undoing) onClose();
  });
  useEscape(zoom !== null, () => setZoom(null));

  const lit = useMemo(() => new Set(plan?.litClassIds), [plan]);
  const shown = useMemo(() => (doubtfulOnly ? rows.filter((r) => r.doubtful) : rows), [rows, doubtfulOnly]);
  const checked = rows.filter((r) => r.checked);
  const summary = speciesSummary(checked, lit);

  const listRef = useRef<HTMLDivElement>(null);
  const rowHeight = Math.round(ROW_HEIGHT * useUiScale());
  const v = useVirtualizer({
    count: shown.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => rowHeight,
    overscan: 6,
  });

  const change = (path: string, f: (r: BatchRow) => BatchRow) =>
    setRows((prev) => prev.map((r) => (r.photoPath === path ? f(r) : r)));

  const record = async (chosen: readonly BatchRow[]) => {
    if (chosen.length === 0 || saving) return;
    setProgress({ done: 0, total: chosen.length });
    setError(null);
    try {
      setResult(await atlasCommitRecords(batchItems(chosen, region)));
      onChanged?.();
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setProgress(null);
    }
  };

  const undo = async () => {
    if (!result) return;
    setUndoing(true);
    setError(null);
    try {
      setUndone(await atlasUndoRecordBatch(result.batchId));
      onChanged?.();
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setUndoing(false);
    }
  };

  const regionName = (r: BatchRow) => regionDisplayName(r.region ?? r.country ?? region, regions, lang);

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        onMouseDown={(e) => e.target === e.currentTarget && plan === null && onClose()}
      >
        <div
          role="dialog"
          aria-label={t("atlas.batch.title")}
          className="flex max-h-[88vh] w-[52rem] max-w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
                <TreePine size={ICON.md} className="shrink-0 text-pick" />
                {t("atlas.batch.title")}
              </h2>
              <p className="text-xs text-text-secondary">{t("atlas.batch.desc")}</p>
            </div>
            <IconButton icon={X} label={t("atlas.close")} disabled={saving || undoing} onClick={onClose} />
          </div>

          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

          {result ? (
            <>
              <div className="flex flex-col gap-1.5 rounded-lg bg-bg-primary/60 p-4 text-sm text-text-primary">
                <span className="flex items-center gap-2 font-medium">
                  <CheckCircle2 size={ICON.md} className="shrink-0 text-pick" />
                  {undone !== null
                    ? t("atlas.batch.undone", { count: undone })
                    : t("atlas.batch.done", { count: result.recorded, species: result.newSpecies })}
                </span>
                {undone === null && result.cancelled && <span className="text-text-secondary">{t("atlas.batch.stopped")}</span>}
                {undone === null && result.alreadyExisted > 0 && (
                  <span className="text-text-secondary">{t("atlas.batch.doneAlready", { count: result.alreadyExisted })}</span>
                )}
                {result.errors.length > 0 && (
                  <div className="text-warning">
                    {t("atlas.batch.doneErrors", { count: result.errors.length })}
                    {result.errors.slice(0, SHOWN_ERRORS).map((e, i) => (
                      <div key={i} className="text-xs break-all">{atlasErrorText(e, t)}</div>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2">
                {undone === null && result.recorded > 0 && (
                  <Button variant="ghost" icon={Undo2} disabled={undoing} onClick={() => void undo()}>
                    {t("atlas.batch.undo")}
                  </Button>
                )}
                <Button variant="primary" disabled={undoing} onClick={onClose}>
                  {t("atlas.batch.finish")}
                </Button>
              </div>
            </>
          ) : !plan ? (
            !error && <p className="py-10 text-center text-sm text-text-secondary">{t("atlas.batch.reading")}</p>
          ) : (
            <>
              {(plan.unreadable.length > 0 || plan.skippedPhotos > 0) && (
                <div className="flex flex-col gap-0.5 text-xs">
                  {plan.unreadable.length > 0 && (
                    <span className="break-all text-warning">
                      {t("atlas.batch.unreadable", { count: plan.unreadable.length, path: plan.unreadable[0] })}
                    </span>
                  )}
                  {plan.skippedPhotos > 0 && (
                    <span className="text-text-secondary">
                      {t("atlas.batch.skipped", { count: plan.skippedPhotos })}
                      {plan.unknownNames.length > 0 && ` ${t("atlas.batch.unknown", { names: plan.unknownNames.slice(0, 5).join(", ") })}`}
                    </span>
                  )}
                </div>
              )}

              {rows.length === 0 ? (
                <p className="py-10 text-center text-sm text-text-secondary">{t("atlas.batch.nothing")}</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 rounded-lg bg-bg-primary/60 p-2.5 text-xs">
                    <MapPin size={ICON.sm} className="text-text-secondary" />
                    <span className="text-text-secondary">{t("atlas.batch.region")}</span>
                    <select
                      value={region}
                      disabled={saving}
                      onChange={(e) => setRegion(e.target.value)}
                      className="h-8 max-w-[14rem] rounded-md border border-border-color bg-bg-primary pl-2 text-xs text-text-primary"
                    >
                      <option value="">{t("atlas.ingest.batchRegionNone")}</option>
                      {regions.map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.parent ? "  ↳ " : ""}
                          {lang === "en" ? r.nameEn : r.nameZh} ({r.code})
                        </option>
                      ))}
                    </select>
                    <div className="flex-1" />
                    <Button size="sm" variant="ghost" disabled={saving} onClick={() => setRows((p) => checkNewOnly(p, lit))}>
                      {t("atlas.batch.newOnly")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={saving} onClick={() => setRows(resetChecks)}>
                      {t("atlas.batch.reset")}
                    </Button>
                    <Switch checked={doubtfulOnly} onChange={setDoubtfulOnly} label={t("atlas.batch.doubtfulOnly")} />
                  </div>

                  <div ref={listRef} className="h-[55vh] min-h-0 overflow-y-auto">
                    <div className="relative" style={{ height: v.getTotalSize() }}>
                      {v.getVirtualItems().map((vi) => {
                        const r = shown[vi.index];
                        const name = speciesName(r.species, lang);
                        return (
                          <div
                            key={r.photoPath}
                            className={clsx(
                              "absolute inset-x-0 flex items-center gap-3 border-b border-border-color px-2 text-sm",
                              !r.checked && "opacity-70",
                            )}
                            style={{ height: rowHeight, top: vi.start }}
                          >
                            <input
                              type="checkbox"
                              aria-label={name}
                              checked={r.checked}
                              disabled={saving}
                              onChange={() => change(r.photoPath, (x) => ({ ...x, checked: !x.checked }))}
                              className="h-4 w-4 shrink-0 accent-accent"
                            />
                            <button
                              type="button"
                              aria-label={t("atlas.batch.zoom", { name: r.fileName })}
                              onClick={() => setZoom(r.photoPath)}
                              className="h-16 w-20 shrink-0 overflow-hidden rounded-md bg-bg-primary"
                            >
                              <img src={culledBirdUrl(r.photoPath)} alt="" className="h-full w-full object-cover" />
                            </button>
                            <div className="flex min-w-0 flex-1 flex-col">
                              <button
                                type="button"
                                disabled={saving}
                                title={t("atlas.batch.changeSpecies")}
                                onClick={() => setPickerFor(r.photoPath)}
                                className="truncate text-left font-medium text-text-primary hover:text-accent"
                              >
                                {name}
                              </button>
                              <span className="truncate text-xs text-text-tertiary" title={r.photoPath}>
                                {r.fileName}
                                {r.photos > 1 && ` · ${t("atlas.batch.photos", { count: r.photos })}`}
                              </span>
                            </div>
                            <span className="flex w-12 shrink-0 items-center gap-0.5 text-xs text-text-secondary">
                              <Star size={ICON.xs} />
                              {Math.max(0, r.rating)}
                            </span>
                            <div className="flex w-36 shrink-0 flex-col text-xs text-text-secondary">
                              <span>{formatShortDate(r.shotAt) || "—"}</span>
                              <span className="truncate">{regionName(r) || t("atlas.batch.noRegion")}</span>
                            </div>
                            <span
                              className={clsx(
                                "w-28 shrink-0 text-right text-xs",
                                r.alreadyRecorded
                                  ? "text-text-tertiary"
                                  : r.doubtful
                                    ? "text-warning"
                                    : lit.has(r.species.classId)
                                      ? "text-text-secondary"
                                      : "font-medium text-pick",
                              )}
                            >
                              {r.alreadyRecorded
                                ? t("atlas.batch.already")
                                : r.doubtful
                                  ? t("atlas.batch.doubtful") + culledConfidence(r.confidence)
                                  : lit.has(r.species.classId)
                                    ? t("atlas.batch.litBefore")
                                    : t("atlas.batch.fresh")}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="mr-auto text-xs tabular text-text-secondary">
                      {progress
                        ? t("atlas.batch.saving", progress)
                        : t("atlas.batch.summary", { photos: checked.length, species: summary.species, fresh: summary.fresh })}
                    </span>
                    {saving ? (
                      <Button variant="ghost" onClick={() => void atlasCancelRecords().catch((e) => setError(atlasErrorText(e, t)))}>
                        {t("atlas.batch.stop")}
                      </Button>
                    ) : (
                      <>
                        <Button variant="ghost" onClick={onClose}>
                          {t("atlas.cancel")}
                        </Button>
                        <Button variant="secondary" title={t("atlas.batch.allHint")} onClick={() => void record(rows)}>
                          {t("atlas.batch.all", { count: rows.length })}
                        </Button>
                        <Button variant="primary" icon={Check} disabled={checked.length === 0} onClick={() => void record(checked)}>
                          {t("atlas.batch.selected", { count: checked.length })}
                        </Button>
                      </>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {zoom !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-8" onClick={() => setZoom(null)}>
          <img src={culledBirdUrl(zoom)} alt="" className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      )}

      <SpeciesPicker
        open={pickerFor !== null}
        onPick={(sp) => {
          if (pickerFor !== null) change(pickerFor, (r) => withSpecies(r, sp));
          setPickerFor(null);
        }}
        onClose={() => setPickerFor(null)}
      />
    </>
  );
}
