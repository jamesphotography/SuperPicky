export type MediaFilter = "all" | "photos" | "videos";

export interface MediaEntry {
  isVideo: boolean;
}

export function matchesMedia(entry: MediaEntry, media: MediaFilter): boolean {
  if (media === "all") return true;
  if (media === "videos") return entry.isVideo;
  return !entry.isVideo;
}
