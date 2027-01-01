import { useSyncExternalStore } from "react";

export interface CustomTag {
  /** Display label of the custom tag (e.g. "Red Fox", "赤狐", "White-tailed Deer"). */
  label: string;
  /** Number of times this tag has been applied. */
  count: number;
  /** Epoch milliseconds when this tag was last used. */
  lastUsedAt: number;
}

const STORAGE_KEY = "sp.customTags";
const MAX_TAGS = 40;

function loadTags(): CustomTag[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: CustomTag[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const label = typeof item.label === "string" ? item.label.trim() : "";
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        label,
        count: typeof item.count === "number" && item.count > 0 ? Math.floor(item.count) : 1,
        lastUsedAt: typeof item.lastUsedAt === "number" ? item.lastUsedAt : 0,
      });
    }
    return sortTags(out).slice(0, MAX_TAGS);
  } catch {
    return [];
  }
}

function sortTags(tags: CustomTag[]): CustomTag[] {
  return [...tags].sort((a, b) => b.count - a.count || b.lastUsedAt - a.lastUsedAt || a.label.localeCompare(b.label));
}

let current: CustomTag[] = loadTags();
const listeners = new Set<() => void>();

function persist(next: CustomTag[]) {
  current = sortTags(next).slice(0, MAX_TAGS);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    } catch {
      // Ignore storage quota errors in restricted environments.
    }
  }
  listeners.forEach((l) => l());
}

/**
 * 记录一次自定义标签的使用（大小写不敏感去重，累加频次并刷新最近使用时间）。
 *
 * Record one usage of a custom tag (case-insensitive dedup, increments frequency
 * and refreshes recency).
 */
export function recordCustomTag(rawLabel: string): void {
  const label = rawLabel.trim();
  if (!label) return;
  const key = label.toLowerCase();
  const now = Date.now();
  const existing = current.find((t) => t.label.toLowerCase() === key);
  if (existing) {
    persist(
      current.map((t) =>
        t.label.toLowerCase() === key ? { label, count: t.count + 1, lastUsedAt: now } : t,
      ),
    );
  } else {
    persist([...current, { label, count: 1, lastUsedAt: now }]);
  }
}

/**
 * 从常用自定义标签云中移除指定标签。
 *
 * Remove a tag from the custom tag cloud.
 */
export function removeCustomTag(label: string): void {
  const key = label.trim().toLowerCase();
  persist(current.filter((t) => t.label.toLowerCase() !== key));
}

/**
 * 读取当前常用自定义标签列表（按使用频次与最近使用排序）。
 *
 * Return the current custom tag cloud sorted by usage count then recency.
 */
export function getCustomTags(): CustomTag[] {
  return current;
}

/**
 * 订阅常用自定义标签列表的 React Hook。
 *
 * React hook subscribing to the persisted custom tag cloud.
 */
export function useCustomTags(): CustomTag[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/**
 * 仅用于单元测试重置内存与本地存储状态。
 *
 * Reset in-memory and localStorage state (tests only).
 */
export function _resetCustomTagsForTest(): void {
  current = [];
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(STORAGE_KEY);
  }
  listeners.forEach((l) => l());
}
