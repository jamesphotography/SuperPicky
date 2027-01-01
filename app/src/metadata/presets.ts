import { useSyncExternalStore } from "react";
import type { ContactInfo, MetaUpdate, PlaceUpdate } from "../api";
import { getIngestPrefs, updateIngestPrefs } from "../ingest";

export interface MetaPreset {
  id: string;
  name: string;
  creator: string;
  credit: string;
  copyright: string;
  copyrightUrl: string;
  usageTerms: string;
  email: string;
  website: string;
  phone: string;
  city: string;
  country: string;
  keywords: string[];
}

export interface Place {
  id: string;
  name: string;
  lat: number;
  lon: number;
  alt?: number;
  countryCode?: string;
  country?: string;
  state?: string;
  city?: string;
}

const PRESETS_KEY = "bv.metaPresets";
const PLACES_KEY = "bv.places";

const STR_FIELDS = [
  "name",
  "creator",
  "credit",
  "copyright",
  "copyrightUrl",
  "usageTerms",
  "email",
  "website",
  "phone",
  "city",
  "country",
] as const;

function readArray(key: string): unknown[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function parsePreset(r: unknown): MetaPreset | null {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  const p: MetaPreset = { ...emptyPreset(o.id, "") };
  for (const f of STR_FIELDS) {
    if (typeof o[f] === "string") p[f] = o[f];
  }
  if (Array.isArray(o.keywords)) p.keywords = o.keywords.filter((k): k is string => typeof k === "string");
  return p;
}

function optStr(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function parsePlace(r: unknown): Place | null {
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id || typeof o.name !== "string") return null;
  if (typeof o.lat !== "number" || typeof o.lon !== "number") return null;
  if (!Number.isFinite(o.lat) || !Number.isFinite(o.lon)) return null;
  const p: Place = { id: o.id, name: o.name, lat: o.lat, lon: o.lon };
  if (typeof o.alt === "number" && Number.isFinite(o.alt)) p.alt = o.alt;
  for (const f of ["countryCode", "country", "state", "city"] as const) {
    const v = optStr(o[f]);
    if (v !== undefined) p[f] = v;
  }
  return p;
}

export function loadMetaPresets(): MetaPreset[] {
  return readArray(PRESETS_KEY).map(parsePreset).filter((p): p is MetaPreset => p !== null);
}

export function loadPlaces(): Place[] {
  return readArray(PLACES_KEY).map(parsePlace).filter((p): p is Place => p !== null);
}

let presets: MetaPreset[] = loadMetaPresets();
let places: Place[] = loadPlaces();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Re-read both stores from localStorage (used by tests). */
export function reloadMetadataStores(): void {
  presets = loadMetaPresets();
  places = loadPlaces();
  emit();
}

function persist(key: string, value: unknown) {
  if (typeof localStorage !== "undefined") localStorage.setItem(key, JSON.stringify(value));
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  return list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item];
}

export function getMetaPresets(): MetaPreset[] {
  return presets;
}
export function getPlaces(): Place[] {
  return places;
}
export function useMetaPresets(): MetaPreset[] {
  return useSyncExternalStore(subscribe, getMetaPresets);
}
export function usePlaces(): Place[] {
  return useSyncExternalStore(subscribe, getPlaces);
}

function emptyPreset(id: string, name: string): MetaPreset {
  return {
    id,
    name,
    creator: "",
    credit: "",
    copyright: "",
    copyrightUrl: "",
    usageTerms: "",
    email: "",
    website: "",
    phone: "",
    city: "",
    country: "",
    keywords: [],
  };
}

export function newMetaPreset(name: string): MetaPreset {
  return emptyPreset(crypto.randomUUID(), name);
}

export function duplicateMetaPreset(p: MetaPreset, suffix: string): MetaPreset {
  return { ...p, keywords: [...p.keywords], id: crypto.randomUUID(), name: p.name + suffix };
}

export function saveMetaPreset(p: MetaPreset): void {
  presets = upsert(presets, p);
  persist(PRESETS_KEY, presets);
  emit();
}

export function deleteMetaPreset(id: string): void {
  presets = presets.filter((p) => p.id !== id);
  persist(PRESETS_KEY, presets);
  if (getIngestPrefs().metaPresetId === id) updateIngestPrefs({ metaPresetId: null });
  emit();
}

export function savePlace(p: Place): void {
  places = upsert(places, p);
  persist(PLACES_KEY, places);
  emit();
}

export function deletePlace(id: string): void {
  places = places.filter((p) => p.id !== id);
  persist(PLACES_KEY, places);
  emit();
}

function nonEmpty(s: string | undefined): string | undefined {
  const t = s?.trim();
  return t ? t : undefined;
}

export function toMetaUpdate(p: MetaPreset): MetaUpdate {
  const out: MetaUpdate = {};
  const set = <K extends "creator" | "credit" | "rights" | "webStatement" | "usageTerms">(k: K, v: string) => {
    const t = nonEmpty(v);
    if (t !== undefined) out[k] = t;
  };
  set("creator", p.creator);
  set("credit", p.credit);
  set("rights", p.copyright);
  set("webStatement", p.copyrightUrl);
  set("usageTerms", p.usageTerms);
  const contact: ContactInfo = {};
  const email = nonEmpty(p.email);
  const url = nonEmpty(p.website);
  const phone = nonEmpty(p.phone);
  const city = nonEmpty(p.city);
  const country = nonEmpty(p.country);
  if (email) contact.email = email;
  if (url) contact.url = url;
  if (phone) contact.phone = phone;
  if (city) contact.city = city;
  if (country) contact.country = country;
  if (Object.keys(contact).length > 0) out.contact = contact;
  const kws = [...new Set(p.keywords.map((k) => k.trim()).filter((k) => k))];
  if (kws.length > 0) out.keywords = kws;
  return out;
}

export function toPlaceUpdate(p: Place): PlaceUpdate {
  const out: PlaceUpdate = { lat: p.lat, lon: p.lon };
  if (p.alt !== undefined) out.alt = p.alt;
  const loc = nonEmpty(p.name);
  if (loc) out.location = loc;
  const city = nonEmpty(p.city);
  if (city) out.city = city;
  const state = nonEmpty(p.state);
  if (state) out.state = state;
  const country = nonEmpty(p.country);
  if (country) out.country = country;
  const cc = nonEmpty(p.countryCode);
  if (cc) out.countryCode = cc;
  return out;
}
