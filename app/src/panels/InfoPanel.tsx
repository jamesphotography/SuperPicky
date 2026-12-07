import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Flag as FlagIcon, X } from "lucide-react";
import clsx from "clsx";
import { fileInfo, thumbUrl, type Entry, type FileInfo } from "../api";
import { LABELS, toggleLabel, updateMark, type Mark } from "../marks";

interface Props {
  generation: number;
  idx: number | null;
  entry: Entry | null;
  mark: Mark;
}

/** Wait this long after the selection settles before reading EXIF. */
const INFO_DELAY_MS = 60;

export function InfoPanel({ generation, idx, entry, mark }: Props) {
  const { t } = useTranslation();
  const [info, setInfo] = useState<FileInfo | null>(null);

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

  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-3">
      <div className="flex aspect-[3/2] items-center justify-center overflow-hidden rounded-md bg-bg-primary">
        <img
          key={`${generation}-${idx}`}
          src={thumbUrl(generation, idx, 0)}
          alt=""
          draggable={false}
          className="max-h-full max-w-full object-contain"
        />
      </div>
      <Histogram src={thumbUrl(generation, idx, 0)} />

      <div className="min-w-0">
        <div className="truncate text-md font-semibold" title={entry.rel}>
          {name}
        </div>
        <div className="truncate text-xs text-text-secondary" title={entry.rel}>
          {entry.rel.includes("/") ? entry.rel.slice(0, entry.rel.lastIndexOf("/")) : t("info.inFolder")}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex" role="radiogroup" aria-label={t("info.rating")}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              aria-label={t("info.stars", { count: n })}
              className={clsx("px-0.5 text-lg leading-none", n <= mark.rating ? "text-star" : "text-text-tertiary/40 hover:text-text-tertiary")}
              onClick={() => updateMark(idx, { rating: mark.rating === n ? 0 : n })}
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
            onClick={() => updateMark(idx, { flag: mark.flag === "pick" ? null : "pick" })}
          >
            <FlagIcon size={13} className={mark.flag === "pick" ? "fill-pick" : undefined} />
            {t("info.pick")}
          </button>
          <button
            type="button"
            title={`${t("info.reject")} (X)`}
            aria-pressed={mark.flag === "reject"}
            className={clsx("flex h-7 items-center gap-1 rounded-md px-2 text-sm", mark.flag === "reject" ? "bg-reject/15 text-reject" : "text-text-secondary hover:bg-card-active")}
            onClick={() => updateMark(idx, { flag: mark.flag === "reject" ? null : "reject" })}
          >
            <X size={14} />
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
            onClick={() => toggleLabel(idx, l)}
          />
        ))}
      </div>

      <dl className="grid grid-cols-[64px_1fr] gap-x-2 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-text-tertiary">{k}</dt>
            <dd className="m-0 min-w-0 truncate" title={v ?? undefined}>
              {v || <span className="text-text-tertiary">—</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-auto text-2xs leading-relaxed text-text-tertiary">{t("info.notSaved")}</p>
    </div>
  );
}

/** RGB histogram of the grid thumbnail, drawn Lightroom-style (additive). */
function Histogram({ src }: { src: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ok, setOk] = useState(true);

  useEffect(() => {
    let live = true;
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
    return () => {
      live = false;
    };
  }, [src]);

  if (!ok) return null;
  return <canvas ref={canvas} width={480} height={112} className="h-14 w-full rounded-md bg-bg-primary" aria-hidden />;
}
