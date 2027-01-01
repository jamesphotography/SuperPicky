/** 上次播放开场的时间，用来判断今天播过没有、哪些鸟种是新收的。
 *  When the opening was last shown: whether it has played today, and which species are new since. */
import { localDay, type OpeningSeen } from "./openingPlan";

const KEY = "bv.atlasOpening";
/** 这次运行里最近一次自动播放用的起点，重播时新鸟种才不会消失。
 *  The starting point of this run's showing, so a replay still highlights the same new species. */
let sessionSince: string | null | undefined;

export function readSeen(): OpeningSeen | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    const { day, at } = (v ?? {}) as Partial<OpeningSeen>;
    return typeof day === "string" && typeof at === "string" ? { day, at } : null;
  } catch {
    return null;
  }
}

export function sinceFor(replay: boolean): string | null {
  return replay && sessionSince !== undefined ? sessionSince : (readSeen()?.at ?? null);
}

export function markSeen(since: string | null, now = new Date()) {
  sessionSince = since;
  localStorage.setItem(KEY, JSON.stringify({ day: localDay(now), at: now.toISOString() }));
}

/** 演示只自动播一次；它不算「播放过」，收进照片当天照样放用户自己的。
 *  The demo plays by itself only once. It does not count as a showing, so the user's own can play the same day. */
const DEMO_KEY = "bv.atlasOpeningDemo";
export const demoSeen = () => localStorage.getItem(DEMO_KEY) !== null;
export const markDemoSeen = () => localStorage.setItem(DEMO_KEY, "1");

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
