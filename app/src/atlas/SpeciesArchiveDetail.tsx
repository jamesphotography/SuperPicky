import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Bird, Crown, FolderOpen, Pencil, RefreshCw, Star, Trash2 } from "lucide-react";
import clsx from "clsx";
import { reveal } from "../api";
import type { Language } from "../i18n";
import { Button, ErrorBanner, IconButton, ICON } from "../ui";
import {
  atlasDeleteArtwork,
  atlasDeleteFieldRecord,
  atlasErrorText,
  atlasReassignSpecies,
  atlasSetSpeciesCover,
  atlasSpeciesDetail,
  atlasThumbUrl,
  familyDisplayName,
  formatShortDate,
  orderDisplayName,
  regionDisplayName,
  pageAfterReassign,
  speciesName,
  type RegionInfo,
  type SpeciesArchiveDetail as DetailData,
} from "./atlasApi";
import { classifyQuality, formatDimensions, formatMegapixels, printSizeCm } from "./quality";
import { SpeciesPicker } from "./SpeciesPicker";
import { useEscape } from "./escLayers";
import { ConfirmRemoveDialog } from "./ConfirmRemoveDialog";
import { EditArtworkDialog } from "./EditArtworkDialog";
import { useArtworkMenu } from "./ArtworkMenu";
import { birdLibrarySpecies, type LibrarySpecies } from "../library/libraryApi";

interface Props {
  classId: number;
  regions: readonly RegionInfo[];
  onBack: () => void;
  onChanged: () => void;
  /** 已完成但要提醒用户的事，显示在页面顶部 / Done, with something the user should know. */
  onWarning: (message: string) => void;
  onNotice: (message: string) => void;
  onOpenPhoto?: (folder: string, fileName: string) => void;
  onOpenBest?: (key: string) => void;
  onSpecies: (classId: number) => void;
}

