import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Check, MapPin, Search, X } from "lucide-react";
import type { Language } from "../i18n";
import { Button, ErrorBanner, IconButton, ICON, Switch } from "../ui";
import {
  atlasAddFieldRecord,
  atlasErrorText,
  atlasMatchSpeciesName,
  atlasRegionList,
  speciesName,
  type RegionInfo,
  type SpeciesInfo,
} from "./atlasApi";
import { SpeciesPicker } from "./SpeciesPicker";
import { useEscape } from "./escLayers";

export interface RecordCandidateInput {
  photoPath: string;
  fileName: string;
  speciesEn: string | null;
  speciesCn: string | null;
  birdBbox: string | null;
  shotAt: string | null;
  isFlying: boolean;
}

interface Props {
  candidate: RecordCandidateInput | null;
  onRecorded: (msg: string) => void;
  onClose: () => void;
}

/** One-step confirmation dialog triggered from the culling view's right-click menu. */
export function RecordConfirmDialog({ candidate, onRecorded, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [species, setSpecies] = useState<SpeciesInfo | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [regionCode, setRegionCode] = useState("");
  const [placeNote, setPlaceNote] = useState("");
  const [isFlying, setIsFlying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!candidate) return;
    let alive = true;
    setSpecies(null);
    setRegionCode("");
    setPlaceNote("");
    setIsFlying(candidate.isFlying);
    setError(null);

    const guess = candidate.speciesEn || candidate.speciesCn;
    if (guess) {
      void atlasMatchSpeciesName(guess)
        .then((sp) => alive && setSpecies(sp))
        .catch(() => {});
    }
    void atlasRegionList()
      .then((list) => alive && setRegions(list))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [candidate]);

  useEscape(candidate !== null, onClose);

  if (!candidate) return null;

  const submit = async () => {
    if (!species) return;
    setSaving(true);
    setError(null);
    try {
      const code = regionCode || null;
      const country = code ? (code.includes("-") ? code.split("-")[0] : code) : null;
      const region = code && code.includes("-") ? code : null;
      const res = await atlasAddFieldRecord({
        photoPath: candidate.photoPath,
        classId: species.classId,
        birdBbox: candidate.birdBbox,
        shotAt: candidate.shotAt,
        country,
        region,
        placeNote: placeNote.trim() || null,
        isFlying,
      });
      const spLabel = speciesName(species, lang);
      const msg = res.alreadyExisted
        ? t("atlas.record.alreadyRecorded", { species: spLabel })
        : res.litNewSpecies
          ? t("atlas.record.litNew", { species: spLabel })
          : t("atlas.record.saved", { species: spLabel });
      onRecorded(msg);
      onClose();
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      >
        <div
          role="dialog"
          aria-label={t("atlas.record.dialogTitle")}
          className="flex w-[28rem] max-w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bird size={ICON.md} className="text-accent" />
              <h2 className="text-base font-semibold text-text-primary">{t("atlas.record.dialogTitle")}</h2>
            </div>
            <IconButton icon={X} label={t("atlas.close")} onClick={onClose} />
          </div>

          <p className="text-xs text-text-secondary">{t("atlas.record.dialogDesc")}</p>
          <div className="truncate rounded-md bg-bg-primary px-3 py-1.5 text-xs text-text-secondary" title={candidate.photoPath}>
            {candidate.fileName}
          </div>

          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-text-secondary">{t("atlas.speciesLabel")}</label>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="flex h-9 items-center justify-between gap-2 rounded-md border border-border-color bg-bg-primary px-3 text-left text-sm text-text-primary hover:border-accent"
            >
              <span className="truncate">
                {species ? speciesName(species, lang) : t("atlas.record.chooseSpecies")}
              </span>
              <Search size={ICON.sm} className="shrink-0 text-text-tertiary" />
            </button>
          </div>

          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-1 text-xs font-medium text-text-secondary">
              <MapPin size={ICON.xs} />
              <span>{t("atlas.record.regionOptional")}</span>
            </label>
            <select
              value={regionCode}
              onChange={(e) => setRegionCode(e.target.value)}
              className="h-9 rounded-md border border-border-color bg-bg-primary pl-2.5 text-sm text-text-primary"
            >
              <option value="">{t("atlas.record.autoFromGps")}</option>
              {regions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.parent ? `  ↳ ${lang === "en" ? r.nameEn : r.nameZh}` : lang === "en" ? r.nameEn : r.nameZh} ({r.code})
                </option>
              ))}
            </select>
          </div>

          <input
            value={placeNote}
            onChange={(e) => setPlaceNote(e.target.value)}
            placeholder={t("atlas.placePlaceholder")}
            className="h-9 rounded-md border border-border-color bg-bg-primary px-3 text-sm text-text-primary outline-none focus:border-accent"
          />

          <Switch checked={isFlying} onChange={setIsFlying} label={t("atlas.flyingTag")} />

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose}>
              {t("atlas.cancel")}
            </Button>
            <Button variant="primary" icon={Check} disabled={!species || saving} onClick={() => void submit()}>
              {saving ? t("atlas.saving") : t("atlas.record.confirm")}
            </Button>
          </div>
        </div>
      </div>

      <SpeciesPicker
        open={pickerOpen}
        onPick={(sp) => {
          setSpecies(sp);
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}
