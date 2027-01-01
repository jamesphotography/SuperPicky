/**
 * 选鸟首页识鸟国家 / 省州选择纯逻辑（与引擎 `core/country_shortlist.py` 保持一致）。
 * Pure helpers for the workbench Bird-ID country/region picker (aligned with `core/country_shortlist.py`).
 */
import type { EngineCountry, EngineCountryList } from "./api";

export interface BirdIdLocation {
  country: string | null;
  region: string | null;
}

/** 引擎常用国家列表上限，与 core/country_shortlist.py MAX_SHORTLIST 一致。 */
export const MAX_SHORTLIST = 20;

/**
 * 归一化引擎 `regions` 返回的国家列表：引擎后端（tools/cli_config.py）的 `shortlist` 是国家代码数组
 * （`string[]`，如 `["AU","CN"]`），前端统一映射成 `EngineCountry[]`（同时兼容对象数组）。
 *
 * Normalize the raw `regions` payload: the engine returns `shortlist` as ISO code strings
 * (`string[]`), which we resolve against `countries` into `EngineCountry[]` (passing through
 * objects if already resolved).
 */
export function normalizeCountryList(
  raw: {
    auto_label: string;
    shortlist?: ReadonlyArray<string | EngineCountry> | null;
    countries?: ReadonlyArray<EngineCountry> | null;
  } | null,
): EngineCountryList | null {
  if (!raw) return null;
  const countries = Array.isArray(raw.countries) ? [...raw.countries] : [];
  const byCode = new Map<string, EngineCountry>(countries.map((c) => [c.code.toUpperCase(), c]));
  const seen = new Set<string>();
  const shortlist: EngineCountry[] = [];
  for (const item of raw.shortlist ?? []) {
    const code = (typeof item === "string" ? item : item?.code)?.trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    const resolved = byCode.get(code) ?? (typeof item === "object" && item ? item : null);
    if (!resolved) continue;
    seen.add(code);
    shortlist.push(resolved);
  }
  return {
    auto_label: raw.auto_label,
    shortlist,
    countries,
  };
}

/**
 * 解析 `config get` 返回的 `birdid_location` 字段（`{ country, region }` 或 `null`）。
 * Parse the `birdid_location` value returned by `config get`.
 */
export function parseBirdIdLocation(raw: unknown): BirdIdLocation | null {
  if (raw === null) return { country: null, region: null };
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const country = typeof obj.country === "string" && obj.country.trim() ? obj.country.trim().toUpperCase() : null;
  const region =
    country && typeof obj.region === "string" && obj.region.trim() ? obj.region.trim().toUpperCase() : null;
  return { country, region };
}

/**
 * 序列化为引擎 `config set` 接受的 `birdid_location` 键值对（引擎 `_parse_location` 按 JSON 解析）。
 * Encode a Bird-ID location for `config set birdid_location=...`.
 */
export function locationPair(country: string | null, region: string | null): [string, string] {
  const cleanCountry = country && country.trim() ? country.trim().toUpperCase() : null;
  const cleanRegion = cleanCountry && region && region.trim() ? region.trim().toUpperCase() : null;
  return ["birdid_location", JSON.stringify({ country: cleanCountry, region: cleanRegion })];
}

/**
 * 将新选中的国家前置到常用国家首位（已在常用列表中则保持原位不打乱顺序），
 * 与引擎 `core/country_shortlist.py::add_country` 规则完全一致。
 *
 * Prepend a newly picked country to the front of `shortlist` (keeping existing entries in place),
 * mirroring `core/country_shortlist.py::add_country`.
 */
export function promoteCountryInShortlist(
  list: EngineCountryList,
  code: string | null,
  maxShortlist = MAX_SHORTLIST,
): EngineCountryList {
  if (!code) return list;
  const norm = code.trim().toUpperCase();
  if (!norm || list.shortlist.some((c) => c.code === norm)) return list;
  const match = list.countries.find((c) => c.code === norm);
  if (!match) return list;
  return {
    ...list,
    shortlist: [match, ...list.shortlist].slice(0, maxShortlist),
  };
}

/**
 * 按名称或两字国家代码筛选国家列表（不区分大小写）。
 * Filter countries by display name or 2-letter ISO code (case-insensitive).
 */
export function filterCountries(countries: readonly EngineCountry[], query: string): EngineCountry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...countries];
  return countries.filter(
    (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q),
  );
}

/**
 * 返回不在当前常用国家列表里的其余国家，便于「更多国家」浏览。
 * Return countries not currently in `shortlist`.
 */
export function otherCountries(list: EngineCountryList): EngineCountry[] {
  const inShortlist = new Set(list.shortlist.map((c) => c.code));
  return list.countries.filter((c) => !inShortlist.has(c.code));
}

/**
 * 根据国家代码查找显示名；找不到时回退到代码本身。
 * Look up a country's display name from shortlist or all countries, falling back to the code.
 */
export function countryDisplayName(list: EngineCountryList | null, code: string | null): string | null {
  if (!code) return null;
  const norm = code.trim().toUpperCase();
  const found =
    list?.shortlist.find((c) => c.code === norm) ?? list?.countries.find((c) => c.code === norm);
  return found?.name ?? norm;
}
