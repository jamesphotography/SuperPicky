import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Play, RotateCcw, Square } from "lucide-react";
import {
  completionSoundChoose,
  completionSoundInfo,
  completionSoundReset,
  completionSoundStop,
  playCompletionSound,
} from "./api";
import { soundErrorKey } from "./completionSound";
import { errorText } from "./errorText";
import { Button } from "./ui";

/**
 * 「播放完成提示音」开关下面的一块：换成自己的音频、试听、停止、恢复默认。
 * 这个选择只由外壳保存（不是引擎设置），引擎页的「恢复默认」不会清掉它。
 * Under the completion sound switch: use your own file, preview, stop, restore the default.
 * The shell keeps this choice (it is not an engine setting), so restoring the engine's
 * defaults leaves it alone.
 */
export function CompletionSoundPicker() {
  const { t } = useTranslation();
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const previewed = useRef(false);

  useEffect(() => {
    completionSoundInfo().then(setName, () => setName(null));
    // Closing the window also ends a preview.
    return () => {
      if (previewed.current) void completionSoundStop();
    };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      const code = errorText(e);
      const key = soundErrorKey(code);
      setError(key ? t(key) : code);
    } finally {
      setBusy(false);
    }
  };

  const choose = () =>
    run(async () => {
      const path = await open({
        multiple: false,
        filters: [{ name: t("engineSettings.sound.filter"), extensions: ["wav", "mp3", "m4a", "flac"] }],
      });
      if (typeof path === "string") setName(await completionSoundChoose(path));
    });

  return (
    <div className="flex flex-col gap-1.5 pl-11">
      <span className="break-all text-xs text-text-secondary">
        {t("engineSettings.sound.current", { name: name ?? t("engineSettings.sound.default") })}
      </span>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" icon={FolderOpen} disabled={busy} onClick={() => void choose()}>
          {t("engineSettings.sound.choose")}
        </Button>
        <Button
          size="sm"
          icon={Play}
          onClick={() =>
            void run(async () => {
              previewed.current = true;
              await playCompletionSound();
            })
          }
        >
          {t("engineSettings.sound.preview")}
        </Button>
        <Button size="sm" variant="ghost" icon={Square} onClick={() => void run(completionSoundStop)}>
          {t("engineSettings.sound.stop")}
        </Button>
        {name !== null && (
          <Button
            size="sm"
            variant="ghost"
            icon={RotateCcw}
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await completionSoundReset();
                setName(null);
              })
            }
          >
            {t("engineSettings.sound.reset")}
          </Button>
        )}
      </div>
      <span className="text-xs text-text-tertiary">{t("engineSettings.sound.hint")}</span>
      {error && <span className="text-xs text-danger">{error}</span>}
    </div>
  );
}
