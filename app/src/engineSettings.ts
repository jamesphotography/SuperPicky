import type { EngineFieldCondition, EngineSettingField, EngineSettingSection } from "./api";

/** Field types the settings window can render; others are hidden (newer engine, older app). */
export const RENDERED_TYPES = new Set(["bool", "int", "float", "enum", "string_list", "country_region"]);

/**
 * Engine pages Birdsville shows. `labs` (video while culling) is left out: Birdsville runs
 * culling through the engine's command line, which does not process videos.
 */
export const SHOWN_PAGES = ["common", "advanced"] as const;

/** Every field's current value by key. */
export function valuesOf(sections: readonly EngineSettingSection[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const s of sections) for (const f of s.fields) out[f.key] = f.value;
  return out;
}

/** Whether a `visible_when` / `enabled_when` condition holds; no condition holds. */
export function conditionHolds(cond: EngineFieldCondition | undefined, values: Record<string, unknown>): boolean {
  if (!cond) return true;
  const v = values[cond.key];
  if (cond.in) return cond.in.some((x) => x === v);
  return v === cond.equals;
}

/** Sections of one page, ordered, with only renderable visible fields; empty sections dropped. */
export function pageSections(
  sections: readonly EngineSettingSection[],
  page: string,
  values: Record<string, unknown>,
): EngineSettingSection[] {
  return sections
    .filter((s) => s.page === page)
    .sort((a, b) => a.order - b.order)
    .map((s) => ({
      ...s,
      fields: s.fields.filter((f) => RENDERED_TYPES.has(f.type) && conditionHolds(f.visible_when, values)),
    }))
    .filter((s) => s.fields.length > 0);
}

/** The `value` part of a `key=value` pair for `config set`: enums raw, everything else JSON. */
export function encodeValue(field: Pick<EngineSettingField, "type">, value: unknown): string {
  if (field.type === "enum" || field.type === "string") return String(value);
  return JSON.stringify(value ?? null);
}

/** Rounds a slider value to the field's step (avoids 4.800000001 from float steps). */
export function snapToStep(value: number, field: Pick<EngineSettingField, "min" | "step" | "type">): number {
  const step = field.step ?? (field.type === "int" ? 1 : 0.1);
  const base = field.min ?? 0;
  const snapped = base + Math.round((value - base) / step) * step;
  const decimals = (String(step).split(".")[1] ?? "").length;
  return Number(snapped.toFixed(decimals));
}
