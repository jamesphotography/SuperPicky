import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { locatePoint } from "../api";
import { formatCoords, parseCoords } from "./coords";
import type { Place } from "./presets";
import { Field, inputBadCls, inputCls } from "./shared";

/** A place being edited; coordinates are null until the user sets a pin. */
export type PlaceDraft = Omit<Place, "lat" | "lon"> & { lat: number | null; lon: number | null };

export function isCompletePlace(d: PlaceDraft): d is Place {
  return d.name.trim() !== "" && hasCoords(d);
}

export function hasCoords(d: PlaceDraft): d is Place {
  return d.lat !== null && d.lon !== null;
}

const PIN = L.divIcon({
  className: "",
  html: '<div style="width:16px;height:16px;border-radius:50% 50% 50% 0;background:var(--color-danger);border:2px solid white;transform:rotate(-45deg);box-shadow:0 1px 4px rgba(0,0,0,.6)"></div>',
  iconSize: [16, 16],
  iconAnchor: [3, 18],
});

interface Hit {
  name: string;
  lat: number;
  lon: number;
}

interface Props {
  value: PlaceDraft;
  onChange: (p: PlaceDraft) => void;
  onBlur?: () => void;
  nameRef?: React.Ref<HTMLInputElement>;
  /** One-off place: the name may stay empty (then no location name is written). */
  nameOptional?: boolean;
}

