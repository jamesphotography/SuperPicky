/** 快速导出里的分享：不必收进生命树，直接把选中的照片做成分享卡或影集视频。
 *  Sharing from Quick Export: a card or a reel of the selected photos, without adding them to the tree. */
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Clapperboard, Share2 } from "lucide-react";
import { fileInfo, locatePoint, previewUrl, renameReadTokens, type Entry, type SuperPickyRecord } from "../api";
import { atlasErrorText, atlasMatchSpeciesName, atlasRegionList, type ArtworkItem, type RegionInfo } from "../atlas/atlasApi";
import { loadImage } from "../atlas/openingPictures";
import { byTime, REEL_MAX, REEL_MIN } from "../atlas/reel";
import { ReelDialog } from "../atlas/ReelDialog";
import { ShareCardDialog } from "../atlas/ShareCardDialog";
import { cropPicture, shareItem, sourceEdge, speciesNames, unlistedSpecies } from "../atlas/sharePhotos";
import { IDENTITY_CROP, type CropSpec } from "../export/cropMath";
import { Button } from "../ui";

interface Props {
  generation: number;
  /** 选中的照片，不含视频 / The selected photos, videos left out. */
  indices: number[];
  /** 正在预览的那张，分享卡就做它 / The photo in the preview: the one a card is made of. */
  current: number | null;
  entries: Entry[];
  spRecords: (SuperPickyRecord | null)[] | null;
  /** 和导出用同样的裁剪 / The crops the export would use. */
  loadCrops: () => Promise<Record<number, CropSpec>>;
  onOpenChange: (open: boolean) => void;
  onError: (message: string | null) => void;
}

type Shared = {
  kind: "card" | "reel";
  works: readonly ArtworkItem[];
  regions: readonly RegionInfo[];
  pictureOf: (a: ArtworkItem) => Promise<HTMLCanvasElement | null>;
};

export function ShareButtons({ generation, indices, current, entries, spRecords, loadCrops, onOpenChange, onError }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [shared, setShared] = useState<Shared | null>(null);
  /** 一张一张读，免得二十张大图同时占内存 / One at a time: twenty full photos at once would fill the memory. */
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const describe = async (idx: number, title: string | null): Promise<ArtworkItem> => {
    // 读不到拍摄信息也能做，只是少几行字 / Without shooting data a card still works, with fewer lines.
    const info = await fileInfo(generation, idx).catch(() => null);
    const place = info?.gpsLat != null && info.gpsLon != null ? await locatePoint(info.gpsLat, info.gpsLon).catch(() => null) : null;
    const record = spRecords?.[idx] ?? null;
    let species = null;
    for (const name of speciesNames(record, title)) species ??= await atlasMatchSpeciesName(name);
    return shareItem(idx, entries[idx]?.rel ?? "", info, species ?? unlistedSpecies(record), place);
  };

  const open = async (kind: Shared["kind"], of: number[]) => {
    setBusy(true);
    onError(null);
    try {
      const unnamed = of.filter((i) => !speciesNames(spRecords?.[i] ?? null, null).length);
      const [crops, regions, tokens] = await Promise.all([
        loadCrops(),
        atlasRegionList(),
        unnamed.length
          ? renameReadTokens(generation, unnamed.map((i) => [i, entries[i]?.sidecars ?? []])).catch(() => null)
          : null,
      ]);
      const titles = new Map(tokens?.items.map((i) => [i.index, i.xmpTitle]));
      const works = await Promise.all(of.map((i) => describe(i, titles.get(i) ?? null)));
      const pictureOf: Shared["pictureOf"] = (a) => {
        const crop = crops[a.id] ?? IDENTITY_CROP;
        const read = queue.current.then(async () => {
          const img = await loadImage(previewUrl(generation, a.id, sourceEdge(a.width ?? 3000, a.height ?? 2000, crop)));
          return cropPicture(img, crop);
        });
        queue.current = read.catch(() => null);
        return read.catch(() => null);
      };
      setShared({ kind, regions, works: kind === "reel" ? byTime(works) : works, pictureOf });
      onOpenChange(true);
    } catch (e) {
      onError(atlasErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setShared(null);
    onOpenChange(false);
  };

  if (current === null) return null;
  const fits = indices.length >= REEL_MIN && indices.length <= REEL_MAX;
  return (
    <>
      <Button variant="secondary" icon={Share2} disabled={busy} onClick={() => void open("card", [current])}>
        {t("atlas.share.title")}
      </Button>
      {indices.length > 1 && (
        <>
          <Button variant="secondary" icon={Clapperboard} disabled={busy || !fits} onClick={() => void open("reel", indices)}>
            {t("atlas.reel.title")}
          </Button>
          {!fits && <span className="text-xs text-text-tertiary">{t("atlas.reel.range", { min: REEL_MIN, max: REEL_MAX })}</span>}
        </>
      )}
      {shared &&
        createPortal(
          shared.kind === "card" ? (
            <ShareCardDialog
              target={{ kind: "single", artwork: shared.works[0] }}
              regions={shared.regions}
              pictureOf={shared.pictureOf}
              onClose={close}
            />
          ) : (
            <ReelDialog
              works={shared.works}
              regions={shared.regions}
              pictureOf={shared.pictureOf}
              onWorks={(works) => setShared({ ...shared, works })}
              onClose={close}
            />
          ),
          document.body,
        )}
    </>
  );
}