export function SpeciesArchiveDetail({
  classId,
  regions,
  onBack,
  onChanged,
  onOpenPhoto,
  onOpenBest,
  onSpecies,
  onWarning,
  onNotice,
}: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [data, setData] = useState<DetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reassignId, setReassignId] = useState<number | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const { openMenu, menu } = useArtworkMenu(regions, onNotice, setError);
  useEscape(true, onBack);
  useEscape(lightboxUrl !== null, () => setLightboxUrl(null));
  const [editing, setEditing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<{ kind: "artwork" | "record"; id: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await atlasSpeciesDetail(classId);
      setData(res);
      setError(null);
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  }, [classId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 选过片的照片里有几张是它 / How many culled photos show it. */
  const [culled, setCulled] = useState<LibrarySpecies | null>(null);
  useEffect(() => {
    let alive = true;
    birdLibrarySpecies()
      .then((all) => alive && setCulled(all.find((s) => s.classId === classId) ?? null))
      .catch((e) => console.error("atlas: bird library", e));
    return () => {
      alive = false;
    };
  }, [classId]);

  const sp = data?.species;

  const setCover = async (artworkId: number) => {
    try {
      await atlasSetSpeciesCover(classId, artworkId);
      await load();
      onChanged();
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };

  const removeArtwork = async (artworkId: number) => {
    try {
      await atlasDeleteArtwork(artworkId, false);
      await load();
      onChanged();
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };

  const removeRecord = async (recordId: number) => {
    try {
      await atlasDeleteFieldRecord(recordId);
      await load();
      onChanged();
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={onBack}>
          {t("atlas.back")}
        </Button>
        {sp && (
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-lg font-semibold text-text-primary">{speciesName(sp, lang)}</h2>
              {lang !== "en" && <span className="text-sm text-text-secondary">{sp.en}</span>}
              {sp.sci && <span className="text-xs italic text-text-tertiary">{sp.sci}</span>}
              {sp.iucn && sp.iucn !== "LC" && (
                <span className="rounded bg-warning/20 px-1.5 py-0.5 text-xs font-medium text-warning">
                  IUCN {sp.iucn}
                </span>
              )}
              {sp.chinaProtection && (
                <span className="rounded bg-reject/20 px-1.5 py-0.5 text-xs font-medium text-reject">
                  {sp.chinaProtection}
                </span>
              )}
            </div>
            <p className="text-xs text-text-tertiary">
              {[
                sp.orderSci ? orderDisplayName(sp.orderSci, sp.orderZh, lang) : null,
                familyDisplayName(sp.familySci, sp.familyEn, sp.familyZh, lang),
                lang === "en" ? sp.genus : (sp.genusZh ?? sp.genus),
                data?.firstShotAt ? `${t("atlas.detail.firstShot")}: ${formatShortDate(data.firstShotAt)}` : null,
              ]
                .filter(Boolean)
                .join(" › ")}
            </p>
          </div>
        )}
        {culled && onOpenBest && (
          <Button size="sm" variant="secondary" icon={Crown} onClick={() => onOpenBest(culled.key)}>
            {t("best.fromAtlas", { count: culled.photos })}
          </Button>
        )}
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {!data ? (
        <p className="text-sm text-text-secondary">{t("atlas.loading")}</p>
      ) : (
        <>
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-text-primary">
              {t("atlas.detail.artworks", { count: data.artworks.length })}
            </h3>
            {data.artworks.length === 0 ? (
              <p className="rounded-lg bg-bg-secondary p-4 text-sm text-text-secondary">
                {t(data.records.length > 0 ? "atlas.detail.noArtworks" : "atlas.detail.empty")}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {data.artworks.map((a) => {
                  const q = classifyQuality(a.width, a.height);
                  const dim = formatDimensions(a.width, a.height);
                  const mp = formatMegapixels(a.width, a.height);
                  const cm300 = printSizeCm(a.width, a.height, 300);
                  return (
                  <div
                    key={a.id}
                    onContextMenu={(e) => openMenu(e, a)}
                    className="flex flex-col overflow-hidden rounded-lg border border-border-color bg-bg-secondary"
                  >
                    <button
                      type="button"
                      onClick={() => setLightboxUrl(atlasThumbUrl("a", a.id, "l"))}
                      className="relative aspect-[4/3] w-full overflow-hidden bg-bg-primary"
                    >
                      <img
                        src={atlasThumbUrl("a", a.id, "s")}
                        alt={a.origFilename}
                        className="h-full w-full object-cover transition-transform hover:scale-[1.02]"
                      />
                      <div className="absolute top-2 left-2 flex items-center gap-1">
                        {a.isCover && (
                          <span className="rounded bg-accent px-1.5 py-0.5 text-xs font-medium text-white">
                            {t("atlas.portfolio.cover")}
                          </span>
                        )}
                        {q === "hd" && (
                          <span
                            title={t("atlas.quality.hdTooltip")}
                            className="rounded bg-pick/90 px-1.5 py-0.5 text-xs font-semibold tracking-wide text-white"
                          >
                            {t("atlas.quality.hdBadge")}
                          </span>
                        )}
                        {q === "web_only" && (
                          <span
                            title={t("atlas.quality.webOnlyTooltip")}
                            className="rounded bg-warning/90 px-1.5 py-0.5 text-xs font-medium text-white"
                          >
                            {t("atlas.quality.webOnlyBadge")}
                          </span>
                        )}
                      </div>
                      {a.isFlying && (
                        <span className="absolute top-2 right-2 rounded bg-black/60 px-1.5 py-0.5 text-xs text-white">
                          {t("atlas.flyingTag")}
                        </span>
                      )}
                    </button>
                    <div className="flex flex-col gap-1 p-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2 text-text-secondary">
                        <span>{formatShortDate(a.shotAt ?? a.archivedAt)}</span>
                        <span className="truncate">
                          {regionDisplayName(a.region ?? a.country, regions, lang)}
                        </span>
                      </div>
                      {dim && (
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-text-tertiary">
                          <span className="tabular">
                            {dim}
                            {mp ? ` (${mp})` : ""}
                          </span>
                          {q === "hd" && cm300 && (
                            <span className="text-pick">
                              · {t("atlas.quality.printSize", { size: cm300.label })}
                            </span>
                          )}
                          {q === "print" && cm300 && (
                            <span>
                              · {t("atlas.quality.printSize", { size: cm300.label })}
                            </span>
                          )}
                          {q === "web_only" && (
                            <span className="font-medium text-warning">
                              · {t("atlas.quality.notForPrint")}
                            </span>
                          )}
                        </div>
                      )}
                      {(a.camera || a.lens || a.focalMm) && (
                        <p className="truncate text-text-tertiary">
                          {[a.camera, a.lens, a.focalMm ? `${a.focalMm}mm` : null, a.shutter, a.aperture]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                      {a.rating > 0 && <p className="text-accent">{"★".repeat(a.rating)}</p>}
                      {a.caption && <p className="line-clamp-2 text-text-primary">{a.caption}</p>}
                      {a.tags.length > 0 && <p className="truncate text-text-tertiary">{a.tags.join(" · ")}</p>}
                      <div className="mt-1 flex items-center gap-1 pt-1">
                        <IconButton
                          size="sm"
                          icon={Star}
                          label={t("atlas.portfolio.setCover")}
                          active={a.isCover}
                          onClick={() => void setCover(a.id)}
                        />
                        <IconButton
                          size="sm"
                          icon={Pencil}
                          label={t("atlas.edit.title")}
                          onClick={() => setEditing(a.id)}
                        />
                        <IconButton
                          size="sm"
                          icon={RefreshCw}
                          label={t("atlas.portfolio.reassignSpecies")}
                          onClick={() => setReassignId(a.id)}
                        />
                        {a.absPath && (
                          <IconButton
                            size="sm"
                            icon={FolderOpen}
                            label={t("atlas.portfolio.reveal")}
                            onClick={() => void reveal(a.absPath!)}
                          />
                        )}
                        <div className="flex-1" />
                        <IconButton
                          size="sm"
                          icon={Trash2}
                          label={t("atlas.portfolio.remove")}
                          onClick={() => setRemoving({ kind: "artwork", id: a.id })}
                        />
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </section>

          {data.records.length > 0 && (
            <section className="flex flex-col gap-2 border-t border-border-color pt-3">
              <div className="flex items-center gap-2">
                <Bird size={ICON.sm} className="text-text-secondary" />
                <h3 className="text-sm font-semibold text-text-primary">
                  {t("atlas.detail.records", { count: data.records.length })}
                </h3>
                <span className="text-xs text-text-tertiary">{t("atlas.detail.recordsHint")}</span>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {data.records.map((rec) => (
                  <div
                    key={rec.id}
                    className={clsx(
                      "flex flex-col overflow-hidden rounded-lg border border-dashed border-border-color bg-bg-secondary/70",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setLightboxUrl(atlasThumbUrl("r", rec.id, "s"))}
                      className="aspect-[4/3] w-full overflow-hidden bg-bg-primary"
                    >
                      <img
                        src={atlasThumbUrl("r", rec.id, "s")}
                        alt={rec.sourceFilename ?? ""}
                        className="h-full w-full object-cover"
                      />
                    </button>
                    <div className="flex items-center justify-between gap-1 p-2 text-xs text-text-secondary">
                      <div className="min-w-0">
                        <div>{formatShortDate(rec.shotAt ?? rec.recordedAt)}</div>
                        <div className="truncate text-text-tertiary">
                          {regionDisplayName(rec.region ?? rec.country, regions, lang)}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5">
                        {rec.sourceFolder && rec.sourceFilename && onOpenPhoto && (
                          <IconButton
                            size="sm"
                            icon={FolderOpen}
                            label={t("atlas.detail.openSource")}
                            onClick={() => onOpenPhoto(rec.sourceFolder!, rec.sourceFilename!)}
                          />
                        )}
                        <IconButton
                          size="sm"
                          icon={Trash2}
                          label={t("atlas.detail.deleteRecord")}
                          onClick={() => setRemoving({ kind: "record", id: rec.id })}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
          onClick={() => setLightboxUrl(null)}
        >
          <img
            src={lightboxUrl}
            alt=""
            className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
          />
        </div>
      )}

      {data?.artworks.map(
        (a) =>
          a.id === editing && (
            <EditArtworkDialog
              key={a.id}
              artwork={a}
              onClose={() => setEditing(null)}
              onSaved={() => {
                setEditing(null);
                void load();
                onChanged();
              }}
            />
          ),
      )}

      {removing && (
        <ConfirmRemoveDialog
          kind={removing.kind}
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            setRemoving(null);
            void (removing.kind === "artwork" ? removeArtwork(removing.id) : removeRecord(removing.id));
          }}
        />
      )}

      {menu}

      <SpeciesPicker
        open={reassignId !== null}
        onPick={(newSp) => {
          const id = reassignId;
          setReassignId(null);
          if (id === null || !data) return;
          const next = pageAfterReassign(data, id, classId, newSp.classId);
          void atlasReassignSpecies(id, newSp.classId)
            .then((res) => {
              if (res.xmpFailed) onWarning(t("atlas.errors.xmpFailed"));
              onChanged();
              if (next === classId) void load();
              else onSpecies(next);
            })
            .catch((e) => setError(atlasErrorText(e, t)));
        }}
        onClose={() => setReassignId(null)}
      />
    </div>
  );
}
