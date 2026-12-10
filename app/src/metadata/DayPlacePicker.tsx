import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { DaySummary } from "../api";
import { formatCoords } from "./coords";
import { needsPlace, resolveDayPlace, type DayPlaceChoice } from "./dayPlaces";
import { NewPlaceDialog, PlaceManager } from "./PlaceManager";
import { usePlaces, type Place } from "./presets";
import { inputCls } from "./shared";

interface Props {
  days: DaySummary[];
  choices: Record<string, DayPlaceChoice>;
  disabled: boolean;
  onChoose: (date: string, choice: DayPlaceChoice) => void;
  onSubOpen: (open: boolean) => void;
}

const NEW = "__new";
const MANAGE = "__manage";

function shortDate(d: string): string {
  return d.length >= 10 ? d.slice(5) : d;
}

export function DayPlaces({ days, choices, disabled, onChoose, onSubOpen }: Props) {
  const { t } = useTranslation();
  const places = usePlaces();
  const [newFor, setNewFor] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);

  const open = (n: string | null, m: boolean) => {
    setNewFor(n);
    setManaging(m);
    onSubOpen(n !== null || m);
  };

  const valueOf = (c: DayPlaceChoice | undefined): string => {
    if (!c || c.kind === "none") return "none";
    if (c.kind === "suggested") return "suggested";
    return `place:${c.place.id}`;
  };

  const change = (day: DaySummary, v: string) => {
    if (v === NEW) return open(day.date, false);
    if (v === MANAGE) return open(null, true);
    if (v === "none") return onChoose(day.date, { kind: "none" });
    if (v === "suggested" && day.suggested)
      return onChoose(day.date, { kind: "suggested", lat: day.suggested[0], lon: day.suggested[1] });
    if (v.startsWith("place:")) {
      const id = v.slice(6);
      const cur = choices[day.date];
      const place: Place | undefined =
        places.find((p) => p.id === id) ?? (cur?.kind === "place" && cur.place.id === id ? cur.place : undefined);
      if (place) onChoose(day.date, { kind: "place", place });
    }
  };

  return (
    <div className="flex flex-col gap-1">
      {days.map((d) => {
        const line = t("ingest.meta.dayLine", { date: shortDate(d.date), photos: d.photos, missing: d.missingGps });
        if (!needsPlace(d)) {
          return (
            <div key={d.date} className="flex items-center gap-2 text-xs text-text-tertiary">
              <span className="w-40 shrink-0 tabular-nums">
                {shortDate(d.date)} · {d.photos}
              </span>
              <span>
                {t("ingest.meta.allHaveGps")}
                {d.unknownGps > 0 && `（${t("ingest.meta.unknownN", { count: d.unknownGps })}）`}
              </span>
            </div>
          );
        }
        const choice = choices[d.date] && resolveDayPlace(choices[d.date], places);
        const copy = choice?.kind === "place" && !places.some((p) => p.id === choice.place.id) ? choice.place : null;
        return (
          <div key={d.date} className="flex items-center gap-2 text-xs text-text-secondary">
            <span className="min-w-0 flex-1 truncate tabular-nums" title={line}>
              {line}
              {d.unknownGps > 0 && `，${t("ingest.meta.unknownN", { count: d.unknownGps })}`}
            </span>
            <select
              className={`${inputCls} !w-56 shrink-0`}
              value={valueOf(choice)}
              disabled={disabled}
              onChange={(e) => change(d, e.target.value)}
            >
              <option value="none">{choice?.kind === "none" || !choice ? t("ingest.meta.setPlace") : t("ingest.meta.noPlace")}</option>
              {d.suggested && <option value="suggested">{t("ingest.meta.suggestedPlace")}</option>}
              {(places.length > 0 || copy) && (
                <optgroup label={t("ingest.meta.savedPlaces")}>
                  {copy && <option value={`place:${copy.id}`}>{copy.name || formatCoords(copy.lat, copy.lon)}</option>}
                  {places.map((p) => (
                    <option key={p.id} value={`place:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value={NEW}>{t("ingest.meta.newPlace")}</option>
              <option value={MANAGE}>{t("ingest.meta.managePlaces")}</option>
            </select>
            {choice?.kind === "suggested" && (
              <span className="shrink-0 text-[11px] text-text-tertiary">{t("ingest.meta.fromPhotos")}</span>
            )}
          </div>
        );
      })}
      {newFor && (
        <NewPlaceDialog
          onClose={() => open(null, false)}
          onUse={(place) => {
            onChoose(newFor, { kind: "place", place });
            open(null, false);
          }}
        />
      )}
      {managing && <PlaceManager onClose={() => open(null, false)} />}
    </div>
  );
}
