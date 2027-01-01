/**
 * 信息面板里的选鸟内容：选片结果卡片、美学分卡片、鸟种关键词联想、按识别结果填写。
 * The culling parts of the info panel: record cards, species keyword suggestions, fill-in from the record.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Crown, Feather, Lock, Pencil, Sparkles } from "lucide-react";
import clsx from "clsx";
import {
  searchSpeciesRef,
  type AestheticsRecord,
  type EditorPatch,
  type SpeciesRefInfo,
  type SuperPickyRecord,
} from "../api";
import { buildSuperPickyPatch, DEFAULT_SP_SYNC_OPTIONS, speciesToKeywords, speciesToTitle } from "../exifEditor";
import { ICON } from "../ui";
import { RarityRow } from "./Rarity";

/** 一条鸟种联想：选中后写入的标题和关键词 / A species suggestion: the title and keywords it adds. */
export interface SpeciesSuggestion {
  title: string;
  keywords: string[];
}

export interface CullingInfoProps {
  sp?: SuperPickyRecord | null;
  aesthetics?: AestheticsRecord | null;
  onEditSpecies?: () => void;
  onIdentifyBird?: () => void;
  onCopy?: (text: string) => void;
}

/** 当前照片的选片结果和美学分；都没有时不显示 / The photo's culling results and scores, if any. */
export function CullingInfo({ sp, aesthetics, ...actions }: CullingInfoProps) {
  const { i18n } = useTranslation();
  return (
    <>
      {sp && <SuperPickyCard sp={sp} isEn={i18n.language === "en"} {...actions} />}
      {aesthetics && <AestheticsCard ae={aesthetics} />}
    </>
  );
}

/** 输入关键词时的鸟种联想 / Species suggestions while typing a keyword. */
export function KeywordSuggestions({
  query,
  onPick,
}: {
  query: string;
  onPick: (suggestion: SpeciesSuggestion) => void;
}) {
  const { i18n } = useTranslation();
  const preferTw = i18n.language === "zh-TW";
  const [hits, setHits] = useState<SpeciesRefInfo[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (!q || q.includes(",") || q.includes("，")) {
      setHits([]);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      searchSpeciesRef(q)
        .then((rows) => {
          if (live) setHits(rows.slice(0, 6));
        })
        .catch(() => {
          if (live) setHits([]);
        });
    }, 160);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  if (hits.length === 0) return null;
  return (
    <div className="max-h-36 overflow-y-auto rounded border border-border-color bg-bg-primary divide-y divide-border-color">
      {hits.map((s) => {
        const zh = preferTw ? (s.zhTw ?? s.zh) : (s.zh ?? s.zhTw);
        return (
          <button
            key={s.classId}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick({ title: speciesToTitle(s, preferTw), keywords: speciesToKeywords(s, preferTw) })}
            className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-xs hover:bg-surface"
          >
            <Bird size={ICON.xs} className="shrink-0 text-success" />
            <span className="truncate font-medium text-text-primary">{zh || s.en}</span>
            {zh && <span className="truncate text-text-tertiary">{s.en}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 一键填入识别出的鸟种；没有识别结果时不显示 / Fills in the identified species; hidden without one. */
export function FillFromRecordButton({
  sp,
  onApply,
}: {
  sp: SuperPickyRecord | null;
  onApply: (patch: EditorPatch) => void;
}) {
  const { t } = useTranslation();
  const patch = sp ? buildSuperPickyPatch(sp, DEFAULT_SP_SYNC_OPTIONS) : null;
  if (!patch) return null;
  return (
    <button
      type="button"
      onClick={() => onApply(patch)}
      title={t("info.fillFromSp")}
      className="rounded p-1 text-warning hover:bg-surface transition-colors"
    >
      <Sparkles size={ICON.xs} />
    </button>
  );
}

/** 选片结果卡片 / What the culling engine found in the photo. */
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

      {(metrics.length > 0 || species || sp.rarity !== null) && (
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
          <RarityRow score={sp.rarity} cn={sp.speciesCn} en={sp.speciesEn} onCopy={onCopy} />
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

/** 风光美学分 / Landscape aesthetics scores. */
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
