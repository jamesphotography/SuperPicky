import { useTranslation } from "react-i18next";
import { Bird, PanelsLeftRight, TreePine } from "lucide-react";
import clsx from "clsx";
import { IS_MAC } from "../platform";
import { ICON, Kbd } from "../ui";

/** 照片右键菜单里的接片、识鸟与收录到生命之树 / Panorama, bird ID and atlas record in a photo's context menu. */
export function CullingPhotoMenu({
  onStitch,
  onIdentify,
  onRecordToAtlas,
  identifyDisabled = false,
  identifyTooltip,
  onClose,
}: {
  onStitch?: () => void;
  onIdentify?: () => void;
  onRecordToAtlas?: () => void;
  identifyDisabled?: boolean;
  identifyTooltip?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {onStitch && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onStitch();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <PanelsLeftRight size={ICON.sm} className="text-text-secondary" />
          <span>{t("pano.menuItem")}</span>
        </button>
      )}
      {onIdentify && (
        <button
          type="button"
          disabled={identifyDisabled}
          title={identifyDisabled ? identifyTooltip : undefined}
          onClick={() => {
            if (identifyDisabled) return;
            onClose();
            onIdentify();
          }}
          className={clsx(
            "flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm",
            identifyDisabled
              ? "cursor-not-allowed text-text-tertiary opacity-50"
              : "text-text-primary hover:bg-bg-tertiary",
          )}
        >
          <span className="flex items-center gap-2">
            <Bird size={ICON.sm} className={identifyDisabled ? "text-text-tertiary" : "text-text-secondary"} />
            <span>{t("menu.birdid")}</span>
          </span>
          <Kbd>{IS_MAC ? "⌘⇧I" : "Ctrl+⇧I"}</Kbd>
        </button>
      )}
      {onRecordToAtlas && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onRecordToAtlas();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <TreePine size={ICON.sm} className="text-pick" />
          <span>{t("atlas.record.menuItem")}</span>
        </button>
      )}
    </>
  );
}
