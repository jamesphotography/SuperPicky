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
