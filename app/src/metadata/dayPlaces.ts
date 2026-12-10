import type { DaySummary } from "../api";
import type { Place } from "./presets";

export type DayPlaceChoice =
  | { kind: "none" }
  | { kind: "place"; place: Place }
  | { kind: "suggested"; lat: number; lon: number };

export function needsPlace(day: DaySummary): boolean {
  return day.missingGps > 0;
}

export function initialDayPlaces(days: DaySummary[]): Record<string, DayPlaceChoice> {
  const out: Record<string, DayPlaceChoice> = {};
  for (const d of days) {
    if (!needsPlace(d)) continue;
    out[d.date] = d.suggested
      ? { kind: "suggested", lat: d.suggested[0], lon: d.suggested[1] }
      : { kind: "none" };
  }
  return out;
}

/** Re-resolve a place choice against the current saved places (edits apply; deleted -> snapshot). */
export function resolveDayPlace(choice: DayPlaceChoice, places: Place[]): DayPlaceChoice {
  if (choice.kind !== "place") return choice;
  const cur = places.find((p) => p.id === choice.place.id);
  return cur ? { kind: "place", place: cur } : choice;
}
