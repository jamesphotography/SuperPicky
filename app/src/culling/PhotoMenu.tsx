import { useTranslation } from "react-i18next";
import { Bird, Feather, PanelsLeftRight, TreePine } from "lucide-react";
import clsx from "clsx";
import { IS_MAC } from "../platform";
import { ICON, Kbd } from "../ui";

/** 右键菜单里的改鸟种：`current` 是这张照片现在的鸟种，没认出时为空。Species items of the photo menu. */
export interface SpeciesMenu {
  /** 会改几张；0 = 这张没有选片记录，改不了。How many photos change; 0 = this one has no culling record. */
  count: number;
  current: string;
  /** 这张是修后的版本，鸟种跟原片走 / An edited version: its species is the original's. */
  edited?: boolean;
  /** `whole` = 这个鸟种的照片全部改掉。`whole` retags every photo of the current species. */
  onEdit: (whole: boolean) => void;
}

/** 改鸟种、批量改、整种改（4.x 右键菜单里就有）/ Change species: one, several, or the whole species. */
export function SpeciesMenuItems({ species, onClose }: { species?: SpeciesMenu; onClose: () => void }) {
  const { t } = useTranslation();
  if (!species) return null;
  // 变灰并说明原因：直接不显示，用户会以为功能没了。
  // Greyed out with the reason: hidden, it looked as if the feature was gone.
  if (species.count === 0) {
    return (
      <>
        <button
          type="button"
          disabled
          title={t(species.edited ? "spSpecies.editedHint" : "spSpecies.noRecordHint")}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-tertiary"
        >
          <Feather size={ICON.sm} className="shrink-0" />
          <span>{t(species.edited ? "spSpecies.edited" : "spSpecies.noRecord")}</span>
        </button>
        <div className="my-1 border-t border-border-color" />
      </>
    );
  }
  const item = (whole: boolean, label: string) => (
    <button
      type="button"
      onClick={() => {
        onClose();
        species.onEdit(whole);
      }}
      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
    >
      <Feather size={ICON.sm} className="shrink-0 text-select" />
      <span>{label}</span>
    </button>
  );
  return (
    <>
      {item(false, species.count > 1 ? t("spSpecies.editSelected", { count: species.count }) : t("spSpecies.edit"))}
      {species.current && item(true, t("spSpecies.editWhole", { name: species.current }))}
      <div className="my-1 border-t border-border-color" />
    </>
  );
}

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
