import { useEffect, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, RotateCcw, Share2 } from "lucide-react";
import { ContextMenu, MenuButton } from "../ui";
import { atlasErrorText, atlasOpeningPhoto, atlasSetOpeningPhoto, type ArtworkItem, type RegionInfo } from "./atlasApi";
import { ShareCardDialog } from "./ShareCardDialog";

interface Target {
  x: number;
  y: number;
  artwork: ArtworkItem;
}

/** 成片的右键菜单：做成分享卡，设为开场照片或恢复自动。
 *  An artwork's right-click menu: make a share card, use it as the opening photo, or go back to automatic. */
export function useArtworkMenu(
  regions: readonly RegionInfo[],
  onNotice: (message: string) => void,
  onError: (message: string) => void,
) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<Target | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [sharing, setSharing] = useState<ArtworkItem | null>(null);

  useEffect(() => {
    if (!target) return;
    let alive = true;
    atlasOpeningPhoto()
      .then((id) => alive && setChosen(id))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [target]);

  const choose = (id: number | null) => {
    setTarget(null);
    atlasSetOpeningPhoto(id)
      .then(() => onNotice(t(id === null ? "atlas.opening.photoAuto" : "atlas.opening.photoSet")))
      .catch((e) => onError(atlasErrorText(e, t)));
  };

  return {
    openMenu: (e: MouseEvent, artwork: ArtworkItem) => {
      e.preventDefault();
      setTarget({ x: e.clientX, y: e.clientY, artwork });
    },
    /** 菜单和它打开的窗口 / The menu and the dialog it opens. */
    menu: (
      <>
        {target && (
          <ContextMenu x={target.x} y={target.y} onClose={() => setTarget(null)}>
            <MenuButton
              icon={Share2}
              label={t("atlas.share.make")}
              onClick={() => {
                setSharing(target.artwork);
                setTarget(null);
              }}
            />
            {chosen === target.artwork.id ? (
              <MenuButton icon={RotateCcw} label={t("atlas.opening.useAuto")} onClick={() => choose(null)} />
            ) : (
              <MenuButton icon={Clapperboard} label={t("atlas.opening.usePhoto")} onClick={() => choose(target.artwork.id)} />
            )}
          </ContextMenu>
        )}
        {sharing && (
          <ShareCardDialog target={{ kind: "single", artwork: sharing }} regions={regions} onClose={() => setSharing(null)} />
        )}
      </>
    ),
  };
}
