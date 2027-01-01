import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpCircle, Check, ChevronDown, ChevronRight, EyeOff, MapPin, Search, Sparkles, X } from "lucide-react";
import clsx from "clsx";
import type { Language } from "../i18n";
import { Button, ErrorBanner, IconButton, ICON } from "../ui";
import {
  atlasCommitIngest,
  atlasErrorText,
  atlasIgnoreInboxFile,
  batchRegionRows,
  culledConfidence,
  formatShortDate,
  keepsBothByDefault,
  needsSpeciesCheck,
  regionDisplayName,
  replacedSpecies,
  sourcePreviewUrl,
  speciesName,
  upgradeTarget,
  type CommitItem,
  type CommitResult,
  type IngestCandidate,
  type IngestMode,
  type RegionInfo,
  type SpeciesInfo,
} from "./atlasApi";
import { classifyQuality, formatDimensions, formatMegapixels } from "./quality";
import { SpeciesPicker } from "./SpeciesPicker";
import { useEscape } from "./escLayers";

interface RowState {
  candidate: IngestCandidate;
  species: SpeciesInfo | null;
  country: string | null;
  region: string | null;
  /** 地区来自批量补选，可被下一次批量选择覆盖 / Region came from the batch picker. */
  batchRegion?: boolean;
  placeNote: string;
  isFlying: boolean;
  /** 不替换库里那张，两张都留 / Add this one and keep the archived one. */
  keepBoth: boolean;
  excluded: boolean;
  /** True when auto-skipped as a smaller duplicate of an existing or in-batch larger photo. */
  skippedSmaller: boolean;
}

interface Props {
  open: boolean;
  candidates: readonly IngestCandidate[];
  skippedDuplicates: number;
  /** 这次放不下、还没看的张数 / Files that did not fit in this review. */
  notAnalyzed: number;
  ingestMode: IngestMode;
  regions: readonly RegionInfo[];
  onCommitted: (result: CommitResult) => void;
  onClose: () => void;
}

