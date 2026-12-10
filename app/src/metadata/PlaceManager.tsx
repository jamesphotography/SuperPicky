import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import clsx from "clsx";
import { DialogShell } from "../FileOpsDialogs";
import { Button } from "../ui";
import { formatCoords } from "./coords";
import { hasCoords, isCompletePlace, PlaceEditor, type PlaceDraft } from "./PlaceEditor";
import { deletePlace, savePlace, usePlaces, type Place } from "./presets";
import { ConfirmDeleteButton, useAutosave, useEscape } from "./shared";

export function newPlaceDraft(name = ""): PlaceDraft {
  return { id: crypto.randomUUID(), name, lat: null, lon: null };
}

export function PlaceManager({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  useEscape(onClose);
  const places = usePlaces();
  const [draft, setDraft] = useState<PlaceDraft | null>(places[0] ?? null);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusName = useRef(false);
  const { touch, flush, cancel } = useAutosave<PlaceDraft>(
    (d) => {
      if (isCompletePlace(d)) savePlace(d);
    },
    isCompletePlace,
  );

  useEffect(() => {
    if (focusName.current && draft) {
      focusName.current = false;
      nameRef.current?.focus();
    }
  }, [draft?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (p: PlaceDraft | null) => {
    flush();
    setDraft(p);
  };
  const create = () => {
    flush();
    focusName.current = true;
    setDraft(newPlaceDraft());
  };
  const remove = () => {
    if (!draft) return;
    cancel();
    const id = draft.id;
    deletePlace(id);
    setDraft(places.find((p) => p.id !== id) ?? null);
  };

  const list: PlaceDraft[] = draft && !places.some((p) => p.id === draft.id) ? [...places, draft] : places;

  return (
    <DialogShell title={t("ingest.meta.placesTitle")} onClose={onClose} widthClass="max-w-3xl">
      <div className="flex h-[70vh] gap-3 text-sm">
        <div className="flex w-52 shrink-0 flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" icon={Plus} onClick={create}>
              {t("ingest.meta.new")}
            </Button>
            <ConfirmDeleteButton key={draft?.id ?? "none"} disabled={!draft} onConfirm={remove} />
          </div>
          <div className="flex-1 overflow-y-auto rounded-md border border-border-color bg-bg-primary/60 p-1">
            {list.length === 0 && (
              <div className="px-2 py-3 text-xs text-text-tertiary">{t("ingest.meta.emptyList")}</div>
            )}
            {list.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => select(p)}
                className={clsx(
                  "block w-full rounded px-2 py-1.5 text-left text-xs transition-colors",
                  p.id === draft?.id
                    ? "bg-card-active text-text-primary"
                    : "text-text-secondary hover:bg-bg-secondary hover:text-text-primary",
                )}
              >
                <div className="truncate">{p.name || t("ingest.meta.placeNew")}</div>
                {p.lat !== null && p.lon !== null && (
                  <div className="truncate text-[10px] text-text-tertiary">{formatCoords(p.lat, p.lon)}</div>
                )}
              </button>
            ))}
          </div>
          <div className="text-[11px] text-text-tertiary">{t("ingest.meta.deletedCopyNote")}</div>
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto pr-1">
          {draft && (
            <PlaceEditor
              key={draft.id}
              value={draft}
              nameRef={nameRef}
              onChange={(p) => {
                setDraft(p);
                touch(p);
              }}
              onBlur={flush}
            />
          )}
        </div>
      </div>
      <div className="flex justify-end">
        <Button variant="primary" onClick={onClose}>
          {t("ingest.meta.close")}
        </Button>
      </div>
    </DialogShell>
  );
}

/** Dialog used from the per-day picker: define a place, optionally keep it as a saved place. */
export function NewPlaceDialog({
  onUse,
  onClose,
}: {
  onUse: (place: Place) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  useEscape(onClose);
  const [draft, setDraft] = useState<PlaceDraft>(() => newPlaceDraft());
  // Most per-day places are one-off: not saved by default, and then a name is optional.
  const [save, setSave] = useState(false);
  const ok = save ? isCompletePlace(draft) : hasCoords(draft);
  return (
    <DialogShell title={t("ingest.meta.placeNew")} onClose={onClose} widthClass="max-w-xl">
      <div className="max-h-[70vh] overflow-y-auto pr-1">
        <PlaceEditor value={draft} onChange={setDraft} nameOptional={!save} />
      </div>
      <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
        <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
        {t("ingest.meta.saveAsFavorite")}
      </label>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {t("ingest.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={!ok}
          onClick={() => {
            if (!hasCoords(draft) || (save && !isCompletePlace(draft))) return;
            const place: Place = { ...draft, name: draft.name.trim() };
            if (save) savePlace(place);
            onUse(place);
          }}
        >
          {t("ingest.meta.useThisPlace")}
        </Button>
      </div>
    </DialogShell>
  );
}
