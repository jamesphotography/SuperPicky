import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Crown, Feather, Flag as FlagIcon, MapPin, Sparkles, X } from "lucide-react";
import clsx from "clsx";
import { fileInfo, imageVersion, openInMaps, thumbUrl, type AestheticsRecord, type Entry, type FileInfo, type SuperPickyRecord } from "../api";
import { LABELS, toggleLabel, updateMark, type Mark } from "../marks";
import { ICON } from "../ui";

interface Props {
  generation: number;
  idx: number | null;
  entry: Entry | null;
  mark: Mark;
  sp?: SuperPickyRecord | null;
  aesthetics?: AestheticsRecord | null;
  rotVersion?: number;
  marksLocked?: boolean;
  onMarksLocked?: () => void;
}

/** Wait this long after the selection settles before reading EXIF. */
const INFO_DELAY_MS = 60;

export function InfoPanel({ generation, idx, entry, mark, sp, aesthetics, rotVersion = 0, marksLocked = false, onMarksLocked }: Props) {
  const { t, i18n } = useTranslation();
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [gpsCopied, setGpsCopied] = useState(false);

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
  }, [generation, idx]);

  if (idx === null || !entry) {
    return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-text-tertiary">{t("info.none")}</div>;
  }

  const name = entry.rel.slice(entry.rel.lastIndexOf("/") + 1);
  const files = [entry.ext, ...entry.sidecars].map((e) => e.toUpperCase()).join(" + ");
  const camera = [info?.make && !info.model?.startsWith(info.make.split(" ")[0]) ? info.make.split(" ")[0] : null, info?.model]
    .filter(Boolean)
    .join(" ");
  const exposure = [
    info?.exposure && `${info.exposure} s`,
    info?.fNumber && `f/${+info.fNumber.toFixed(1)}`,
    info?.iso && `ISO ${info.iso}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const rows: [string, string | null | undefined][] = [
    [t("info.camera"), camera],
    [t("info.lens"), info?.lens],
    [t("info.focal"), info?.focalLength ? `${Math.round(info.focalLength)} mm` : null],
    [t("info.exposure"), exposure],
    [t("info.taken"), info?.taken],
    [t("info.size"), info?.width ? `${info.width} × ${info.height}` : null],
    [t("info.files"), files],
  ];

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
      <div className="flex aspect-[3/2] items-center justify-center overflow-hidden rounded-md bg-bg-primary">
        <img
          key={`${generation}-${idx}-${rotVersion}-${imageVersion(generation, idx)}`}
          src={thumbUrl(generation, idx, 0)}
          alt=""
          draggable={false}
          className="max-h-full max-w-full object-contain"
        />
      </div>
      {!entry.isVideo && <Histogram src={thumbUrl(generation, idx, 0)} />}

      <div className="min-w-0">
        <div className="truncate text-md font-semibold" title={entry.rel}>
          {name}
        </div>
        <div className="truncate text-xs text-text-secondary" title={entry.rel}>
          {entry.rel.includes("/") ? entry.rel.slice(0, entry.rel.lastIndexOf("/")) : t("info.inFolder")}
        </div>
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
                  `label-${l} h-4 flex-1 rounded-sm transition-opacity`,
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

      {sp && <SuperPickyCard sp={sp} isEn={i18n.language === "en"} />}
      {aesthetics && <AestheticsCard ae={aesthetics} />}

      <dl className="grid grid-cols-[max-content_1fr] gap-x-2 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="whitespace-nowrap text-text-tertiary">{k}</dt>
            <dd className="m-0 min-w-0 truncate" title={v ?? undefined}>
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
      <p className="mt-auto text-2xs leading-relaxed text-text-tertiary">{t("info.savedTo")}</p>
    </div>
  );
}

/** RGB histogram of the grid thumbnail, drawn Lightroom-style (additive). */
function Histogram({ src }: { src: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ok, setOk] = useState(true);

  useEffect(() => {
    let live = true;
    // Debounce alongside EXIF so rapid arrow-key flipping doesn't churn
    // Canvas pixel reads on every intermediate photo.
    const timer = window.setTimeout(() => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => {
        if (!live || !canvas.current) return;
        try {
          const w = 240;
          const h = Math.max(1, Math.round((img.height / img.width) * w));
          const off = document.createElement("canvas");
          off.width = w;
          off.height = h;
          const octx = off.getContext("2d", { willReadFrequently: true })!;
          octx.drawImage(img, 0, 0, w, h);
          const px = octx.getImageData(0, 0, w, h).data;
          const bins = [new Uint32Array(64), new Uint32Array(64), new Uint32Array(64)];
          for (let i = 0; i < px.length; i += 4) {
            bins[0][px[i] >> 2]++;
            bins[1][px[i + 1] >> 2]++;
            bins[2][px[i + 2] >> 2]++;
          }
          // Scale to the 99th-percentile bin so one spike (sky) doesn't flatten the rest.
          const all = [...bins[0], ...bins[1], ...bins[2]].sort((a, b) => a - b);
          const peak = Math.max(1, all[Math.floor(all.length * 0.99)]);
          const c = canvas.current;
          const ctx = c.getContext("2d")!;
          ctx.clearRect(0, 0, c.width, c.height);
          ctx.globalCompositeOperation = "lighter";
          const colors = ["rgba(230,70,70,0.75)", "rgba(70,200,90,0.75)", "rgba(70,110,240,0.75)"];
          bins.forEach((b, ch) => {
            ctx.fillStyle = colors[ch];
            ctx.beginPath();
            ctx.moveTo(0, c.height);
            b.forEach((v, i) => ctx.lineTo((i / 63) * c.width, c.height - Math.min(1, v / peak) * (c.height - 2)));
            ctx.lineTo(c.width, c.height);
            ctx.closePath();
            ctx.fill();
          });
          setOk(true);
        } catch {
          setOk(false); // tainted canvas or decode failure: hide the histogram
        }
      };
      img.src = src;
    }, INFO_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [src]);

  if (!ok) return null;
  return <canvas ref={canvas} width={480} height={112} className="h-14 w-full rounded-md bg-bg-primary" aria-hidden />;
}

function SuperPickyCard({ sp, isEn }: { sp: SuperPickyRecord; isEn: boolean }) {
  const { t } = useTranslation();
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

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border-color bg-bg-primary/60 p-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-2xs font-semibold tracking-wider text-text-tertiary uppercase">SuperPicky</span>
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
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-semibold text-text-primary" title={species}>
            {species}
          </span>
          {sp.speciesConf !== null && (
            <span className="tabular shrink-0 text-xs text-text-tertiary">
              {Math.round(sp.speciesConf <= 1 ? sp.speciesConf * 100 : sp.speciesConf)}%
            </span>
          )}
        </div>
      ) : altSpecies ? (
        <div className="flex items-baseline justify-between gap-2 text-text-secondary">
          <span className="truncate" title={altSpecies}>
            {t("sp.candidatePrefix")} {altSpecies}
          </span>
          {sp.altConf !== null && (
            <span className="tabular shrink-0 text-xs text-text-tertiary">
              {Math.round(sp.altConf <= 1 ? sp.altConf * 100 : sp.altConf)}%
            </span>
          )}
        </div>
      ) : !sp.hasBird ? (
        <div className="text-text-tertiary">{t("sp.noBird")}</div>
      ) : null}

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
              <dd className="tabular m-0 font-medium text-text-primary">{v}</dd>
            </div>
          ))}
        </dl>
      )}

      {sp.caption && (
        <p className="m-0 border-t border-border-color pt-1.5 text-xs leading-relaxed text-text-secondary whitespace-pre-wrap">
          {sp.caption}
        </p>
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
