import { useEffect, useRef, useState, type DragEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listenSafe } from "./tauriListen";

/**
 * 从 Finder / 资源管理器拖入文件夹。网页的拖放事件不给真实路径（Tauri 的原生拖放被
 * `dragDropEnabled: false` 关掉，以保住应用内的照片拖放），路径由外壳向系统取：
 * 见 src-tauri/src/folder_drop.rs。
 *
 * Folders dropped from Finder / Explorer. A page's drop event never tells real paths (Tauri's
 * native handler is off to keep the app's own photo drag and drop), so the shell gets them
 * from the system: see src-tauri/src/folder_drop.rs.
 */

/** WebView2's `chrome.webview`, present on Windows only. */
interface WebView2 {
  postMessageWithAdditionalObjects(message: unknown, objects: ArrayLike<unknown>): void;
}

const EVENT = "dropped-folders";
const ANSWER_TIMEOUT_MS = 5000;

/** 是否为系统文件拖放（排除应用内的照片 / 文件夹拖动）。A drag of files from the system, not the app's own. */
export function isFileDrag(types: readonly string[]): boolean {
  return types.includes("Files") && !types.some((type) => type.startsWith("application/x-birdsville-"));
}

/**
 * 拖偏了的文件一律拒收：没有区域处理时，网页视图会自己打开该文件，把整个界面换掉。
 *
 * Refuses files dropped beside a drop area: left alone, the web view would open the file
 * itself and replace the whole app.
 */
export function blockStrayFileDrops(target: EventTarget = window): void {
  const block = (event: Event) => {
    const { dataTransfer } = event as globalThis.DragEvent;
    if (event.defaultPrevented || !dataTransfer || !isFileDrag(Array.from(dataTransfer.types))) return;
    event.preventDefault();
    dataTransfer.dropEffect = "none";
  };
  target.addEventListener("dragover", block);
  target.addEventListener("drop", block);
}

/**
 * 建立拖入路径的读取器。`read` 必须在 drop 事件里同步调用：事件结束后文件就读不到了。
 *
 * Creates the reader of dropped paths. Call `read` synchronously in the drop event: the
 * dropped files are gone once it ends.
 *
 * @param webview2 Windows 的 `chrome.webview`，其他系统为 undefined / Windows only, else undefined.
 */
export function createFolderDrop(webview2: WebView2 | undefined, includeFiles = false) {
  if (!webview2) {
    const read = (_files: FileList) =>
      includeFiles ? invoke<string[]>("dropped_folders", { includeFiles }) : invoke<string[]>("dropped_folders");
    return { read, dispose: () => {} };
  }
  let lastId = 0;
  const waiting = new Map<number, (folders: string[]) => void>();
  const dispose = listenSafe<{ id: number; folders: string[] }>(EVENT, ({ payload }) => {
    waiting.get(payload.id)?.(payload.folders);
  });
  const read = (files: FileList): Promise<string[]> =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error("WebView2 did not answer with the dropped folders"));
      }, ANSWER_TIMEOUT_MS);
      waiting.set(id, (folders) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(folders);
      });
      // 必须发字符串：wry 自己的处理器遇到对象会返回错误，WebView2 就不再调用我们的。
      // A string only: wry's own handler fails on an object, and WebView2 then skips ours.
      webview2.postMessageWithAdditionalObjects(`${includeFiles ? "pathDrop" : "folderDrop"}:${id}`, files);
    });
  return { read, dispose };
}

/**
 * 让一个区域接收拖入的文件夹。返回要展开到该元素上的事件，以及是否正有文件夹拖在上面。
 *
 * Makes an area accept dropped folders: spread `handlers` on the element; `over` tells
 * whether files are being dragged over it.
 *
 * @param disabled 不接收（选片进行中）/ Refuse drops (a run is going on).
 * @param onFolders 拖入的文件夹；只拖了照片文件时为空数组 / Dropped folders, empty when only files were dropped.
 * @param onError 取路径失败 / The paths could not be read.
 * @param includeFiles 连拖入的文件一起返回 / Return dropped files as well as folders.
 */
export function useFolderDrop(
  disabled: boolean,
  onFolders: (folders: string[]) => void,
  onError: (error: unknown) => void,
  includeFiles = false,
) {
  const dropRef = useRef<ReturnType<typeof createFolderDrop> | null>(null);
  useEffect(() => {
    const drop = createFolderDrop((window as { chrome?: { webview?: WebView2 } }).chrome?.webview, includeFiles);
    dropRef.current = drop;
    return drop.dispose;
  }, [includeFiles]);
  const [over, setOver] = useState(false);
  // Moving between children fires enter / leave pairs: count them to know the real leave.
  const depth = useRef(0);

  const isFiles = (e: DragEvent) => isFileDrag(Array.from(e.dataTransfer.types));
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth.current += 1;
      setOver(!disabled);
    },
    onDragOver: (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = disabled ? "none" : "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!isFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setOver(false);
      if (!disabled) void dropRef.current?.read(e.dataTransfer.files).then(onFolders, onError);
    },
  };
  return { over: over && !disabled, handlers };
}
