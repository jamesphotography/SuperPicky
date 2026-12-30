import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { DIALOG_WIDTH, DialogShell } from "../FileOpsDialogs";
import { Button } from "../ui";
import { useEscape } from "./escLayers";

/** 移除前确认；默认焦点在「取消」，回车不会误删。
 *  Confirm before removing; focus starts on Cancel so Enter cannot remove by accident. */
export function ConfirmRemoveDialog({
  kind,
  onConfirm,
  onClose,
}: {
  kind: "artwork" | "record";
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  useEscape(true, onClose);
  return (
    <DialogShell title={t(`atlas.remove.${kind}Title`)} onClose={onClose} widthClass={DIALOG_WIDTH.confirm}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="m-0 text-text-secondary">{t(`atlas.remove.${kind}Body`)}</p>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose} autoFocus>
            {t("batches.cancel")}
          </Button>
          <Button variant="primary" icon={Trash2} onClick={onConfirm}>
            {t("atlas.remove.confirm")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
