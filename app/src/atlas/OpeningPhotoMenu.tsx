import { useEffect, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, RotateCcw } from "lucide-react";
import { ContextMenu, MenuButton } from "../ui";
import { atlasErrorText, atlasOpeningPhoto, atlasSetOpeningPhoto } from "./atlasApi";

interface Target {
  x: number;
  y: number;
  artworkId: number;
}

/** 成片的右键菜单：设为开场照片，或恢复自动。
 *  An artwork's right-click menu: use it as the opening photo, or go back to automatic. */
export function useOpeningPhotoMenu(onNotice: (message: string) => void, onError: (message: string) => void) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<Target | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);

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
    openMenu: (e: MouseEvent, artworkId: number) => {
      e.preventDefault();
      setTarget({ x: e.clientX, y: e.clientY, artworkId });
    },
    menu: target && (
      <ContextMenu x={target.x} y={target.y} onClose={() => setTarget(null)}>
        {chosen === target.artworkId ? (
          <MenuButton icon={RotateCcw} label={t("atlas.opening.useAuto")} onClick={() => choose(null)} />
        ) : (
          <MenuButton icon={Clapperboard} label={t("atlas.opening.usePhoto")} onClick={() => choose(target.artworkId)} />
        )}
      </ContextMenu>
    ),
  };
}
