import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { FolderOpen, Image, Images, RotateCw, Settings2 } from "lucide-react";
import { Grid } from "./Grid";
import { DevHud, type OpenTiming } from "./DevHud";
import { Opened, initialFolder, openFolder, report, thumbStats } from "./api";
import { autoScroll, FrameSummary } from "./perf";
import { LANGUAGES, setLanguage, type Language } from "./i18n";
import { updateSettings, useSettings } from "./settings";
import { Button, IconButton, Popover, SegmentedControl, Slider, Switch } from "./ui";
import clsx from "clsx";

const IS_MAC = navigator.userAgent.includes("Mac");

export default function App() {
  const [folder, setFolder] = useState<Opened | null>(null);
  const [recursive, setRecursive] = useState(false);
  const [cellSize, setCellSize] = useState(220);
  const [error, setError] = useState<string | null>(null);
  const [timing, setTiming] = useState<OpenTiming | null>(null);
  const { t, i18n } = useTranslation();
  const settings = useSettings();
  const [bench, setBench] = useState<FrameSummary | "running" | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const benchMode = useRef(false);

  // First-screen bookkeeping lives in refs: thumbnails load hundreds of times a second.
  const openStart = useRef(0);
  const firstScreen = useRef<{ count: number; seen: Set<number>; done: boolean }>({
    count: 0,
    seen: new Set(),
    done: true,
  });

  const load = useCallback(async (path: string, rec: boolean) => {
    setError(null);
    setBench(null);
    openStart.current = performance.now();
    firstScreen.current = { count: 0, seen: new Set(), done: false };
    try {
      const opened = await openFolder(path, rec);
      setFolder(opened);
      setTiming({ listMs: opened.listMs });
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const gridMs = performance.now() - openStart.current;
          setTiming((t) => (t ? { ...t, gridMs } : t));
        }),
      );
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const onFirstScreen = useCallback((count: number) => {
    firstScreen.current.count = count;
    setTiming((t) => (t ? { ...t, firstScreenCount: count } : t));
  }, []);

  const onThumbLoaded = useCallback((idx: number) => {
    const fs = firstScreen.current;
    if (fs.done || (fs.count > 0 && idx >= fs.count)) return;
    fs.seen.add(idx);
    if (fs.count > 0 && fs.seen.size >= fs.count) {
      fs.done = true;
      const ms = performance.now() - openStart.current;
      setTiming((t) => (t ? { ...t, firstScreenMs: ms } : t));
    }
  }, []);

  useEffect(() => {
    void initialFolder().then((init) => {
      if (init) {
        benchMode.current = init.bench;
        setRecursive(init.recursive);
        void load(init.path, init.recursive);
      }
    });
  }, [load]);

  // BV_BENCH=1: once the first screen is filled, run the scroll test and
  // print everything to the terminal.
  const ranBench = useRef(false);
  useEffect(() => {
    if (!benchMode.current || ranBench.current || !folder || timing?.firstScreenMs === undefined) return;
    ranBench.current = true;
    const tm = timing;
    void (async () => {
      await report(
        `open ${folder.root} (${folder.entries.length} files): list ${tm.listMs.toFixed(1)} ms, grid ${tm.gridMs?.toFixed(0)} ms, ` +
          `first screen (${tm.firstScreenCount}) ${tm.firstScreenMs?.toFixed(0)} ms`,
      );
      await new Promise((r) => setTimeout(r, 500));
      const el = scrollRef.current!;
      for (const speed of [3000, 12000]) {
        const b = await autoScroll(el, speed);
        const s = await thumbStats();
        await report(
          `scroll ${speed} px/s: ${b.fps.toFixed(1)} fps over ${b.seconds.toFixed(1)} s, p50 ${b.p50.toFixed(1)} / ` +
            `p95 ${b.p95.toFixed(1)} / p99 ${b.p99.toFixed(1)} / max ${b.max.toFixed(1)} ms, janky ${b.janky}/${b.frames}; ` +
            `thumbs ${s.generated} (${(s.genMsTotal / Math.max(1, s.generated)).toFixed(1)} ms avg), ` +
            `cancelled ${s.cancelled}, failed ${s.failed}, hits ${s.cacheHits}, ${s.cacheMb.toFixed(0)} MB`,
        );
      }
      await report("bench done");
    })();
  }, [folder, timing]);

  const pick = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") void load(dir, recursive);
  };

  const runBench = async () => {
    const el = scrollRef.current;
    if (!el) return;
    setBench("running");
    setBench(await autoScroll(el, 3000));
  };

  const folderName = folder ? folder.root.split(/[\\/]/).filter(Boolean).pop() ?? folder.root : "";

  return (
    <div className={clsx("flex h-full flex-col gap-1.5 p-1.5", IS_MAC && "pt-1")}>
      {/* macOS: the title bar is hidden and the traffic lights sit over this bar. */}
      <header
        data-tauri-drag-region
        className={clsx("flex h-11 shrink-0 items-center gap-2 rounded-lg bg-bg-secondary px-2", IS_MAC && "pl-[78px]")}
      >
        <Button variant="primary" icon={FolderOpen} onClick={pick}>
          {t("toolbar.openFolder")}
        </Button>
        {folder && (
          <IconButton icon={RotateCw} label={t("toolbar.reload")} onClick={() => void load(folder.root, recursive)} />
        )}
        {folder && (
          <div className="ml-1 flex min-w-0 items-baseline gap-2" title={folder.root}>
            <span className="truncate text-md font-semibold">{folderName}</span>
            <span className="tabular shrink-0 text-sm text-text-secondary">
              {t("toolbar.fileCount", { count: folder.entries.length })}
            </span>
          </div>
        )}

        <div className="ml-auto flex items-center gap-4">
          <Switch checked={recursive} onChange={setRecursive} label={t("toolbar.subfolders")} />
          <Slider
            className="w-36"
            label={t("toolbar.thumbSize")}
            min={120}
            max={480}
            step={10}
            value={cellSize}
            onChange={setCellSize}
            iconMin={Image}
            iconMax={Image}
          />
          <Popover
            trigger={(isOpen, toggle) => (
              <IconButton icon={Settings2} label={t("toolbar.settings")} active={isOpen} onClick={toggle} />
            )}
          >
            <div className="flex w-64 flex-col gap-3">
              <SettingRow label={t("settings.language")}>
                <SegmentedControl
                  options={LANGUAGES.map((l) => ({ id: l.id, label: l.label }))}
                  value={i18n.language as Language}
                  onChange={setLanguage}
                />
              </SettingRow>
              <SettingRow label={t("settings.theme")}>
                <SegmentedControl
                  options={[
                    { id: "dark", label: t("settings.themeDark") },
                    { id: "grey", label: t("settings.themeGrey") },
                  ]}
                  value={settings.theme}
                  onChange={(theme) => updateSettings({ theme })}
                />
              </SettingRow>
              <div className="h-px bg-border-color" />
              <Switch
                checked={settings.devHud}
                onChange={(devHud) => updateSettings({ devHud })}
                label={t("settings.devHud")}
              />
              {settings.devHud && (
                <Button size="sm" onClick={runBench} disabled={!folder || bench === "running"}>
                  {t("settings.scrollTest")}
                </Button>
              )}
            </div>
          </Popover>
        </div>
      </header>

      {error && (
        <div className="shrink-0 rounded-md bg-reject/15 px-3 py-1.5 text-sm text-reject">
          {t("error.openFailed", { detail: error })}
        </div>
      )}

      <main className="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-bg-secondary">
        <div className="h-full overflow-x-hidden overflow-y-auto [contain:strict]" ref={scrollRef}>
          {folder && (
            <Grid
              generation={folder.generation}
              entries={folder.entries}
              cellSize={cellSize}
              scrollRef={scrollRef}
              onThumbLoaded={onThumbLoaded}
              onFirstScreen={onFirstScreen}
            />
          )}
        </div>
        {!folder && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
            <Images size={44} strokeWidth={1.25} className="text-text-tertiary" />
            <div className="text-lg font-semibold">{t("empty.title")}</div>
            <div className="text-sm text-text-secondary">{t("empty.hint")}</div>
            <Button variant="primary" icon={FolderOpen} className="mt-2" onClick={pick}>
              {t("toolbar.openFolder")}
            </Button>
          </div>
        )}
        {settings.devHud && <DevHud timing={timing} bench={bench} />}
      </main>
    </div>
  );
}

function SettingRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-text-secondary">{label}</span>
      {children}
    </div>
  );
}