export function PlaceEditor({ value, onChange, onBlur, nameRef, nameOptional }: Props) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const moveRef = useRef<(lat: number, lon: number, pan: boolean) => void>(() => {});
  const [offline, setOffline] = useState(false);
  const [paste, setPaste] = useState("");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [searchState, setSearchState] = useState<"idle" | "busy" | "failed">("idle");
  const lastSearch = useRef(0);
  const locateSeq = useRef(0);

  const move = (lat: number, lon: number, pan: boolean) => {
    onChangeRef.current({ ...valueRef.current, lat, lon });
    if (pan) mapRef.current?.setView([lat, lon], Math.max(mapRef.current.getZoom(), 10));
    const seq = ++locateSeq.current;
    void locatePoint(lat, lon)
      .then((r) => {
        if (seq !== locateSeq.current) return;
        const cur = valueRef.current;
        if (cur.lat !== lat || cur.lon !== lon) return;
        onChangeRef.current({
          ...cur,
          countryCode: r.countryCode ?? undefined,
          country: r.country ?? undefined,
          state: r.state ?? undefined,
        });
      })
      .catch(() => {});
  };
  moveRef.current = move;

  // Create the map once.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const v = valueRef.current;
    const has = v.lat !== null && v.lon !== null;
    const map = L.map(el, { zoomControl: true, attributionControl: true }).setView(
      has ? [v.lat as number, v.lon as number] : [20, 0],
      has ? 10 : 2,
    );
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "© OpenStreetMap contributors",
    });
    tiles.on("tileerror", () => setOffline(true));
    tiles.on("tileload", () => setOffline(false));
    tiles.addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => moveRef.current(e.latlng.lat, e.latlng.lng, false));
    mapRef.current = map;
    const timer = window.setTimeout(() => map.invalidateSize(), 50);
    return () => {
      window.clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  // Keep the pin in sync with the coordinates.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (value.lat === null || value.lon === null) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    const ll: L.LatLngExpression = [value.lat, value.lon];
    if (!markerRef.current) {
      const m = L.marker(ll, { icon: PIN, draggable: true }).addTo(map);
      m.on("dragend", () => {
        const p = m.getLatLng();
        moveRef.current(p.lat, p.lng, false);
      });
      markerRef.current = m;
    } else markerRef.current.setLatLng(ll);
  }, [value.lat, value.lon]);

  const onPaste = (text: string) => {
    setPaste(text);
    const c = parseCoords(text);
    if (c) move(c.lat, c.lon, true);
  };
  const parsed = paste.trim() ? parseCoords(paste) : null;

  const runSearch = async () => {
    const q = query.trim();
    if (!q || searchState === "busy") return;
    setSearchState("busy");
    const wait = lastSearch.current + 1000 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastSearch.current = Date.now();
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(q)}`,
        { headers: { Accept: "application/json" } },
      );
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { display_name: string; lat: string; lon: string }[];
      setHits(
        data
          .map((d) => ({ name: d.display_name, lat: parseFloat(d.lat), lon: parseFloat(d.lon) }))
          .filter((h) => Number.isFinite(h.lat) && Number.isFinite(h.lon)),
      );
      setSearchState("idle");
    } catch {
      setHits(null);
      setSearchState("failed");
    }
  };

  const pickHit = (h: Hit) => {
    setHits(null);
    if (valueRef.current.name.trim() === "") {
      // Apply the name first; move() spreads valueRef to add the coordinates.
      valueRef.current = { ...valueRef.current, name: h.name.split(",")[0].trim() };
    }
    move(h.lat, h.lon, true);
  };

  const nameEmpty = value.name.trim() === "";
  const nameBad = nameEmpty && !nameOptional;
  const set = (patch: Partial<PlaceDraft>) => onChange({ ...value, ...patch });

  return (
    <div className="flex flex-col gap-2.5">
      <Field label={t("ingest.meta.name")} hint={nameBad ? t("ingest.meta.nameRequired") : nameEmpty ? t("ingest.meta.nameOptional") : undefined}>
        <input
          ref={nameRef}
          className={`${inputCls} ${nameBad ? inputBadCls : ""}`}
          value={value.name}
          onChange={(e) => set({ name: e.target.value })}
          onBlur={onBlur}
        />
      </Field>

      <div className="relative">
        <div ref={boxRef} className="h-56 w-full overflow-hidden rounded-md border border-border-color" />
        {offline && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-[1000] mx-auto w-fit rounded bg-black/70 px-2 py-1 text-xs text-warning">
            {t("ingest.meta.mapOffline")}
          </div>
        )}
      </div>
      <div className="text-xs text-text-tertiary">
        {value.lat !== null && value.lon !== null
          ? `${t("ingest.meta.coords")}: ${formatCoords(value.lat, value.lon)}`
          : t("ingest.meta.pickOnMap")}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Field label={t("ingest.meta.pasteCoords")} hint={parsed ? formatCoords(parsed.lat, parsed.lon) : t("ingest.meta.pasteHint")}>
          <input
            className={`${inputCls} ${paste.trim() && !parsed ? inputBadCls : ""}`}
            value={paste}
            onChange={(e) => onPaste(e.target.value)}
          />
        </Field>
        <div className="relative">
          <Field
            label={t("ingest.meta.search")}
            hint={
              searchState === "busy"
                ? t("ingest.meta.searching")
                : searchState === "failed"
                  ? t("ingest.meta.searchFailed")
                  : hits && hits.length === 0
                    ? t("ingest.meta.noResults")
                    : undefined
            }
          >
            <input
              className={inputCls}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void runSearch();
                }
              }}
            />
          </Field>
          {hits && hits.length > 0 && (
            <div className="absolute left-0 right-0 z-[1100] mt-0.5 max-h-40 overflow-y-auto rounded-md border border-border-color bg-bg-secondary shadow-lg">
              {hits.map((h, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => pickHit(h)}
                  className="block w-full truncate px-2 py-1.5 text-left text-xs text-text-secondary hover:bg-card-active hover:text-text-primary"
                  title={h.name}
                >
                  {h.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <Field label={t("ingest.meta.city")}>
          <input className={inputCls} value={value.city ?? ""} onChange={(e) => set({ city: e.target.value })} onBlur={onBlur} />
        </Field>
        <Field label={t("ingest.meta.state")}>
          <input className={inputCls} value={value.state ?? ""} onChange={(e) => set({ state: e.target.value })} onBlur={onBlur} />
        </Field>
        <Field label={t("ingest.meta.country")}>
          <input className={inputCls} value={value.country ?? ""} onChange={(e) => set({ country: e.target.value })} onBlur={onBlur} />
        </Field>
      </div>
      <Field label={t("ingest.meta.altitude")}>
        <input
          className={inputCls}
          inputMode="decimal"
          defaultValue={value.alt ?? ""}
          onChange={(e) => {
            const n = parseFloat(e.target.value);
            set({ alt: e.target.value.trim() !== "" && Number.isFinite(n) ? n : undefined });
          }}
          onBlur={onBlur}
        />
      </Field>
    </div>
  );
}
