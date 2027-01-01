export function formatCoords(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

function valid(lat: number, lon: number): { lat: number; lon: number } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

const NUM = "[-+]?\\d+(?:\\.\\d+)?";

function dmsPart(m: RegExpMatchArray): number {
  const deg = parseFloat(m[1]);
  const min = m[2] ? parseFloat(m[2]) : 0;
  const sec = m[3] ? parseFloat(m[3]) : 0;
  const v = deg + min / 60 + sec / 3600;
  return m[4] === "S" || m[4] === "W" ? -v : v;
}

function parseDms(text: string): { lat: number; lon: number } | null {
  const re = /(\d+(?:\.\d+)?)\s*°\s*(?:(\d+(?:\.\d+)?)\s*['′’]\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|″|”|''|′′)\s*)?([NSEW])/gi;
  const parts = [...text.toUpperCase().matchAll(re)];
  if (parts.length !== 2) return null;
  const [a, b] = parts;
  const aLat = a[4] === "N" || a[4] === "S";
  const bLat = b[4] === "N" || b[4] === "S";
  if (aLat === bLat) return null;
  const [la, lo] = aLat ? [a, b] : [b, a];
  return valid(dmsPart(la), dmsPart(lo));
}

export function parseCoords(text: string): { lat: number; lon: number } | null {
  const s = text.trim();
  if (!s) return null;
  const precise = s.match(new RegExp(`!3d(${NUM})!4d(${NUM})`));
  if (precise) return valid(parseFloat(precise[1]), parseFloat(precise[2]));
  const at = s.match(new RegExp(`@(${NUM}),(${NUM})`));
  if (at) return valid(parseFloat(at[1]), parseFloat(at[2]));
  if (s.includes("°")) return parseDms(s);
  const plain = s.match(new RegExp(`^(${NUM})\\s*(?:[,，]\\s*|\\s+)(${NUM})$`));
  if (plain) return valid(parseFloat(plain[1]), parseFloat(plain[2]));
  return null;
}
