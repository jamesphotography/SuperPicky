import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { emitTo } from "@tauri-apps/api/event";
import { setImageVersion } from "./api";
import { useZoom, Viewer, type Zoom } from "./Loupe";
import { listenSafe } from "./tauriListen";
import { forwardsToMain, KEY_EVENT, PHOTO_EVENT, READY_EVENT, setSecondScreen, type SecondScreenPhoto } from "./secondScreen";

/**
 * 双显示器：独立窗口，只显示主窗口当前的照片（可缩放），按键交回主窗口处理。
 * The second screen: its own window showing the main window's current photo. Zoom keys work
 * here; arrows and marks are handed back to the main window.
 */
export function SecondScreen() {
  const { t } = useTranslation();
  const [photo, setPhoto] = useState<SecondScreenPhoto | null>(null);
  const [zoom, setZoom] = useState<Zoom>("fit");
  const z = useZoom(zoom, setZoom);

  useEffect(() => {
    const stop = listenSafe<SecondScreenPhoto | null>(PHOTO_EVENT, ({ payload }) => {
      if (payload) setImageVersion(payload.generation, payload.idx, payload.version);
      setPhoto(payload);
    });
    // Listening first, then asking: the answer cannot be missed.
    const id = window.setTimeout(() => void emitTo("main", READY_EVENT), 50);
    return () => {
      window.clearTimeout(id);
      stop();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        void setSecondScreen(false);
        return;
      }
      if (!forwardsToMain(e)) return;
      e.preventDefault();
      void emitTo("main", KEY_EVENT, { key: e.key, code: e.code });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!photo) {
    return (
      <div className="flex h-full items-center justify-center bg-bg-primary text-sm text-text-tertiary">{t("info.none")}</div>
    );
  }
  return (
    <Viewer generation={photo.generation} idx={photo.idx} z={z}>
      <span className="min-w-0 truncate">{photo.name}</span>
      {photo.rating > 0 && <span className="text-star">{"★".repeat(photo.rating)}</span>}
    </Viewer>
  );
}
