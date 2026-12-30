import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Star } from "lucide-react";
import { DIALOG_WIDTH, DialogShell } from "../FileOpsDialogs";
import { Button, ErrorBanner, IconButton } from "../ui";
import { artworkUpdate, atlasErrorText, atlasUpdateArtwork, type ArtworkItem } from "./atlasApi";
import { useEscape } from "./escLayers";

const FIELD = "w-full rounded-md border border-border-color bg-bg-primary px-2 py-1.5 text-text-primary outline-none focus:border-accent";

/** 编辑评级、备注、标签（只存图鉴库，不改照片文件）。
 *  Edit rating, note and tags; stored in the atlas only, the file is not touched. */
export function EditArtworkDialog({
  artwork,
  onSaved,
  onClose,
}: {
  artwork: ArtworkItem;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [rating, setRating] = useState(artwork.rating);
  const [caption, setCaption] = useState(artwork.caption ?? "");
  const [tags, setTags] = useState(artwork.tags.join("，"));
  const [error, setError] = useState<string | null>(null);
  useEscape(true, onClose);

  const save = async () => {
    try {
      await atlasUpdateArtwork(artworkUpdate(artwork, { rating, caption, tags }));
      onSaved();
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };

  return (
    <DialogShell title={t("atlas.edit.title")} onClose={onClose} widthClass={DIALOG_WIDTH.form}>
      <div className="flex flex-col gap-3 text-sm text-text-secondary">
        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
        <div className="flex items-center gap-1">
          <span className="mr-2">{t("atlas.edit.rating")}</span>
          {[1, 2, 3, 4, 5].map((n) => (
            // 再点当前星级即清零 / Clicking the current rating clears it.
            <IconButton
              key={n}
              size="sm"
              icon={Star}
              label={`${n}★`}
              active={n <= rating}
              onClick={() => setRating(n === rating ? 0 : n)}
            />
          ))}
        </div>
        <label className="flex flex-col gap-1">
          {t("atlas.edit.caption")}
          <textarea className={FIELD} rows={3} value={caption} onChange={(e) => setCaption(e.target.value)} autoFocus />
        </label>
        <label className="flex flex-col gap-1">
          {t("atlas.edit.tags")}
          <input className={FIELD} value={tags} onChange={(e) => setTags(e.target.value)} />
        </label>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("batches.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void save()}>
            {t("atlas.edit.save")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