export function IngestReviewModal({
  open,
  candidates,
  skippedDuplicates,
  notAnalyzed,
  ingestMode,
  regions,
  onCommitted,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [rows, setRows] = useState<RowState[]>([]);
  const [batchRegion, setBatchRegion] = useState("");
  const [batchPlace, setBatchPlace] = useState("");
  const [pickerIdx, setPickerIdx] = useState<number | null>(null);
  const [showSkippedSmaller, setShowSkippedSmaller] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRows(
      candidates.map((c) => {
        const isSmaller =
          c.duplicateRelation?.kind === "smaller_than_existing" ||
          c.duplicateRelation?.kind === "smaller_in_batch";
        return {
          candidate: c,
          species: c.suggestedSpecies,
          country: c.country,
          region: c.region,
          placeNote: "",
          isFlying: false,
          keepBoth: keepsBothByDefault(c.duplicateRelation),
          excluded: false,
          skippedSmaller: isSmaller,
        };
      }),
    );
    setShowSkippedSmaller(false);
    setBatchRegion("");
    setBatchPlace("");
    setError(null);
  }, [open, candidates]);

  // 归档进行中不关 / Not while committing.
  useEscape(open, () => {
    if (!committing) onClose();
  });

  if (!open) return null;

  const activeRows = rows.filter((r) => !r.excluded && !r.skippedSmaller);
  const skippedSmallerRows = rows
    .map((r, idx) => ({ row: r, idx }))
    .filter(({ row }) => !row.excluded && row.skippedSmaller);
  const readyRows = activeRows.filter((r) => r.species !== null);
  const missingSpeciesCount = activeRows.length - readyRows.length;

  const applyBatchRegion = (code: string) => {
    setBatchRegion(code);
    setRows((prev) => batchRegionRows(prev, code));
  };

  const ignoreRow = async (idx: number) => {
    const row = rows[idx];
    if (!row) return;
    try {
      await atlasIgnoreInboxFile(row.candidate.sourcePath);
      setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, excluded: true } : r)));
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };

  const commit = async () => {
    if (readyRows.length === 0) return;
    setCommitting(true);
    setError(null);
    try {
      const items: CommitItem[] = readyRows.map((r) => ({
        sourcePath: r.candidate.sourcePath,
        classId: r.species!.classId,
        shotAt: r.candidate.shotAt,
        subsecOriginal: r.candidate.subsecOriginal,
        dhash: r.candidate.dhash,
        replaceArtworkId: upgradeTarget(r.candidate.duplicateRelation, r.species!.classId, r.keepBoth),
        replacesClassId: replacedSpecies(r.candidate, r.species!.classId),
        lat: r.candidate.lat,
        lon: r.candidate.lon,
        country: r.country,
        region: r.region,
        placeNote: (r.placeNote.trim() || batchPlace.trim()) || null,
        camera: r.candidate.camera,
        lens: r.candidate.lens,
        focalMm: r.candidate.focalMm,
        aperture: r.candidate.aperture,
        shutter: r.candidate.shutter,
        iso: r.candidate.iso,
        width: r.candidate.width,
        height: r.candidate.height,
        isFlying: r.isFlying,
        rating: 0,
        caption: null,
        tags: r.isFlying ? [t("atlas.flyingTag")] : [],
      }));
      const res = await atlasCommitIngest(items);
      onCommitted(res);
      onClose();
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setCommitting(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
        onMouseDown={(e) => e.target === e.currentTarget && !committing && onClose()}
      >
        <div
          role="dialog"
          aria-label={t("atlas.ingest.title")}
          className="flex max-h-[88vh] w-[58rem] max-w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-text-primary">
                {t("atlas.ingest.titleCount", { count: activeRows.length })}
              </h2>
              <p className="text-xs text-text-secondary">
                {ingestMode === "copy" ? t("atlas.ingest.copyNotice") : t("atlas.ingest.moveNotice")}
                {skippedDuplicates > 0 && ` · ${t("atlas.ingest.skippedDupes", { count: skippedDuplicates })}`}
              </p>
            </div>
            <IconButton icon={X} label={t("atlas.close")} disabled={committing} onClick={onClose} />
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-bg-primary/60 p-2.5 text-xs">
            <MapPin size={ICON.sm} className="text-text-secondary" />
            <span className="text-text-secondary">{t("atlas.ingest.batchRegion")}:</span>
            <select
              value={batchRegion}
              onChange={(e) => applyBatchRegion(e.target.value)}
              className="h-8 rounded-md border border-border-color bg-bg-primary pl-2 text-xs text-text-primary"
            >
              <option value="">{t("atlas.ingest.batchRegionNone")}</option>
              {regions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.parent ? `  ↳ ${lang === "en" ? r.nameEn : r.nameZh}` : lang === "en" ? r.nameEn : r.nameZh} ({r.code})
                </option>
              ))}
            </select>
            <input
              value={batchPlace}
              onChange={(e) => setBatchPlace(e.target.value)}
              placeholder={t("atlas.placePlaceholder")}
              className="h-8 min-w-[12rem] flex-1 rounded-md border border-border-color bg-bg-primary px-2.5 text-xs text-text-primary outline-none focus:border-accent"
            />
          </div>

          {notAnalyzed > 0 && (
            <p className="text-xs text-warning">
              {t("atlas.ingest.notAnalyzed", { count: notAnalyzed, shown: rows.length })}
            </p>
          )}

          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {rows.map((row, idx) => {
                if (row.excluded || row.skippedSmaller) return null;
                const c = row.candidate;
                const needsCheck = needsSpeciesCheck(!!row.species, c.guessSource, c.aiConfidence);
                const quality = classifyQuality(c.width, c.height);
                const canReplace = upgradeTarget(c.duplicateRelation, row.species?.classId ?? null) !== null;
                const isUpgradeRes = canReplace && !row.keepBoth;
                const otherSpecies =
                  c.duplicateRelation?.kind === "upgrade_existing" && row.species !== null && !canReplace;
                const dimLabel = formatDimensions(c.width, c.height);
                const mpLabel = formatMegapixels(c.width, c.height);
                const peerDim = formatDimensions(
                  c.duplicateRelation?.peerWidth,
                  c.duplicateRelation?.peerHeight,
                );
                return (
                  <div
                    key={c.sourcePath}
                    className={clsx(
                      "flex gap-3 rounded-lg border p-2.5",
                      isUpgradeRes
                        ? "border-pick/60 bg-pick/5"
                        : needsCheck
                          ? "border-warning/60 bg-warning/5"
                          : "border-border-color bg-bg-primary/60",
                    )}
                  >
                    <div className="relative h-24 w-28 shrink-0 overflow-hidden rounded-md bg-bg-primary">
                      <img
                        src={sourcePreviewUrl(c.sourcePath)}
                        alt={c.fileName}
                        className="h-full w-full object-cover"
                      />
                      {isUpgradeRes ? (
                        <span className="absolute top-1 left-1 flex items-center gap-0.5 rounded bg-pick px-1 py-0.5 text-xs font-medium text-white">
                          <ArrowUpCircle size={ICON.xs} />
                          {t("atlas.ingest.badgeUpgradeRes")}
                        </span>
                      ) : c.achievement === "new_species" ? (
                        <span className="absolute top-1 left-1 flex items-center gap-0.5 rounded bg-pick px-1 py-0.5 text-xs font-medium text-white">
                          <Sparkles size={ICON.xs} />
                          {t("atlas.ingest.badgeNew")}
                        </span>
                      ) : c.achievement === "upgrade_from_record" ? (
                        <span className="absolute top-1 left-1 rounded bg-accent px-1 py-0.5 text-xs font-medium text-white">
                          {t("atlas.ingest.badgeUpgrade")}
                        </span>
                      ) : null}
                      {quality === "hd" && (
                        <span className="absolute right-1 bottom-1 rounded bg-pick/90 px-1 py-0.5 text-xs font-semibold text-white">
                          {t("atlas.quality.hdBadge")}
                        </span>
                      )}
                      {quality === "web_only" && (
                        <span className="absolute right-1 bottom-1 rounded bg-warning/90 px-1 py-0.5 text-xs font-medium text-white">
                          {t("atlas.quality.webOnlyBadge")}
                        </span>
                      )}
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <div className="flex items-start justify-between gap-1">
                        <span className="truncate text-xs text-text-tertiary" title={c.fileName}>
                          {c.fileName}
                        </span>
                        <IconButton
                          size="sm"
                          icon={EyeOff}
                          label={t("atlas.ingest.ignore")}
                          onClick={() => void ignoreRow(idx)}
                        />
                      </div>

                      {isUpgradeRes && (
                        <div className="truncate text-xs font-medium text-pick">
                          {t("atlas.ingest.upgradeResHint", {
                            from: peerDim ?? "?",
                            to: dimLabel ?? "?",
                          })}
                        </div>
                      )}

                      {canReplace && (
                        <div className="flex flex-wrap items-center gap-x-2 text-xs">
                          {row.keepBoth && (
                            <span className="text-text-secondary">
                              {t("atlas.ingest.keepBothHint", {
                                peer: c.duplicateRelation?.peerFilename ?? "",
                                dim: peerDim ?? "?",
                              })}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, keepBoth: !r.keepBoth } : r)))
                            }
                            className="text-accent hover:underline"
                          >
                            {row.keepBoth ? t("atlas.ingest.replaceOld") : t("atlas.ingest.keepBoth")}
                          </button>
                        </div>
                      )}

                      {otherSpecies && (
                        <div className="text-xs text-warning">{t("atlas.ingest.otherSpeciesHint")}</div>
                      )}

                      <button
                        type="button"
                        onClick={() => setPickerIdx(idx)}
                        className={clsx(
                          "flex h-8 items-center justify-between gap-2 rounded-md border px-2 text-left text-sm",
                          row.species
                            ? "border-border-color bg-bg-secondary text-text-primary hover:border-accent"
                            : "border-warning bg-warning/10 text-warning",
                        )}
                      >
                        <span className="truncate">
                          {row.species ? speciesName(row.species, lang) : t("atlas.ingest.pickSpecies")}
                        </span>
                        <Search size={ICON.xs} className="shrink-0 text-text-tertiary" />
                      </button>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
                        <span>
                          {c.guessSource === "xmp"
                            ? t("atlas.ingest.srcXmp")
                            : c.guessSource === "library"
                              ? t("atlas.ingest.srcLibrary")
                            : c.guessSource === "culled"
                              ? `${t("atlas.ingest.srcCulled")}${culledConfidence(c.aiConfidence)}`
                            : c.guessSource === "ai"
                              ? `${t("atlas.ingest.srcAi")} ${Math.round((c.aiConfidence ?? 0) * 100)}%`
                              : c.guessSource === "filename"
                                ? t("atlas.ingest.srcFilename")
                                : t("atlas.ingest.srcNone")}
                        </span>
                        {dimLabel && (
                          <span className={quality === "web_only" ? "text-warning" : undefined}>
                            · {dimLabel}
                            {mpLabel ? ` (${mpLabel})` : ""}
                          </span>
                        )}
                        {c.shotAt && <span>· {formatShortDate(c.shotAt)}</span>}
                        {(row.region || row.country) && (
                          <span>· {regionDisplayName(row.region ?? row.country, regions, lang)}</span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, isFlying: !r.isFlying } : r)))
                          }
                          className={clsx(
                            "rounded px-2 py-0.5 text-xs transition-colors",
                            row.isFlying
                              ? "bg-accent text-white"
                              : "bg-bg-secondary text-text-secondary hover:text-text-primary",
                          )}
                        >
                          {t("atlas.flyingTag")}
                        </button>
                        {c.alternatives.slice(0, 2).map((alt) => (
                          <button
                            key={alt.classId}
                            type="button"
                            onClick={() =>
                              setRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        species: {
                                          classId: alt.classId,
                                          en: alt.en,
                                          zh: alt.zh,
                                          zhTw: null,
                                          sci: null,
                                          orderSci: null,
                                          orderZh: null,
                                          familySci: null,
                                          familyZh: null,
                                          familyEn: null,
                                          genus: null,
                                          genusZh: null,
                                          iocSort: null,
                                          iucn: null,
                                          gbifRarity: null,
                                          chinaProtection: null,
                                        },
                                      }
                                    : r,
                                ),
                              )
                            }
                            className="truncate rounded bg-bg-secondary px-1.5 py-0.5 text-xs text-text-tertiary hover:text-text-primary"
                          >
                            {lang === "en" ? alt.en : (alt.zh ?? alt.en)}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {skippedSmallerRows.length > 0 && (
              <div className="mt-3 rounded-lg border border-dashed border-border-color bg-bg-primary/40 p-2.5">
                <button
                  type="button"
                  onClick={() => setShowSkippedSmaller((v) => !v)}
                  className="flex w-full items-center gap-1.5 text-left text-xs font-medium text-text-secondary hover:text-text-primary"
                >
                  {showSkippedSmaller ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
                  <span>{t("atlas.ingest.skippedSmallerHeader", { count: skippedSmallerRows.length })}</span>
                </button>
                {showSkippedSmaller && (
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {skippedSmallerRows.map(({ row, idx }) => {
                      const c = row.candidate;
                      const rel = c.duplicateRelation;
                      const myDim = formatDimensions(c.width, c.height);
                      const peerDim = formatDimensions(rel?.peerWidth, rel?.peerHeight);
                      return (
                        <div
                          key={c.sourcePath}
                          className="flex items-center gap-2.5 rounded-md border border-border-color/70 bg-bg-secondary/60 p-2 text-xs"
                        >
                          <img
                            src={sourcePreviewUrl(c.sourcePath)}
                            alt={c.fileName}
                            className="h-12 w-14 shrink-0 rounded object-cover opacity-80"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-medium text-text-primary" title={c.fileName}>
                              {c.fileName} {myDim ? `(${myDim})` : ""}
                            </div>
                            <div className="truncate text-text-tertiary">
                              {t("atlas.ingest.smallerMatchHint", {
                                peer: rel?.peerFilename ?? "",
                                dim: peerDim ?? "?",
                              })}
                            </div>
                            <div className="mt-1 flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setRows((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, skippedSmaller: false } : r)),
                                  )
                                }
                                className="text-accent hover:underline"
                              >
                                {t("atlas.ingest.keepAnyway")}
                              </button>
                              <button
                                type="button"
                                onClick={() => void ignoreRow(idx)}
                                className="text-text-tertiary hover:text-text-primary"
                              >
                                {t("atlas.ingest.ignore")}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border-color pt-3">
            <span className="text-xs text-text-secondary">
              {missingSpeciesCount > 0
                ? t("atlas.ingest.missingCount", { count: missingSpeciesCount })
                : t("atlas.ingest.readyCount", { count: readyRows.length })}
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" disabled={committing} onClick={onClose}>
                {t("atlas.cancel")}
              </Button>
              <Button
                variant="primary"
                icon={Check}
                disabled={committing || readyRows.length === 0}
                onClick={() => void commit()}
              >
                {committing
                  ? t("atlas.ingest.archiving")
                  : t("atlas.ingest.commitBtn", { count: readyRows.length })}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <SpeciesPicker
        open={pickerIdx !== null}
        onPick={(sp) => {
          const idx = pickerIdx;
          setPickerIdx(null);
          if (idx === null) return;
          setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, species: sp } : r)));
        }}
        onClose={() => setPickerIdx(null)}
      />
    </>
  );
}
